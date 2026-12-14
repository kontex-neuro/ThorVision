#pragma once

#include <QByteArray>
#include <QHash>
#include <QNetworkAccessManager>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QTimer>
#include <functional>
#include <memory>

#include "GatewayPolicy.h"

class QHttpServer;
class QHttpServerRequest;
class QHttpServerResponder;
class QNetworkReply;
class QTcpServer;
class QTcpSocket;
class QWebSocket;
class QWebSocketServer;
class AgentActivity;
class DesktopStore;
class Proposals;

// Latest JPEG of a camera from Desktop's own stream, for GET /desktop/v1/cameras/{id}/frame.
// A later UI package supplies the implementation; the test supplies a fake.
class FrameSource
{
public:
    virtual ~FrameSource() = default;
    // Calls `done` once, on the gateway's thread, with the JPEG bytes; empty bytes = no frame.
    virtual void grab(const QString &camera, std::function<void(QByteArray jpeg)> done) = 0;
};

// What the gateway needs to know about the device connection. main.cc adapts ExtensionClient
// (see ExtensionClientDevice.h); the test supplies a fake.
class GatewayDevice
{
public:
    virtual ~GatewayDevice() = default;
    // Device FrameLab base URL, for example "http://host:8000/framelab"; empty when not connected.
    virtual QString base_url() const = 0;
    virtual QStringList camera_ids() const = 0;
    virtual bool connected() const = 0;
};

// Loopback HTTP gateway between the agent bridge and the device (spec 3).
//
// Listens on 127.0.0.1 with a random port while running. Every request is checked by
// GatewayPolicy; recognised safe calls are forwarded to the device unchanged, camera-changing
// calls become Proposals that only Desktop can confirm, everything else is refused.
class GatewayServer : public QObject
{
    Q_OBJECT
    Q_PROPERTY(bool running READ running NOTIFY running_changed)
    Q_PROPERTY(int port READ port NOTIFY running_changed)

public:
    // `discovery_dir` defaults to QDir::homePath() + "/.thorvision" when empty.
    GatewayServer(GatewayDevice &device, Proposals &proposals, AgentActivity &activity,
                  const QString &desktop_version, const QString &discovery_dir = QString(),
                  QObject *parent = nullptr);
    ~GatewayServer() override;

    bool running() const;
    int port() const { return static_cast<int>(_port); }
    QString url() const;
    // WebSocket relays listen on their own loopback port (see start()).
    QString ws_url() const;
    QString token() const { return _token; }
    QString discovery_path() const;

    // Optional. Without a store the region route answers `"region": null`; without a frame
    // source the frame route answers `frame_unavailable`. Not owned.
    void set_store(DesktopStore *store) { _store = store; }
    void set_frame_source(FrameSource *source) { _frames = source; }

    static constexpr int frame_timeout_ms = 3000;
    static constexpr int relay_connect_timeout_ms = 10000;
    static constexpr int max_relay_message_bytes = 16 * 1024 * 1024;

public slots:
    bool start();
    void stop();

signals:
    void running_changed();
    // POST /desktop/v1/focus: bring up the FrameLab view; `camera` is empty when none was named.
    void focus_requested(const QString &camera);

private:
    struct Relay;
    struct PendingUpgrade;
    struct FrameWait;

    struct DeviceReply {
        bool transport_failed = false;
        int status = 0;
        QByteArray body;
        QByteArray content_type;
    };
    using DeviceDone = std::function<void(const DeviceReply &)>;

    GatewayDevice &_device;
    Proposals &_proposals;
    AgentActivity &_activity;
    QString _version;
    QString _dir;
    std::unique_ptr<QHttpServer> _http;
    QNetworkAccessManager _network;
    QString _token;
    quint16 _port = 0;
    std::unique_ptr<QTcpServer> _ws_tcp;
    std::unique_ptr<QWebSocketServer> _ws;
    quint16 _ws_port = 0;
    // Upgrades the policy accepted, by client port, until the WebSocket handshake completes.
    QHash<quint16, GatewayPolicy::Decision> _ws_accepted;
    QHash<QNetworkReply *, DeviceDone> _inflight;

    QStringList _jobs;       // jobs started through the gateway
    QString _open_job;       // job that keeps prepare/test `busy`
    bool _job_starting = false;
    bool _job_polling = false;
    QTimer _job_poll;

    DesktopStore *_store = nullptr;
    FrameSource *_frames = nullptr;
    QList<std::shared_ptr<FrameWait>> _frame_waits;
    QList<std::shared_ptr<PendingUpgrade>> _upgrades;  // accepted, agent handshake not yet done
    QList<std::shared_ptr<Relay>> _relays;

    void handle(const QHttpServerRequest &request, QHttpServerResponder &responder);
    GatewayPolicy::Request policy_request(const QHttpServerRequest &request, bool websocket) const;
    GatewayPolicy::Snapshot snapshot();
    void send_device(const QString &method, const QString &path, const QByteArray &body,
                     const QByteArray &content_type, const QByteArray &idempotency_key, int timeout_ms,
                     DeviceDone done);
    void execute_proposal(const QString &id);
    void note_job_started(const QByteArray &body);
    void note_job_state(const QString &id, int status, const QByteArray &body);
    void poll_job();
    void answer_local(const GatewayPolicy::Decision &decision, const GatewayPolicy::BodyCheck &check,
                      const QString &method, const QString &path, QHttpServerResponder &responder);
    void finish_frame(const std::shared_ptr<FrameWait> &wait, const QByteArray &jpeg);
    void accept_ws_sockets();
    void read_ws_head(QTcpSocket *socket);
    void start_relay(QWebSocket *agent, const GatewayPolicy::Decision &decision);
    // Closes both sides; `going_away` when the gateway stops, otherwise a normal close.
    void end_relay(const std::shared_ptr<Relay> &relay, bool going_away = false);
    void drop_expired_upgrades();
    void write_discovery();
    void remove_discovery();
    QString device_origin() const;
    QString device_prefix() const;

    static QString device_message(const DeviceReply &reply);
    static QString new_token();
    static int timeout_for(GatewayPolicy::Route route);
};
