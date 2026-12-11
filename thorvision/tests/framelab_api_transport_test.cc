// Live check of ExtensionClient against a device analytics service (no GUI).
//
//   extension-client-smoke --api-transport-test      (local fixture only)
//   extension-client-smoke --api-only                (read-only device check)
//   extension-client-smoke --lifecycle <camera id> <local recorded segment>
//
// Lifecycle mode is an explicit developer integration test: it changes analytics activation.
// It requires a developer-deployed API at THORVISION_DEVICE_HOST/THORVISION_DEVICE_PORT,
// a test-source encoder, a tested package named "box", and a local recording of that
// stream with frame references matching the live results. Segment transfer is outside
// this test. No remote shell or device-deployment operation is performed here.
#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQmlEngine>
#include <QTemporaryDir>
#include <QThread>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QWebSocketServer>
#include <cstdio>
#include <functional>
#include <memory>

#include "../src/CameraModel.h"
#include "../src/ExtensionClient.h"
#include "xdaqvc/analytics.h"

namespace
{
int failures = 0;

void check(bool condition, const char *what)
{
    std::printf("%s %s\n", condition ? "ok  " : "FAIL", what);
    std::fflush(stdout);
    if (!condition) ++failures;
}

bool wait_for(const std::function<bool()> &condition, int timeout_ms)
{
    QElapsedTimer timer;
    timer.start();
    while (!condition()) {
        if (timer.elapsed() > timeout_ms) return false;
        QCoreApplication::processEvents(QEventLoop::AllEvents, 50);
    }
    return true;
}

QString run_state(ExtensionClient &client, const QString &camera)
{
    return client.camera(camera).value("run").toMap().value("state").toString();
}

int api_transport_test()
{
    QTcpServer http;
    QWebSocketServer events("analytics API fixture", QWebSocketServer::NonSecureMode);
    check(http.listen(QHostAddress::LocalHost, 0), "local API fixture listens");
    if (!http.isListening()) return 1;
    QStringList requests;
    int event_connections = 0;
    bool available = true;
    QObject::connect(&events, &QWebSocketServer::newConnection, [&] {
        auto socket = events.nextPendingConnection();
        ++event_connections;
        QObject::connect(socket, &QWebSocket::disconnected, socket, &QObject::deleteLater);
    });
    QObject::connect(&http, &QTcpServer::newConnection, [&] {
        while (http.hasPendingConnections()) {
            auto socket = http.nextPendingConnection();
            QObject::connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
                const auto pending = socket->peek(socket->bytesAvailable());
                if (!pending.contains("\r\n\r\n")) return;
                const auto parts = pending.split(' ');
                if (parts.size() < 2) return;
                const auto path = QString::fromUtf8(parts[1]).section('?', 0, 0);
                requests.append(path);
                if (pending.toLower().contains("upgrade: websocket")) {
                    socket->disconnect(socket, &QTcpSocket::readyRead, nullptr, nullptr);
                    events.handleConnection(socket);
                    return;
                }
                socket->readAll();
                QByteArray body;
                int status = available ? 200 : 503;
                if (path == "/analytics/v1/capabilities") body = R"({"sdk":"0.1.0"})";
                else if (path == "/analytics/v1/packages")
                    body = R"({"packages":[{"digest":"fixture","ready":true,"can_delete":false}]})";
                else if (path == "/analytics/v1/state") body = R"({"cameras":{}})";
                else { status = 404; body = "{}"; }
                socket->write("HTTP/1.1 " + QByteArray::number(status) + " " +
                              (status == 200 ? "OK" : "Unavailable") + "\r\nContent-Type: application/json\r\n" +
                              "Connection: close\r\nContent-Length: " + QByteArray::number(body.size()) +
                              "\r\n\r\n" + body);
                socket->disconnectFromHost();
                QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
            });
        }
    });

    // Old installations may still carry these variables. They must never enable
    // an alternate transport or expose credentials in the product anymore.
    qputenv("THORVISION_ANALYTICS_TRANSPORT", "ssh");
    qputenv("THORVISION_DEVICE_SSH_USER", "obsolete-user");
    qputenv("THORVISION_EXTENSIONS_PORT", "1");
    qputenv("THORVISION_DEVICE_HOST", "127.0.0.1");
    qputenv("THORVISION_DEVICE_PORT", QByteArray::number(http.serverPort()));
    qputenv("THORVISION_ANALYTICS_AUTOCONNECT", "1");
    CameraModel cameras;
    ExtensionClient client(cameras);
    int package_updates = 0, state_updates = 0;
    QObject::connect(&client, &ExtensionClient::packages_changed, [&] { ++package_updates; });
    QObject::connect(&client, &ExtensionClient::state_changed, [&] { ++state_updates; });
    check(client.metaObject()->indexOfProperty("ssh_user") == -1 &&
              client.metaObject()->indexOfProperty("remote_port") == -1,
          "product exposes no SSH account or tunnel-port settings");
    check(wait_for([&] { return client.connected() && !client.packages().isEmpty() && event_connections > 0 &&
                               package_updates > 0 && state_updates > 0; }, 5000),
          "automatic API connection, package catalog and WebSocket events work with obsolete SSH settings");
    check(client.extensions_url() == QString("http://127.0.0.1:%1/analytics").arg(http.serverPort()),
          "all analytics traffic uses the configured device API gateway");
    check(client.connection_detail().contains("device API"), "connection describes API access");
    client.preparation_status("operation in progress", true);
    check(client.busy(), "pending local operation is visible before disconnect");
    client.disconnect_device();
    check(!client.connected() && client.extensions_url().isEmpty(), "explicit disconnect clears connection");
    check(!client.busy() && client.message().contains("Check the operation status"),
          "disconnect clears a pending UI operation without claiming device cancellation");

    available = false;
    client.connect_device();
    check(wait_for([&] { return client.connection_state() == "Service unavailable"; }, 15000),
          "missing API produces an actionable unavailable state");
    check(client.connection_detail().contains("administrator") &&
              !client.connection_detail().contains("SSH", Qt::CaseInsensitive),
          "service failure directs the user to the device administrator, without a shell-login prompt");
    available = true;
    check(wait_for([&] { return client.connected() && event_connections > 1 &&
                               package_updates > 1 && state_updates > 1; }, 8000),
          "automatic API retry recovers when the developer-deployed service returns");
    client.disconnect_device();
    const auto request_count = requests.size();
    wait_for([] { return false; }, 1200);
    check(requests.size() == request_count, "explicit disconnect stops API polling and retry");
    std::printf("%s (%d failure(s))\n", failures ? "FAILED" : "PASSED", failures);
    return failures ? 1 : 0;
}
}  // namespace

int main(int argc, char *argv[])
{
    QCoreApplication app(argc, argv);
    return api_transport_test();
}
