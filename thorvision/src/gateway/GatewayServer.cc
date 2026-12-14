#include "GatewayServer.h"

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
#include <QRandomGenerator>
#include <QSaveFile>
#include <QTcpServer>
#include <QUrl>
#include <QUuid>
#include <QVariantMap>
#if defined(QT_WEBSOCKETS_LIB)
#include <QHttpServerWebSocketUpgradeResponse>
#endif
#include <spdlog/spdlog.h>

#include "AgentActivity.h"
#include "Proposals.h"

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
}

GatewayServer::~GatewayServer() { stop(); }

bool GatewayServer::running() const { return _http != nullptr; }

QString GatewayServer::url() const { return QStringLiteral("http://127.0.0.1:%1").arg(_port); }

QString GatewayServer::discovery_path() const { return _dir + QStringLiteral("/framelab-gateway.json"); }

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
    // WebSocket relays are package G2: every upgrade is refused with the policy's answer.
    http->addWebSocketUpgradeVerifier(this, [this](const QHttpServerRequest &request) {
        const GatewayPolicy::Decision decision = GatewayPolicy::decide(policy_request(request, true), snapshot());
        _activity.record(QStringLiteral("WS"), request.url().path(), decision.error, decision.detail);
        return QHttpServerWebSocketUpgradeResponse::deny(decision.status, error_body(decision.error, decision.detail));
    });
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
    _proposals.invalidate_all(tr("The device connection changed before this was confirmed; nothing was changed."));
    _job_poll.stop();
    _jobs.clear();
    _open_job.clear();
    _job_starting = false;
    _job_polling = false;
    _http.reset();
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

void GatewayServer::remove_discovery()
{
    // Only remove the file this instance wrote; another Desktop may have replaced it.
    QFile file(discovery_path());
    if (!file.open(QIODevice::ReadOnly)) return;
    const QJsonObject object = QJsonDocument::fromJson(file.readAll()).object();
    file.close();
    if (object.value(QStringLiteral("token")).toString() == _token) QFile::remove(discovery_path());
}

GatewayPolicy::Request GatewayServer::policy_request(const QHttpServerRequest &request, bool websocket) const
{
    GatewayPolicy::Request in;
    in.method = method_name(request.method());
    const QUrl url = request.url();
    in.path = url.path(QUrl::FullyEncoded);
    in.query = url.query(QUrl::FullyEncoded);
    in.websocket = websocket;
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
    snapshot.job_open = _job_starting || !_open_job.isEmpty();
    snapshot.gateway_jobs = _jobs;
    snapshot.proposal_cameras = _proposals.open_cameras();
    snapshot.expected_token = _token;
    snapshot.expected_host = QStringLiteral("127.0.0.1:%1").arg(_port);
    snapshot.device_prefix = device_prefix();
    return snapshot;
}

void GatewayServer::handle(const QHttpServerRequest &request, QHttpServerResponder &responder)
{
    const GatewayPolicy::Request in = policy_request(request, false);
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
        if (decision.route == Route::DesktopStatus) {
            QJsonObject object;
            object.insert(QStringLiteral("desktop"), _version);
            object.insert(QStringLiteral("device"), QUrl(_device.base_url()).host());
            object.insert(QStringLiteral("connected"), _device.connected());
            write_json(responder, 200, QJsonDocument(object).toJson(QJsonDocument::Compact));
            _activity.record(method, path, QStringLiteral("ok"));
            return;
        }
        // Route::DesktopProposal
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
    const bool write = method != QStringLiteral("GET");
    const QByteArray content_type =
        body.isEmpty() ? QByteArray() : request.headers().value("Content-Type").toByteArray();
    if (route == Route::Prepare || route == Route::Test) _job_starting = true;
    auto holder = std::make_shared<QHttpServerResponder>(std::move(responder));
    send_device(decision.device_method, decision.device_path, body, content_type, QByteArray(), timeout_for(route),
                [this, holder, method, path, write, route, job](const DeviceReply &reply) {
                    if (route == Route::Prepare || route == Route::Test) _job_starting = false;
                    if (reply.transport_failed) {
                        const QString detail = write ? uncertain_write : tr("No answer from the device.");
                        write_error(*holder, 504, QStringLiteral("device_unreachable"), detail);
                        _activity.record(method, path, QStringLiteral("device_unreachable"), detail);
                        return;
                    }
                    if (route == Route::Job) note_job_state(job, reply.status, reply.body);
                    if (reply.status >= 200 && reply.status < 300) {
                        if (route == Route::Prepare || route == Route::Test) note_job_started(reply.body);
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

void GatewayServer::note_job_started(const QByteArray &body)
{
    const QString id = QJsonDocument::fromJson(body).object().value(QStringLiteral("id")).toString();
    if (id.isEmpty()) return;
    if (!_jobs.contains(id)) _jobs.append(id);
    _open_job = id;
    _job_poll.start();
}

void GatewayServer::note_job_state(const QString &id, int status, const QByteArray &body)
{
    if (id.isEmpty() || id != _open_job) return;
    const QString state = QJsonDocument::fromJson(body).object().value(QStringLiteral("state")).toString();
    if (status == 404 || (status == 200 && state != QStringLiteral("running"))) {
        _open_job.clear();
        _job_poll.stop();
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
