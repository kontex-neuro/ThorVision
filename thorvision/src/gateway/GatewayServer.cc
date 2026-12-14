#include "GatewayServer.h"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <cerrno>
#include <csignal>
#endif

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QHostAddress>
#include <QHttpHeaders>
#include <QHttpServer>
#include <QHttpServerRequest>
#include <QHttpServerResponder>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QPointer>
#include <QRandomGenerator>
#include <QSaveFile>
#include <QTcpServer>
#include <QUrl>
#include <QUuid>
#include <QVariantMap>
#include <QTcpSocket>
#if defined(QT_WEBSOCKETS_LIB)
#include <QWebSocket>
#include <QWebSocketServer>
#endif
#include <spdlog/spdlog.h>

#include "AgentActivity.h"
#include "DesktopStore.h"
#include "Proposals.h"

class QWebSocket;

// GET /desktop/v1/cameras/{id}/frame waiting for the frame source (or its 3 s timeout).
struct GatewayServer::FrameWait {
    std::shared_ptr<QHttpServerResponder> responder;
    QString method;
    QString path;
    bool finished = false;
};

// One agent <-> device WebSocket pair.
struct GatewayServer::Relay {
    GatewayPolicy::Route route = GatewayPolicy::Route::None;
    QString job;
    QWebSocket *agent = nullptr;
    QWebSocket *device = nullptr;
    bool device_open = false;
    bool ended = false;
    // Agent -> device messages (job proxy only) that arrived before the device socket opened.
    QList<QPair<bool, QByteArray>> queued;  // (binary, payload)
    qint64 queued_bytes = 0;
};

namespace
{
using Route = GatewayPolicy::Route;

QString method_name(QHttpServerRequest::Method method)
{
    switch (method) {
    case QHttpServerRequest::Method::Get:
        return QStringLiteral("GET");
    case QHttpServerRequest::Method::Put:
        return QStringLiteral("PUT");
    case QHttpServerRequest::Method::Delete:
        return QStringLiteral("DELETE");
    case QHttpServerRequest::Method::Post:
        return QStringLiteral("POST");
    case QHttpServerRequest::Method::Head:
        return QStringLiteral("HEAD");
    case QHttpServerRequest::Method::Options:
        return QStringLiteral("OPTIONS");
    case QHttpServerRequest::Method::Patch:
        return QStringLiteral("PATCH");
    case QHttpServerRequest::Method::Connect:
        return QStringLiteral("CONNECT");
    case QHttpServerRequest::Method::Trace:
        return QStringLiteral("TRACE");
    default:
        return QStringLiteral("UNKNOWN");
    }
}

QByteArray error_body(const QString &code, const QString &detail)
{
    QJsonObject object;
    object.insert(QStringLiteral("error"), code);
    object.insert(QStringLiteral("detail"), detail);
    return QJsonDocument(object).toJson(QJsonDocument::Compact);
}

void write_json(QHttpServerResponder &responder, int status, const QByteArray &json)
{
    QHttpHeaders headers;
    headers.append(QHttpHeaders::WellKnownHeader::ContentType, "application/json");
    responder.write(json, headers, static_cast<QHttpServerResponder::StatusCode>(status));
}

void write_error(QHttpServerResponder &responder, int status, const QString &code, const QString &detail)
{
    write_json(responder, status, error_body(code, detail));
}

bool usable_idempotency_key(const QByteArray &key)
{
    if (key.isEmpty() || key.size() > 128) return false;
    for (const char c : key)
        if (c < 0x21 || c > 0x7e) return false;
    return true;
}

const QString uncertain_write = QStringLiteral(
    "No answer from the device. The outcome of this change is uncertain; check the device state before "
    "trying again.");

// Agent -> device bytes buffered while the device socket is still opening (job proxy).
constexpr qint64 relay_queue_limit = 4LL * 1024 * 1024;

#if defined(QT_WEBSOCKETS_LIB)
// Closes a relay socket and deletes it once the close handshake is done (or after 5 s).
void retire(QWebSocket *socket, QWebSocketProtocol::CloseCode code)
{
    if (!socket) return;
    if (socket->state() == QAbstractSocket::ConnectedState) {
        QObject::connect(socket, &QWebSocket::disconnected, socket, &QObject::deleteLater);
        QTimer::singleShot(5000, socket, &QObject::deleteLater);
        socket->close(code);
    } else {
        socket->abort();
        socket->deleteLater();
    }
}
#endif
}  // namespace

GatewayServer::GatewayServer(GatewayDevice &device, Proposals &proposals, AgentActivity &activity,
                             const QString &desktop_version, const QString &discovery_dir, QObject *parent)
    : QObject(parent),
      _device(device),
      _proposals(proposals),
      _activity(activity),
      _version(desktop_version),
      _dir(discovery_dir.isEmpty() ? QDir::homePath() + QStringLiteral("/.thorvision") : discovery_dir)
{
    _job_poll.setInterval(1000);
    connect(&_job_poll, &QTimer::timeout, this, &GatewayServer::poll_job);
    connect(&_proposals, &Proposals::execute, this, &GatewayServer::execute_proposal);
    _job_open = job_open();
    remove_stale_discovery();
}

GatewayServer::~GatewayServer() { stop(); }

bool GatewayServer::running() const { return _http != nullptr; }

QString GatewayServer::url() const { return QStringLiteral("http://127.0.0.1:%1").arg(_port); }

QString GatewayServer::ws_url() const { return QStringLiteral("ws://127.0.0.1:%1").arg(_ws_port); }

QString GatewayServer::discovery_path() const { return _dir + QStringLiteral("/framelab-gateway.json"); }

QVariantMap GatewayServer::new_analysis() const
{
    if (_new_digest.isEmpty()) return {};
    QVariantMap map;
    map.insert(QStringLiteral("digest"), _new_digest);
    map.insert(QStringLiteral("name"), _new_name);
    map.insert(QStringLiteral("stage"), _new_stage);
    map.insert(QStringLiteral("message"), _new_message);
    return map;
}

bool GatewayServer::job_open() const { return _job_starting || !_open_job.isEmpty() || _device.busy(); }

void GatewayServer::update_job_open()
{
    const bool open = job_open();
    if (open == _job_open) return;
    _job_open = open;
    emit job_open_changed();
}

void GatewayServer::device_busy_changed() { update_job_open(); }

void GatewayServer::set_new_analysis(const QString &digest, const QString &name, const QString &stage,
                                     const QString &message)
{
    if (digest == _new_digest && name == _new_name && stage == _new_stage && message == _new_message) return;
    _new_digest = digest;
    _new_name = name;
    _new_stage = stage;
    _new_message = message;
    emit new_analysis_changed();
}

void GatewayServer::note_upload(const QByteArray &body)
{
    // Same reply fields ExtensionClient::upload_package reads: `digest` and `manifest.name`.
    const QJsonObject object = QJsonDocument::fromJson(body).object();
    const QString digest = object.value(QStringLiteral("digest")).toString();
    if (digest.isEmpty()) return;
    const QString name =
        object.value(QStringLiteral("manifest")).toObject().value(QStringLiteral("name")).toString();
    set_new_analysis(digest, name, QStringLiteral("uploaded"));
}

QString GatewayServer::new_token()
{
    quint32 words[8];
    QRandomGenerator::system()->fillRange(words, 8);
    return QString::fromLatin1(QByteArray(reinterpret_cast<const char *>(words), sizeof(words)).toHex());
}

QString GatewayServer::device_origin() const
{
    const QUrl base(_device.base_url());
    return base.adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment).toString(QUrl::FullyEncoded);
}

QString GatewayServer::device_prefix() const
{
    QString path = QUrl(_device.base_url()).path();
    while (path.endsWith(QLatin1Char('/'))) path.chop(1);
    return path.isEmpty() ? QStringLiteral("/framelab") : path;
}

int GatewayServer::timeout_for(Route route)
{
    switch (route) {
    case Route::UploadPackage:
        return 60000;
    case Route::PutExtension:
    case Route::CleanupExecute:
        return 75000;
    case Route::DigitalOutputs:
        return 1500;
    default:
        return 10000;
    }
}

bool GatewayServer::start()
{
    if (_http) return true;
    if (!_device.connected()) return false;

    auto http = std::make_unique<QHttpServer>();
    // Parented to the HTTP server so it is deleted with it whatever bind() does with ownership.
    auto tcp = new QTcpServer(http.get());
    if (!tcp->listen(QHostAddress::LocalHost, 0)) {
        spdlog::warn("FrameLab gateway: cannot listen on 127.0.0.1: {}", tcp->errorString().toStdString());
        return false;
    }
    if (!http->bind(tcp)) {
        spdlog::warn("FrameLab gateway: cannot bind the HTTP server");
        return false;
    }
    http->setMissingHandler(this, [this](const QHttpServerRequest &request, QHttpServerResponder &responder) {
        handle(request, responder);
    });
#if defined(QT_WEBSOCKETS_LIB)
    // WebSocket relays get their own loopback listener. QHttpServer (Qt 6.8.0) re-attaches its
    // HTTP reader to a socket after a WebSocket upgrade (the QHttpServerResponder it creates
    // before the upgrade check calls responderDestroyed()), and messages from the client are
    // then lost. Here the gateway reads the upgrade request itself, lets the policy decide, and
    // only then hands the socket to a QWebSocketServer. Refused upgrades never reach the device.
    auto ws_tcp = std::make_unique<QTcpServer>();
    if (!ws_tcp->listen(QHostAddress::LocalHost, 0)) {
        spdlog::warn("FrameLab gateway: cannot listen for WebSockets: {}", ws_tcp->errorString().toStdString());
        return false;
    }
    connect(ws_tcp.get(), &QTcpServer::newConnection, this, &GatewayServer::accept_ws_sockets);
    _ws = std::make_unique<QWebSocketServer>(QStringLiteral("ThorVision FrameLab gateway"),
                                             QWebSocketServer::NonSecureMode);
    connect(_ws.get(), &QWebSocketServer::newConnection, this, [this] {
        while (_ws && _ws->hasPendingConnections()) {
            QWebSocket *agent = _ws->nextPendingConnection();
            if (!agent) break;
            const auto accepted = _ws_accepted.constFind(agent->peerPort());
            if (accepted == _ws_accepted.constEnd()) {
                agent->abort();
                agent->deleteLater();
                continue;
            }
            const GatewayPolicy::Decision decision = accepted.value();
            _ws_accepted.remove(agent->peerPort());
            start_relay(agent, decision);
        }
    });
    _ws_port = ws_tcp->serverPort();
    _ws_tcp = std::move(ws_tcp);
#endif
    _port = tcp->serverPort();
    _token = new_token();
    _http = std::move(http);
    write_discovery();
    spdlog::info("FrameLab gateway listening on {}", url().toStdString());
    emit running_changed();
    return true;
}

void GatewayServer::stop()
{
    if (!_http) return;
    remove_discovery();
    {
        // Answer every request still waiting for the device before the listener goes away.
        // Nothing is retried; writes are reported as uncertain.
        const QHash<QNetworkReply *, DeviceDone> pending = _inflight;
        _inflight.clear();
        for (auto it = pending.constBegin(); it != pending.constEnd(); ++it) {
            QNetworkReply *reply = it.key();
            QObject::disconnect(reply, nullptr, this, nullptr);
            reply->abort();
            reply->deleteLater();
            DeviceReply failed;
            failed.transport_failed = true;
            it.value()(failed);
        }
    }
    {
        const QList<std::shared_ptr<FrameWait>> waits = _frame_waits;
        for (const auto &wait : waits) finish_frame(wait, QByteArray());
        _frame_waits.clear();
    }
    {
        const QList<std::shared_ptr<Relay>> relays = _relays;
        for (const auto &relay : relays) end_relay(relay, true);
        _relays.clear();
    }
    _proposals.invalidate_all(tr("The device connection changed before this was confirmed; nothing was changed."));
    _job_poll.stop();
    _jobs.clear();
    _open_job.clear();
    _job_digest.clear();
    _job_starting = false;
    _job_polling = false;
    // The next connection may be another device; its analyses are unknown here.
    set_new_analysis(QString(), QString(), QString());
    update_job_open();
    _http.reset();
#if defined(QT_WEBSOCKETS_LIB)
    _ws_accepted.clear();
    _ws_tcp.reset();
    _ws.reset();
#endif
    _ws_port = 0;
    _token.clear();
    _port = 0;
    spdlog::info("FrameLab gateway stopped");
    emit running_changed();
}

void GatewayServer::write_discovery()
{
    QDir dir(_dir);
    if (!dir.mkpath(QStringLiteral("."))) {
        spdlog::warn("FrameLab gateway: cannot create {}", _dir.toStdString());
        return;
    }
#ifndef Q_OS_WIN
    QFile::setPermissions(_dir, QFileDevice::ReadOwner | QFileDevice::WriteOwner | QFileDevice::ExeOwner);
#endif
    QJsonObject object;
    object.insert(QStringLiteral("url"), url());
    object.insert(QStringLiteral("ws_url"), ws_url());
    object.insert(QStringLiteral("token"), _token);
    object.insert(QStringLiteral("pid"), QJsonValue(static_cast<qint64>(QCoreApplication::applicationPid())));
    object.insert(QStringLiteral("started"), QDateTime::currentDateTimeUtc().toString(Qt::ISODate));
    QSaveFile file(discovery_path());
    if (!file.open(QIODevice::WriteOnly)) {
        spdlog::warn("FrameLab gateway: cannot write {}", discovery_path().toStdString());
        return;
    }
    file.write(QJsonDocument(object).toJson(QJsonDocument::Indented));
    if (!file.commit()) {
        spdlog::warn("FrameLab gateway: cannot write {}", discovery_path().toStdString());
        return;
    }
#ifndef Q_OS_WIN
    QFile::setPermissions(discovery_path(), QFileDevice::ReadOwner | QFileDevice::WriteOwner);
#endif
}

namespace
{
bool process_running(qint64 pid)
{
    if (pid <= 0) return false;
#ifdef _WIN32
    const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, DWORD(pid));
    if (!process) return GetLastError() == ERROR_ACCESS_DENIED;
    DWORD code = 0;
    const bool running = GetExitCodeProcess(process, &code) && code == STILL_ACTIVE;
    CloseHandle(process);
    return running;
#else
    return ::kill(pid_t(pid), 0) == 0 || errno == EPERM;
#endif
}
}  // namespace

void GatewayServer::remove_stale_discovery()
{
    // A Desktop that was killed or crashed leaves its file behind. Clear it when this Desktop
    // starts, so nothing points at a gateway that is gone. A file of a Desktop that still runs
    // is left alone.
    QFile file(discovery_path());
    if (!file.open(QIODevice::ReadOnly)) return;
    const QJsonObject object = QJsonDocument::fromJson(file.readAll()).object();
    file.close();
    if (!process_running(object.value(QStringLiteral("pid")).toInteger())) QFile::remove(discovery_path());
}

void GatewayServer::remove_discovery()
{
    // Only remove the file this instance wrote; another Desktop may have replaced it.
    QFile file(discovery_path());
    if (!file.open(QIODevice::ReadOnly)) return;
    const QJsonObject object = QJsonDocument::fromJson(file.readAll()).object();
    file.close();
    if (object.value(QStringLiteral("token")).toString() == _token) QFile::remove(discovery_path());
}

GatewayPolicy::Request GatewayServer::policy_request(const QHttpServerRequest &request) const
{
    GatewayPolicy::Request in;
    in.method = method_name(request.method());
    const QUrl url = request.url();
    in.path = url.path(QUrl::FullyEncoded);
    in.query = url.query(QUrl::FullyEncoded);
    in.websocket = false;  // upgrades arrive on the relay listener (read_ws_head)
    const QHttpHeaders &headers = request.headers();
    in.has_origin = headers.contains("Origin");
    in.authorization = QString::fromLatin1(headers.value("Authorization").toByteArray());
    in.host = QString::fromLatin1(headers.value("Host").toByteArray());
    in.content_type = QString::fromLatin1(headers.value("Content-Type").toByteArray());
    // The HTTP server has read the whole body by now; its real size is what counts.
    in.content_length = request.body().size();
    return in;
}

GatewayPolicy::Snapshot GatewayServer::snapshot()
{
    GatewayPolicy::Snapshot snapshot;
    snapshot.connected = _http != nullptr && _device.connected() && !_device.base_url().isEmpty();
    snapshot.camera_ids = _device.camera_ids();
    snapshot.job_open = job_open();
    snapshot.gateway_jobs = _jobs;
    snapshot.proposal_cameras = _proposals.open_cameras();
    snapshot.expected_token = _token;
    snapshot.expected_host = QStringLiteral("127.0.0.1:%1").arg(_port);
    snapshot.device_prefix = device_prefix();
    // Accepted upgrades count until their relay exists, so a burst of upgrades cannot pass the limits.
    for (const auto &relay : _relays) {
        if (relay->route == Route::Preview) ++snapshot.preview_relays;
        if (relay->route == Route::JobProxy) snapshot.proxy_jobs.append(relay->job);
    }
    for (const auto &accepted : std::as_const(_ws_accepted)) {
        if (accepted.route == Route::Preview) ++snapshot.preview_relays;
        if (accepted.route == Route::JobProxy) snapshot.proxy_jobs.append(accepted.id);
    }
    return snapshot;
}

void GatewayServer::handle(const QHttpServerRequest &request, QHttpServerResponder &responder)
{
    const GatewayPolicy::Request in = policy_request(request);
    const GatewayPolicy::Decision decision = GatewayPolicy::decide(in, snapshot());
    const QString method = in.method;
    const QString path = in.path;

    if (decision.kind == GatewayPolicy::Kind::Deny) {
        write_error(responder, decision.status, decision.error, decision.detail);
        _activity.record(method, path, decision.error, decision.detail);
        return;
    }

    const QByteArray body = request.body();
    const GatewayPolicy::BodyCheck check = GatewayPolicy::validate_body(decision.route, body);
    if (!check.ok) {
        write_error(responder, 400, QStringLiteral("invalid_request"), check.detail);
        _activity.record(method, path, QStringLiteral("invalid_request"), check.detail);
        return;
    }

    if (decision.kind == GatewayPolicy::Kind::Local) {
        answer_local(decision, check, method, path, responder);
        return;
    }

    if (decision.kind == GatewayPolicy::Kind::Relay) {
        // Relays are only reached through the WebSocket upgrade verifier.
        const QString detail = tr("This route is only available as a WebSocket connection.");
        write_error(responder, 404, QStringLiteral("unsupported_operation"), detail);
        _activity.record(method, path, QStringLiteral("unsupported_operation"), detail);
        return;
    }

    if (decision.kind == GatewayPolicy::Kind::Human) {
        Proposals::Request stored;
        stored.method = decision.device_method;
        stored.path = decision.device_path;
        stored.body = body;
        stored.content_type = body.isEmpty() ? QByteArray() : QByteArray("application/json");
        stored.timeout_ms = timeout_for(decision.route);
        QString action;
        QString camera;
        QString digest;
        qint64 revision = -1;
        if (decision.route == Route::PutExtension) {
            action = QStringLiteral("run");
            camera = decision.camera;
            digest = check.digest;
            revision = check.revision;
            const QByteArray key = request.headers().value("Idempotency-Key").toByteArray();
            stored.idempotency_key =
                usable_idempotency_key(key) ? key : QUuid::createUuid().toByteArray(QUuid::WithoutBraces);
        } else if (decision.route == Route::DeleteExtension) {
            action = QStringLiteral("stop");
            camera = decision.camera;
            revision = decision.revision;
        } else {
            action = QStringLiteral("cleanup");
        }
        const QString id = _proposals.create(camera, action, digest, revision, stored);
        if (id.isEmpty()) {
            const QString detail = tr("A change is already waiting for confirmation in Desktop.");
            write_error(responder, 409, QStringLiteral("busy"), detail);
            _activity.record(method, path, QStringLiteral("busy"), detail);
            return;
        }
        QJsonObject object;
        object.insert(QStringLiteral("proposal"), id);
        object.insert(QStringLiteral("status"), QStringLiteral("pending"));
        write_json(responder, 202, QJsonDocument(object).toJson(QJsonDocument::Compact));
        _activity.record(method, path, QStringLiteral("proposed"), tr("Waiting for confirmation in Desktop."));
        return;
    }

    // Forward. The responder is moved out so the answer can be written when the device replies.
    const Route route = decision.route;
    const QString job = decision.id;
    const QString digest = decision.digest;
    const bool write = method != QStringLiteral("GET");
    const bool starts_job = route == Route::Prepare || route == Route::Test;
    const QByteArray content_type =
        body.isEmpty() ? QByteArray() : request.headers().value("Content-Type").toByteArray();
    if (starts_job) {
        _job_starting = true;
        update_job_open();
    }
    auto holder = std::make_shared<QHttpServerResponder>(std::move(responder));
    send_device(decision.device_method, decision.device_path, body, content_type, QByteArray(), timeout_for(route),
                [this, holder, method, path, write, route, job, digest, starts_job](const DeviceReply &reply) {
                    if (starts_job) {
                        _job_starting = false;
                        if (!reply.transport_failed && reply.status >= 200 && reply.status < 300)
                            note_job_started(reply.body, digest);
                        else if (!reply.transport_failed)
                            // The device refused to start the test: that is its outcome.
                            set_new_analysis(digest, digest == _new_digest ? _new_name : QString(),
                                             QStringLiteral("failed"), device_message(reply));
                        update_job_open();
                    }
                    if (reply.transport_failed) {
                        const QString detail = write ? uncertain_write : tr("No answer from the device.");
                        write_error(*holder, 504, QStringLiteral("device_unreachable"), detail);
                        _activity.record(method, path, QStringLiteral("device_unreachable"), detail);
                        return;
                    }
                    if (route == Route::Job) note_job_state(job, reply.status, reply.body);
                    if (reply.status >= 200 && reply.status < 300) {
                        if (route == Route::UploadPackage) note_upload(reply.body);
                        QHttpHeaders headers;
                        if (!reply.content_type.isEmpty())
                            headers.append(QHttpHeaders::WellKnownHeader::ContentType, reply.content_type);
                        holder->write(reply.body, headers, static_cast<QHttpServerResponder::StatusCode>(reply.status));
                        _activity.record(method, path, QStringLiteral("ok"));
                        return;
                    }
                    const QString detail = device_message(reply);
                    write_error(*holder, reply.status, QStringLiteral("device_error"), detail);
                    _activity.record(method, path, QStringLiteral("device_error"), detail);
                });
}

void GatewayServer::send_device(const QString &method, const QString &path, const QByteArray &body,
                                const QByteArray &content_type, const QByteArray &idempotency_key, int timeout_ms,
                                DeviceDone done)
{
    QNetworkRequest request(QUrl::fromEncoded((device_origin() + path).toUtf8()));
    request.setTransferTimeout(timeout_ms);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    if (!content_type.isEmpty()) request.setRawHeader("Content-Type", content_type);
    if (!idempotency_key.isEmpty()) request.setRawHeader("Idempotency-Key", idempotency_key);
    QNetworkReply *reply = _network.sendCustomRequest(request, method.toLatin1(), body);
    _inflight.insert(reply, std::move(done));
    connect(reply, &QNetworkReply::finished, this, [this, reply] {
        reply->deleteLater();
        auto found = _inflight.find(reply);
        if (found == _inflight.end()) return;
        const DeviceDone callback = found.value();
        _inflight.erase(found);
        DeviceReply result;
        const QVariant status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute);
        const int error = static_cast<int>(reply->error());
        // Errors below 200 are connection, timeout and proxy failures: no usable device answer.
        if (!status.isValid() || (error > 0 && error < 200)) {
            result.transport_failed = true;
        } else {
            result.status = status.toInt();
            result.body = reply->readAll();
            result.content_type = reply->rawHeader("Content-Type");
        }
        callback(result);
    });
}

QString GatewayServer::device_message(const DeviceReply &reply)
{
    const QJsonObject object = QJsonDocument::fromJson(reply.body).object();
    const QJsonValue error = object.value(QStringLiteral("error"));
    if (error.isString() && !error.toString().isEmpty()) return error.toString();
    const QJsonValue detail = object.value(QStringLiteral("detail"));
    if (detail.isString() && !detail.toString().isEmpty()) return detail.toString();
    return QStringLiteral("HTTP %1").arg(reply.status);
}

void GatewayServer::execute_proposal(const QString &id)
{
    const Proposals::Entry entry = _proposals.entry(id);
    if (entry.id.isEmpty() || entry.status != QStringLiteral("confirmed")) return;
    if (!_http || !_device.connected()) {
        _proposals.finish(id, QStringLiteral("failed"), tr("The device is not connected; nothing was changed."));
        return;
    }
    // Re-read the device state: the change is only sent if the camera's revision is still the
    // one the proposal was made on (same revision ExtensionClient::apply/stop use).
    send_device(QStringLiteral("GET"), device_prefix() + QStringLiteral("/v1/state"), QByteArray(), QByteArray(),
                QByteArray(), 10000, [this, id](const DeviceReply &state) {
                    const Proposals::Entry current = _proposals.entry(id);
                    if (current.id.isEmpty() || current.status != QStringLiteral("confirmed")) return;
                    if (state.transport_failed || state.status != 200) {
                        _proposals.finish(id, QStringLiteral("failed"),
                                          tr("The FrameLab service did not answer; nothing was changed."));
                        return;
                    }
                    if (current.revision >= 0) {
                        if (!_device.camera_ids().contains(current.camera)) {
                            _proposals.finish(id, QStringLiteral("stale"),
                                              tr("The camera is no longer connected; nothing was changed."));
                            return;
                        }
                        const QVariantMap device_state = QJsonDocument::fromJson(state.body).object().toVariantMap();
                        const qint64 revision = device_state.value(QStringLiteral("cameras"))
                                                    .toMap()
                                                    .value(current.camera)
                                                    .toMap()
                                                    .value(QStringLiteral("revision"), 0)
                                                    .toLongLong();
                        if (revision != current.revision) {
                            _proposals.finish(id, QStringLiteral("stale"),
                                              tr("The analysis on this camera changed since this was proposed; "
                                                 "nothing was changed."));
                            return;
                        }
                    }
                    const Proposals::Request &request = current.request;
                    send_device(request.method, request.path, request.body, request.content_type,
                                request.idempotency_key, request.timeout_ms, [this, id](const DeviceReply &reply) {
                                    if (reply.transport_failed)
                                        _proposals.finish(id, QStringLiteral("failed"), uncertain_write);
                                    else if (reply.status >= 200 && reply.status < 300)
                                        _proposals.finish(id, QStringLiteral("done"));
                                    else
                                        _proposals.finish(id, QStringLiteral("failed"), device_message(reply));
                                });
                });
}

void GatewayServer::note_job_started(const QByteArray &body, const QString &digest)
{
    const QJsonObject object = QJsonDocument::fromJson(body).object();
    const QString id = object.value(QStringLiteral("id")).toString();
    if (id.isEmpty()) return;
    if (!_jobs.contains(id)) _jobs.append(id);
    _open_job = id;
    _job_digest = digest;
    // A test of another analysis than the last upload makes that one the new analysis; its
    // name is then not known here (the panel looks it up in the package list).
    set_new_analysis(digest, digest == _new_digest ? _new_name : QString(), QStringLiteral("testing"));
    _job_poll.start();
    update_job_open();
    // A job that is already finished in its start reply needs no poll.
    const QString state = object.value(QStringLiteral("state")).toString();
    if (!state.isEmpty() && state != QStringLiteral("running")) note_job_state(id, 200, body);
}

void GatewayServer::note_job_state(const QString &id, int status, const QByteArray &body)
{
    if (id.isEmpty() || id != _open_job) return;
    const QJsonObject object = QJsonDocument::fromJson(body).object();
    const QString state = object.value(QStringLiteral("state")).toString();
    if (status == 404 || (status == 200 && state != QStringLiteral("running"))) {
        _open_job.clear();
        _job_poll.stop();
        const QString digest = _job_digest;
        _job_digest.clear();
        if (!digest.isEmpty() && digest == _new_digest) {
            if (status == 404 || state == QStringLiteral("cancelled")) {
                // No result: the analysis counts as not tested.
                set_new_analysis(_new_digest, _new_name, QStringLiteral("uploaded"));
            } else if (state == QStringLiteral("succeeded")) {
                set_new_analysis(_new_digest, _new_name, QStringLiteral("tested"));
            } else {
                // Same fields, same order as ExtensionClient::watch_job.
                const QJsonObject report = object.value(QStringLiteral("report")).toObject();
                QString message =
                    report.value(QStringLiteral("fault")).toObject().value(QStringLiteral("message")).toString();
                if (message.isEmpty()) message = report.value(QStringLiteral("error")).toString();
                if (message.isEmpty()) message = object.value(QStringLiteral("error")).toString();
                if (message.isEmpty()) message = tr("The device ended the test with state \"%1\".").arg(state);
                set_new_analysis(_new_digest, _new_name, QStringLiteral("failed"), message);
            }
        }
        update_job_open();
    }
}

void GatewayServer::poll_job()
{
    if (_open_job.isEmpty() || _job_polling || !_http) return;
    _job_polling = true;
    const QString id = _open_job;
    send_device(QStringLiteral("GET"),
                device_prefix() + QStringLiteral("/v1/jobs/") + QString::fromUtf8(QUrl::toPercentEncoding(id)),
                QByteArray(), QByteArray(), QByteArray(), 10000, [this, id](const DeviceReply &reply) {
                    _job_polling = false;
                    if (!reply.transport_failed) note_job_state(id, reply.status, reply.body);
                });
}

void GatewayServer::answer_local(const GatewayPolicy::Decision &decision, const GatewayPolicy::BodyCheck &check,
                                 const QString &method, const QString &path, QHttpServerResponder &responder)
{
    switch (decision.route) {
    case Route::DesktopStatus: {
        QJsonObject object;
        object.insert(QStringLiteral("desktop"), _version);
        object.insert(QStringLiteral("device"), QUrl(_device.base_url()).host());
        object.insert(QStringLiteral("connected"), _device.connected());
        write_json(responder, 200, QJsonDocument(object).toJson(QJsonDocument::Compact));
        _activity.record(method, path, QStringLiteral("ok"));
        return;
    }
    case Route::DesktopProposal: {
        if (!_proposals.contains(decision.id)) {
            const QString detail = tr("Unknown proposal.");
            write_error(responder, 404, QStringLiteral("unsupported_operation"), detail);
            _activity.record(method, path, QStringLiteral("unsupported_operation"), detail);
            return;
        }
        const Proposals::Entry entry = _proposals.entry(decision.id);
        QJsonObject object;
        object.insert(QStringLiteral("proposal"), entry.id);
        object.insert(QStringLiteral("status"), entry.status);
        object.insert(QStringLiteral("detail"), entry.detail);
        write_json(responder, 200, QJsonDocument(object).toJson(QJsonDocument::Compact));
        _activity.record(method, path, QStringLiteral("ok"));
        return;
    }
    case Route::DesktopRegion: {
        const QJsonObject region = _store ? _store->region_json(decision.camera) : QJsonObject();
        QJsonObject object;
        object.insert(QStringLiteral("camera"), decision.camera);
        object.insert(QStringLiteral("region"), region.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(region));
        write_json(responder, 200, QJsonDocument(object).toJson(QJsonDocument::Compact));
        _activity.record(method, path, QStringLiteral("ok"));
        return;
    }
    case Route::DesktopFrame: {
        auto wait = std::make_shared<FrameWait>();
        wait->method = method;
        wait->path = path;
        if (!_frames) {
            wait->responder = std::make_shared<QHttpServerResponder>(std::move(responder));
            finish_frame(wait, QByteArray());
            return;
        }
        wait->responder = std::make_shared<QHttpServerResponder>(std::move(responder));
        _frame_waits.append(wait);
        QTimer::singleShot(frame_timeout_ms, this, [this, wait] { finish_frame(wait, QByteArray()); });
        QPointer<GatewayServer> guard(this);
        _frames->grab(decision.camera, [guard, wait](QByteArray jpeg) {
            if (guard) guard->finish_frame(wait, jpeg);
        });
        return;
    }
    case Route::DesktopFocus: {
        if (!check.camera.isEmpty() && !_device.camera_ids().contains(check.camera)) {
            const QString detail = tr("Camera \"%1\" is not in the current camera list.").arg(check.camera);
            write_error(responder, 404, QStringLiteral("unknown_camera"), detail);
            _activity.record(method, path, QStringLiteral("unknown_camera"), detail);
            return;
        }
        emit focus_requested(check.camera);
        write_json(responder, 200, QByteArrayLiteral(R"({"ok":true})"));
        _activity.record(method, path, QStringLiteral("ok"));
        return;
    }
    default: {
        const QString detail = tr("Not a gateway route.");
        write_error(responder, 404, QStringLiteral("unsupported_operation"), detail);
        _activity.record(method, path, QStringLiteral("unsupported_operation"), detail);
        return;
    }
    }
}

void GatewayServer::finish_frame(const std::shared_ptr<FrameWait> &wait, const QByteArray &jpeg)
{
    if (!wait || wait->finished) return;
    wait->finished = true;
    _frame_waits.removeAll(wait);
    if (jpeg.isEmpty()) {
        const QString detail = tr("Desktop has no current frame from this camera.");
        write_error(*wait->responder, 503, QStringLiteral("frame_unavailable"), detail);
        _activity.record(wait->method, wait->path, QStringLiteral("frame_unavailable"), detail);
        return;
    }
    QHttpHeaders headers;
    headers.append(QHttpHeaders::WellKnownHeader::ContentType, "image/jpeg");
    wait->responder->write(jpeg, headers, QHttpServerResponder::StatusCode::Ok);
    _activity.record(wait->method, wait->path, QStringLiteral("ok"));
}

#if defined(QT_WEBSOCKETS_LIB)
void GatewayServer::accept_ws_sockets()
{
    while (_ws_tcp && _ws_tcp->hasPendingConnections()) {
        QTcpSocket *socket = _ws_tcp->nextPendingConnection();
        if (!socket) break;
        connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
        connect(socket, &QTcpSocket::readyRead, this, [this, socket] { read_ws_head(socket); });
        // A client that never finishes its request head is dropped; `this` as context so the
        // timer dies with the gateway. After the hand-off the property stops it from firing.
        QTimer::singleShot(relay_connect_timeout_ms, socket, [socket] {
            if (!socket->property("framelab_upgraded").toBool()) socket->abort();
        });
        if (socket->bytesAvailable() > 0) read_ws_head(socket);
    }
}

void GatewayServer::read_ws_head(QTcpSocket *socket)
{
    constexpr qint64 max_head_bytes = 16 * 1024;
    const QByteArray pending = socket->peek(max_head_bytes + 1);
    const qsizetype end = pending.indexOf("\r\n\r\n");
    if (end < 0) {
        if (pending.size() > max_head_bytes) socket->abort();
        return;  // head not complete yet
    }
    // Decide exactly once per connection.
    QObject::disconnect(socket, &QTcpSocket::readyRead, this, nullptr);

    const QList<QByteArray> lines = pending.left(end).split('\n');
    const QList<QByteArray> request_line = lines.value(0).trimmed().split(' ');
    QHash<QByteArray, QByteArray> headers;  // lower-case name -> value
    for (qsizetype i = 1; i < lines.size(); ++i) {
        const QByteArray line = lines[i].trimmed();
        const qsizetype colon = line.indexOf(':');
        if (colon > 0) headers.insert(line.left(colon).trimmed().toLower(), line.mid(colon + 1).trimmed());
    }
    const auto refuse = [this, socket](int status, const QString &code, const QString &detail, const QString &path) {
        const QByteArray body = error_body(code, detail);
        QByteArray head = "HTTP/1.1 " + QByteArray::number(status) + " Refused\r\n";
        head += "Content-Type: application/json\r\n";
        head += "Content-Length: " + QByteArray::number(body.size()) + "\r\n";
        head += "Connection: close\r\n\r\n";
        socket->write(head + body);
        socket->disconnectFromHost();
        spdlog::debug("FrameLab gateway: WebSocket refused: {} {}", code.toStdString(), detail.toStdString());
        _activity.record(QStringLiteral("WS"), path, code, detail);
    };

    const QByteArray target = request_line.value(1);
    const qsizetype question = target.indexOf('?');
    const QString path = QString::fromLatin1(question < 0 ? target : target.left(question));
    const bool upgrade = request_line.size() == 3 && request_line.value(0) == "GET" && target.startsWith('/') &&
                         headers.value("upgrade").toLower() == "websocket";
    if (!upgrade) {
        refuse(404, QStringLiteral("unsupported_operation"),
               tr("This port only accepts the gateway's WebSocket routes."), path);
        return;
    }

    GatewayPolicy::Request in;
    in.method = QStringLiteral("GET");
    in.path = path;
    in.query = question < 0 ? QString() : QString::fromLatin1(target.mid(question + 1));
    in.websocket = true;
    in.has_origin = headers.contains("origin");
    in.authorization = QString::fromLatin1(headers.value("authorization"));
    in.host = QString::fromLatin1(headers.value("host"));
    GatewayPolicy::Snapshot state = snapshot();
    state.expected_host = QStringLiteral("127.0.0.1:%1").arg(_ws_port);
    const GatewayPolicy::Decision decision = GatewayPolicy::decide(in, state);
    if (decision.kind != GatewayPolicy::Kind::Relay) {
        refuse(decision.status, decision.error, decision.detail, path);
        return;
    }

    // Accepted: the WebSocket server finishes the handshake on the bytes still in the socket.
    socket->setProperty("framelab_upgraded", true);
    QObject::disconnect(socket, &QTcpSocket::disconnected, socket, nullptr);
    const quint16 client_port = socket->peerPort();
    _ws_accepted.insert(client_port, decision);
    connect(socket, &QObject::destroyed, this, [this, client_port] { _ws_accepted.remove(client_port); });
    _activity.record(QStringLiteral("WS"), path, QStringLiteral("ok"));
    // The handshake completes from the event loop; QWebSocketServer::newConnection then hands
    // the socket to start_relay() (see start()).
    _ws->handleConnection(socket);
    emit socket->readyRead();
}

void GatewayServer::start_relay(QWebSocket *agent, const GatewayPolicy::Decision &decision)
{
    if (!agent) return;
    agent->setParent(nullptr);
    {
        auto relay = std::make_shared<Relay>();
        relay->route = decision.route;
        relay->job = decision.id;
        relay->agent = agent;
        relay->device = new QWebSocket();
        agent->setMaxAllowedIncomingMessageSize(max_relay_message_bytes);
        relay->device->setMaxAllowedIncomingMessageSize(max_relay_message_bytes);
        _relays.append(relay);
        const std::weak_ptr<Relay> weak = relay;
        QWebSocket *device = relay->device;

        const auto end = [this, weak] {
            if (auto r = weak.lock()) end_relay(r);
        };
        connect(agent, &QWebSocket::disconnected, this, end);
        connect(device, &QWebSocket::disconnected, this, end);
        connect(device, &QWebSocket::errorOccurred, this, end);

        // Device -> agent, unchanged.
        connect(device, &QWebSocket::binaryMessageReceived, this, [weak](const QByteArray &message) {
            if (auto r = weak.lock(); r && r->agent) r->agent->sendBinaryMessage(message);
        });
        connect(device, &QWebSocket::textMessageReceived, this, [weak](const QString &message) {
            if (auto r = weak.lock(); r && r->agent) r->agent->sendTextMessage(message);
        });

        // Agent -> device, job proxy only; the preview is read only and agent messages are dropped.
        if (relay->route == Route::JobProxy) {
            const auto forward = [this, weak](bool binary, const QByteArray &payload) {
                auto r = weak.lock();
                if (!r || !r->device) return;
                if (r->device_open) {
                    if (binary)
                        r->device->sendBinaryMessage(payload);
                    else
                        r->device->sendTextMessage(QString::fromUtf8(payload));
                    return;
                }
                r->queued_bytes += payload.size();
                if (r->queued_bytes > relay_queue_limit) {
                    end_relay(r);
                    return;
                }
                r->queued.append({binary, payload});
            };
            connect(agent, &QWebSocket::binaryMessageReceived, this,
                    [forward](const QByteArray &message) { forward(true, message); });
            connect(agent, &QWebSocket::textMessageReceived, this,
                    [forward](const QString &message) { forward(false, message.toUtf8()); });
        }

        connect(device, &QWebSocket::connected, this, [weak] {
            auto r = weak.lock();
            if (!r || !r->device) return;
            r->device_open = true;
            for (const auto &message : std::as_const(r->queued)) {
                if (message.first)
                    r->device->sendBinaryMessage(message.second);
                else
                    r->device->sendTextMessage(QString::fromUtf8(message.second));
            }
            r->queued.clear();
            r->queued_bytes = 0;
        });
        QTimer::singleShot(relay_connect_timeout_ms, device, [this, weak] {
            auto r = weak.lock();
            if (r && !r->device_open) {
                spdlog::warn("FrameLab gateway: the device did not open the WebSocket relay in time");
                end_relay(r);
            }
        });

        // Same path on the device; the gateway's access_token is not part of device_path.
        QString origin = device_origin();
        if (origin.startsWith(QLatin1String("https:")))
            origin.replace(0, 5, QStringLiteral("wss"));
        else if (origin.startsWith(QLatin1String("http:")))
            origin.replace(0, 4, QStringLiteral("ws"));
        device->open(QUrl::fromEncoded((origin + decision.device_path).toUtf8()));
    }
}

void GatewayServer::end_relay(const std::shared_ptr<Relay> &relay, bool going_away)
{
    if (!relay || relay->ended) return;
    relay->ended = true;
    _relays.removeAll(relay);
    const auto code = going_away ? QWebSocketProtocol::CloseCodeGoingAway : QWebSocketProtocol::CloseCodeNormal;
    for (QWebSocket *socket : {relay->agent, relay->device}) {
        if (!socket) continue;
        QObject::disconnect(socket, nullptr, this, nullptr);
        retire(socket, code);
    }
    relay->agent = nullptr;
    relay->device = nullptr;
    relay->queued.clear();
}
#else
void GatewayServer::accept_ws_sockets() {}
void GatewayServer::read_ws_head(QTcpSocket *) {}
void GatewayServer::start_relay(QWebSocket *, const GatewayPolicy::Decision &) {}
void GatewayServer::end_relay(const std::shared_ptr<Relay> &, bool) {}
#endif
