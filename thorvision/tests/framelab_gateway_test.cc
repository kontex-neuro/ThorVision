// FrameLab gateway checks (no GUI, no device): policy table, body validation, proposals and the
// HTTP server against a local fake device. Exit code = number of failures.
#include <QCoreApplication>
#include <QElapsedTimer>
#include <QFile>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QTimer>
#include <QWebSocket>
#include <QWebSocketServer>
#include <cmath>
#include <cstdio>
#include <functional>
#include <nlohmann/json.hpp>

#include "../src/gateway/AgentActivity.h"
#include "../src/gateway/DesktopStore.h"
#include "../src/gateway/GatewayPolicy.h"
#include "../src/gateway/GatewayServer.h"
#include "../src/gateway/Proposals.h"

namespace
{
int failures = 0;

void check(bool condition, const QString &what)
{
    std::printf("%s %s\n", condition ? "ok  " : "FAIL", what.toUtf8().constData());
    std::fflush(stdout);
    if (!condition) ++failures;
}

bool wait_for(const std::function<bool()> &condition, int timeout_ms)
{
    QElapsedTimer timer;
    timer.start();
    while (!condition()) {
        if (timer.elapsed() > timeout_ms) return false;
        QCoreApplication::processEvents(QEventLoop::AllEvents, 20);
    }
    return true;
}

void settle(int ms)
{
    wait_for([] { return false; }, ms);
}

// ---------------------------------------------------------------------------------------------
// Policy table

using P = GatewayPolicy;
const QString token = QStringLiteral("ab").repeated(32);
const QString host = QStringLiteral("127.0.0.1:5000");
const QString digest = QStringLiteral("0123456789abcdef").repeated(4);
const QString proposal_id = QStringLiteral("0123456789abcdef").repeated(2);

P::Snapshot connected_snapshot()
{
    P::Snapshot snapshot;
    snapshot.connected = true;
    snapshot.camera_ids = {QStringLiteral("cam0"), QStringLiteral("cam 1")};
    snapshot.gateway_jobs = {QStringLiteral("job1")};
    snapshot.expected_token = token;
    snapshot.expected_host = host;
    snapshot.device_prefix = QStringLiteral("/framelab");
    return snapshot;
}

P::Request make_request(const QString &method, const QString &path, const QString &query = {},
                        const QString &content_type = {}, qint64 length = 0)
{
    P::Request request;
    request.method = method;
    request.path = path;
    request.query = query;
    request.content_type = content_type;
    request.content_length = length;
    request.authorization = QStringLiteral("Bearer ") + token;
    request.host = host;
    return request;
}

QString kind_name(P::Kind kind)
{
    switch (kind) {
    case P::Kind::Deny:
        return QStringLiteral("Deny");
    case P::Kind::Forward:
        return QStringLiteral("Forward");
    case P::Kind::Human:
        return QStringLiteral("Human");
    case P::Kind::Local:
        return QStringLiteral("Local");
    case P::Kind::Relay:
        return QStringLiteral("Relay");
    }
    return {};
}

void expect(const QString &name, const P::Decision &decision, P::Kind kind, const QString &error = {},
            int status = 0)
{
    const bool good = decision.kind == kind && decision.error == error && decision.status == status;
    QString what = name;
    if (!good)
        what += QStringLiteral("  [got %1 %2 %3: %4]")
                    .arg(kind_name(decision.kind), decision.error)
                    .arg(decision.status)
                    .arg(decision.detail);
    check(good, what);
}

void expect_deny(const QString &name, const P::Request &request, const P::Snapshot &snapshot, const QString &error,
                 int status)
{
    expect(name, P::decide(request, snapshot), P::Kind::Deny, error, status);
}

struct RouteCase {
    QString method;
    QString path;
    QString query;
    QString content_type;
    qint64 length;
    P::Kind kind;
    QString device_path;
};

void policy_table()
{
    std::printf("-- policy table\n");
    const P::Snapshot snapshot = connected_snapshot();
    const QString json = QStringLiteral("application/json");
    const QString octet = QStringLiteral("application/octet-stream");
    const QList<RouteCase> routes = {
        {"GET", "/framelab/v1/capabilities", "", "", 0, P::Kind::Forward, "/framelab/v1/capabilities"},
        {"GET", "/framelab/v1/state", "", "", 0, P::Kind::Forward, "/framelab/v1/state"},
        {"GET", "/framelab/v1/packages", "", "", 0, P::Kind::Forward, "/framelab/v1/packages"},
        {"GET", "/framelab/v1/jobs/job1", "", "", 0, P::Kind::Forward, "/framelab/v1/jobs/job1"},
        {"GET", "/cameras", "", "", 0, P::Kind::Forward, "/cameras"},
        {"GET", "/version", "", "", 0, P::Kind::Forward, "/version"},
        {"GET", "/digital-io", "", "", 0, P::Kind::Forward, "/digital-io"},
        {"POST", "/framelab/v1/packages", "", octet, 1000, P::Kind::Forward, "/framelab/v1/packages"},
        {"POST", "/framelab/v1/packages/" + digest + "/prepare", "", "", 0, P::Kind::Forward,
         "/framelab/v1/packages/" + digest + "/prepare"},
        {"POST", "/framelab/v1/packages/" + digest + "/test", "", json, 2, P::Kind::Forward,
         "/framelab/v1/packages/" + digest + "/test"},
        {"PUT", "/digital-io/outputs", "", json, 100, P::Kind::Forward, "/digital-io/outputs"},
        {"PUT", "/framelab/v1/cameras/cam0/extension", "", json, 100, P::Kind::Human,
         "/framelab/v1/cameras/cam0/extension"},
        {"DELETE", "/framelab/v1/cameras/cam0/extension", "revision=3", "", 0, P::Kind::Human,
         "/framelab/v1/cameras/cam0/extension?revision=3"},
        {"POST", "/framelab/v1/cleanup/plan", "", json, 50, P::Kind::Forward, "/framelab/v1/cleanup/plan"},
        {"POST", "/framelab/v1/cleanup/execute", "", json, 20, P::Kind::Human, "/framelab/v1/cleanup/execute"},
        {"GET", "/desktop/v1/status", "", "", 0, P::Kind::Local, ""},
        {"GET", "/desktop/v1/proposals/" + proposal_id, "", "", 0, P::Kind::Local, ""},
        {"GET", "/desktop/v1/cameras/cam0/region", "", "", 0, P::Kind::Local, ""},
        {"GET", "/desktop/v1/cameras/cam0/frame", "", "", 0, P::Kind::Local, ""},
        {"POST", "/desktop/v1/focus", "", "", 0, P::Kind::Local, ""},
    };

    for (const RouteCase &route : routes) {
        const QString name = route.method + QLatin1Char(' ') + route.path;
        const P::Request good = make_request(route.method, route.path, route.query, route.content_type, route.length);
        const P::Decision accepted = P::decide(good, snapshot);
        expect(name + " accepted", accepted, route.kind);
        if (!route.device_path.isEmpty())
            check(accepted.device_path == route.device_path && accepted.device_method == route.method,
                  name + " forwards to " + route.device_path + " [got " + accepted.device_path + "]");

        P::Request bad = good;
        bad.authorization = QStringLiteral("Bearer ") + QStringLiteral("cd").repeated(32);
        expect_deny(name + " bad token", bad, snapshot, "unauthorized", 401);
        bad = good;
        bad.authorization.clear();
        expect_deny(name + " missing token", bad, snapshot, "unauthorized", 401);
        bad = good;
        bad.has_origin = true;
        expect_deny(name + " Origin present", bad, snapshot, "unauthorized", 401);
        bad = good;
        bad.host = QStringLiteral("localhost:5000");
        expect_deny(name + " wrong Host", bad, snapshot, "unauthorized", 401);
        bad = good;
        bad.query = route.query.isEmpty() ? QStringLiteral("x=1") : route.query + QStringLiteral("&x=1");
        expect_deny(name + " extra query key", bad, snapshot, "invalid_request", 400);

        P::Snapshot disconnected = snapshot;
        disconnected.connected = false;
        if (route.kind == P::Kind::Local)
            expect(name + " answered locally while disconnected", P::decide(good, disconnected), P::Kind::Local);
        else
            expect_deny(name + " disconnected", good, disconnected, "not_connected", 503);

        if (route.method == "GET" || route.method == "DELETE") {
            bad = good;
            bad.content_length = 10;
            bad.content_type = json;
            expect_deny(name + " with a body", bad, snapshot, "invalid_request", 400);
        }
    }

    // Alias and device prefix.
    {
        const P::Decision alias = P::decide(make_request("GET", "/analytics/v1/state"), snapshot);
        expect("GET /analytics/v1/state accepted as alias", alias, P::Kind::Forward);
        check(alias.device_path == "/framelab/v1/state", "alias forwards with the device prefix /framelab");
        P::Snapshot legacy = snapshot;
        legacy.device_prefix = QStringLiteral("/analytics");
        const P::Decision old = P::decide(make_request("GET", "/framelab/v1/packages"), legacy);
        check(old.device_path == "/analytics/v1/packages", "/framelab forwards to a legacy /analytics device");
    }

    // Camera parameters.
    {
        const P::Decision spaced =
            P::decide(make_request("PUT", "/framelab/v1/cameras/cam%201/extension", "", "application/json", 10),
                      snapshot);
        expect("URL-encoded camera id accepted", spaced, P::Kind::Human);
        check(spaced.camera == "cam 1" && spaced.device_path == "/framelab/v1/cameras/cam%201/extension",
              "camera id is decoded and re-encoded for the device");
        expect_deny("PUT extension unknown camera",
                    make_request("PUT", "/framelab/v1/cameras/cam9/extension", "", "application/json", 10), snapshot,
                    "unknown_camera", 404);
        expect_deny("DELETE extension unknown camera",
                    make_request("DELETE", "/framelab/v1/cameras/cam9/extension", "revision=1"), snapshot,
                    "unknown_camera", 404);
        const P::Decision stop = P::decide(make_request("DELETE", "/framelab/v1/cameras/cam0/extension", "revision=3"),
                                           snapshot);
        check(stop.revision == 3 && stop.camera == "cam0", "DELETE extension carries camera and revision");
        expect_deny("DELETE extension without revision",
                    make_request("DELETE", "/framelab/v1/cameras/cam0/extension"), snapshot, "invalid_request", 400);
        expect_deny("DELETE extension negative revision",
                    make_request("DELETE", "/framelab/v1/cameras/cam0/extension", "revision=-1"), snapshot,
                    "invalid_request", 400);
        expect_deny("DELETE extension non-numeric revision",
                    make_request("DELETE", "/framelab/v1/cameras/cam0/extension", "revision=abc"), snapshot,
                    "invalid_request", 400);
    }

    // Digests.
    for (const QString &action : {QStringLiteral("prepare"), QStringLiteral("test")}) {
        const QString base = QStringLiteral("/framelab/v1/packages/%1/") + action;
        expect_deny("POST " + action + " uppercase digest", make_request("POST", base.arg(digest.toUpper())), snapshot,
                    "invalid_request", 400);
        expect_deny("POST " + action + " short digest", make_request("POST", base.arg(digest.left(63))), snapshot,
                    "invalid_request", 400);
        expect_deny("POST " + action + " wrong content type",
                    make_request("POST", base.arg(digest), "", "text/plain", 2), snapshot, "invalid_request", 400);
        expect_deny("POST " + action + " oversized JSON",
                    make_request("POST", base.arg(digest), "", "application/json", P::json_limit + 1), snapshot,
                    "payload_too_large", 413);
        P::Snapshot running = snapshot;
        running.job_open = true;
        expect_deny("POST " + action + " busy while a job runs", make_request("POST", base.arg(digest)), running,
                    "busy", 409);
        const P::Decision accepted = P::decide(make_request("POST", base.arg(digest)), snapshot);
        check(accepted.digest == digest, "POST " + action + " carries the digest");
    }

    // Content types and sizes.
    expect_deny("POST packages wrong content type",
                make_request("POST", "/framelab/v1/packages", "", "application/json", 10), snapshot,
                "invalid_request", 400);
    expect_deny("POST packages empty upload", make_request("POST", "/framelab/v1/packages", "", "application/octet-stream", 0),
                snapshot, "invalid_request", 400);
    expect_deny("POST packages oversized upload",
                make_request("POST", "/framelab/v1/packages", "", "application/octet-stream", P::upload_limit + 1),
                snapshot, "payload_too_large", 413);
    expect("POST packages at the limit",
           P::decide(make_request("POST", "/framelab/v1/packages", "", "application/octet-stream; x=y", P::upload_limit),
                     snapshot),
           P::Kind::Forward);
    for (const RouteCase &route : routes) {
        if (route.content_type != "application/json" || route.path.endsWith("/test")) continue;
        const QString name = route.method + QLatin1Char(' ') + route.path;
        expect_deny(name + " wrong content type",
                    make_request(route.method, route.path, route.query, "text/plain", route.length), snapshot,
                    "invalid_request", 400);
        expect_deny(name + " empty JSON body",
                    make_request(route.method, route.path, route.query, "application/json", 0), snapshot,
                    "invalid_request", 400);
        expect_deny(name + " oversized JSON body",
                    make_request(route.method, route.path, route.query, "application/json", P::json_limit + 1),
                    snapshot, "payload_too_large", 413);
    }

    // Busy proposals.
    {
        P::Snapshot open = snapshot;
        open.proposal_cameras = {QStringLiteral("cam0")};
        expect_deny("PUT extension busy with an open proposal",
                    make_request("PUT", "/framelab/v1/cameras/cam0/extension", "", "application/json", 10), open, "busy",
                    409);
        expect_deny("DELETE extension busy with an open proposal",
                    make_request("DELETE", "/framelab/v1/cameras/cam0/extension", "revision=3"), open, "busy", 409);
        expect("other camera is not busy",
               P::decide(make_request("PUT", "/framelab/v1/cameras/cam%201/extension", "", "application/json", 10), open),
               P::Kind::Human);
        open.proposal_cameras = {QString()};
        expect_deny("POST cleanup/execute busy with an open cleanup proposal",
                    make_request("POST", "/framelab/v1/cleanup/execute", "", "application/json", 10), open, "busy", 409);
    }

    // Jobs and proposal ids.
    expect_deny("GET job not started through the gateway", make_request("GET", "/framelab/v1/jobs/other"), snapshot,
                "unsupported_operation", 404);
    expect_deny("GET job malformed id", make_request("GET", "/framelab/v1/jobs/a%20b"), snapshot, "invalid_request", 400);
    expect_deny("GET proposal malformed id", make_request("GET", "/desktop/v1/proposals/XYZ"), snapshot,
                "invalid_request", 400);

    // Unlisted methods and paths, WebSocket-only routes without an upgrade, refused streams.
    const QList<QPair<QString, QString>> unlisted = {
        {"GET", "/"},
        {"GET", "/framelab"},
        {"GET", "/framelab/v1"},
        {"GET", "/framelab/v2/state"},
        {"GET", "/framelab/v1/unknown"},
        {"GET", "/framelab/v1/packages/"},
        {"GET", "//cameras"},
        {"GET", "/framelab/v1/../v1/state"},
        {"DELETE", "/framelab/v1/state"},
        {"POST", "/framelab/v1/capabilities"},
        {"PATCH", "/cameras"},
        {"HEAD", "/cameras"},
        {"OPTIONS", "/version"},
        {"PUT", "/digital-io"},
        {"GET", "/digital-io/outputs"},
        {"GET", "/framelab/v1/cameras/cam0/extension"},
        {"POST", "/framelab/v1/cameras/cam0/extension"},
        {"GET", "/framelab/v1/cleanup/plan"},
        {"DELETE", "/framelab/v1/packages/" + digest},
        {"POST", "/jpeg"},
        {"POST", "/h265"},
        {"GET", "/jpeg"},
        {"GET", "/framelab/v1/cameras/cam0/preview"},
        {"GET", "/framelab/v1/jobs/job1/proxy"},
        {"GET", "/analytics/v1/cameras/cam0/preview"},
        {"GET", "/framelab/v1/events"},
        {"PUT", "/desktop/v1/cameras/cam0/region"},
        {"DELETE", "/desktop/v1/cameras/cam0/region"},
        {"POST", "/desktop/v1/cameras/cam0/frame"},
        {"GET", "/desktop/v1/cameras/cam0"},
        {"GET", "/desktop/v1/cameras/cam0/region/x"},
        {"GET", "/desktop/v1/focus"},
        {"POST", "/desktop/v1/status"},
        {"GET", "/desktop/v2/status"},
    };
    for (const auto &entry : unlisted)
        expect_deny(entry.first + " " + entry.second + " unsupported", make_request(entry.first, entry.second), snapshot,
                    "unsupported_operation", 404);

    // WebSocket upgrades: gateway token in the access_token query parameter (more in relay_policy).
    {
        P::Request ws = make_request("GET", "/framelab/v1/cameras/cam0/preview", "access_token=" + token);
        ws.websocket = true;
        ws.authorization.clear();
        expect("WS preview with access_token is relayed", P::decide(ws, snapshot), P::Kind::Relay);
        ws.query.clear();
        expect_deny("WS preview without token is unauthorized", ws, snapshot, "unauthorized", 401);
        ws = make_request("GET", "/framelab/v1/jobs/job1/proxy", "token=" + token);
        ws.websocket = true;
        ws.authorization.clear();
        expect_deny("WS job proxy with the gateway token as `token` is unauthorized", ws, snapshot, "unauthorized",
                    401);
        ws = make_request("GET", "/cameras", "access_token=" + token);
        ws.websocket = true;
        expect_deny("WS on an HTTP route is unsupported", ws, snapshot, "unsupported_operation", 404);
    }

    // Check order.
    {
        P::Request request = make_request("GET", "/nowhere");
        request.authorization.clear();
        expect_deny("auth is checked before the route", request, snapshot, "unauthorized", 401);
        P::Snapshot disconnected = snapshot;
        disconnected.connected = false;
        expect_deny("route is checked before state", make_request("GET", "/nowhere"), disconnected,
                    "unsupported_operation", 404);
        expect_deny("parameters are checked before state",
                    make_request("POST", "/framelab/v1/packages/" + digest.toUpper() + "/prepare"), disconnected,
                    "invalid_request", 400);
        expect_deny("not_connected before unknown_camera",
                    make_request("PUT", "/framelab/v1/cameras/cam9/extension", "", "application/json", 10), disconnected,
                    "not_connected", 503);
        P::Snapshot empty = snapshot;
        empty.expected_token.clear();
        P::Request blank = make_request("GET", "/cameras");
        blank.authorization = QStringLiteral("Bearer ");
        expect_deny("no token configured refuses everything", blank, empty, "unauthorized", 401);
    }

    check(P::constant_time_equals("abc", "abc") && !P::constant_time_equals("abc", "abd") &&
              !P::constant_time_equals("abc", "abcd") && !P::constant_time_equals("", ""),
          "constant-time token comparison");
}

// ---------------------------------------------------------------------------------------------
// Body validation

void expect_body(const QString &name, P::Route route, const QByteArray &body, bool ok)
{
    const P::BodyCheck result = P::validate_body(route, body);
    check(result.ok == ok, name + (result.ok == ok ? QString() : QStringLiteral(" [") + result.detail + "]"));
}

void body_validation()
{
    std::printf("-- body validation\n");
    const QByteArray d = digest.toLatin1();
    using R = P::Route;

    const QByteArray put = R"({"digest":")" + d + R"(","config":{"threshold":2},"revision":3})";
    expect_body("PUT extension valid", R::PutExtension, put, true);
    const P::BodyCheck parsed = P::validate_body(R::PutExtension, put);
    check(parsed.digest == digest && parsed.revision == 3, "PUT extension body yields digest and revision");
    expect_body("PUT extension revision 0", R::PutExtension, R"({"digest":")" + d + R"(","config":{},"revision":0})",
                true);
    expect_body("PUT extension unknown key", R::PutExtension,
                R"({"digest":")" + d + R"(","config":{},"revision":3,"force":true})", false);
    expect_body("PUT extension missing revision", R::PutExtension, R"({"digest":")" + d + R"(","config":{}})", false);
    expect_body("PUT extension uppercase digest", R::PutExtension,
                R"({"digest":")" + d.toUpper() + R"(","config":{},"revision":3})", false);
    expect_body("PUT extension config not an object", R::PutExtension,
                R"({"digest":")" + d + R"(","config":[],"revision":3})", false);
    expect_body("PUT extension negative revision", R::PutExtension,
                R"({"digest":")" + d + R"(","config":{},"revision":-1})", false);
    expect_body("PUT extension fractional revision", R::PutExtension,
                R"({"digest":")" + d + R"(","config":{},"revision":1.5})", false);
    expect_body("PUT extension string revision", R::PutExtension,
                R"({"digest":")" + d + R"(","config":{},"revision":"3"})", false);
    expect_body("PUT extension not JSON", R::PutExtension, "digest=x", false);
    expect_body("PUT extension array", R::PutExtension, "[]", false);
    expect_body("PUT extension empty", R::PutExtension, "", false);

    expect_body("cleanup plan valid", R::CleanupPlan,
                R"({"packages":[")" + d + R"("],"include_unused_cache":true})", true);
    expect_body("cleanup plan empty list", R::CleanupPlan, R"({"packages":[],"include_unused_cache":false})", true);
    expect_body("cleanup plan packages not array", R::CleanupPlan,
                R"({"packages":")" + d + R"(","include_unused_cache":true})", false);
    expect_body("cleanup plan bad digest", R::CleanupPlan, R"({"packages":["abc"],"include_unused_cache":true})",
                false);
    expect_body("cleanup plan flag not bool", R::CleanupPlan, R"({"packages":[],"include_unused_cache":"yes"})", false);
    expect_body("cleanup plan unknown key", R::CleanupPlan,
                R"({"packages":[],"include_unused_cache":true,"all":true})", false);
    expect_body("cleanup plan missing flag", R::CleanupPlan, R"({"packages":[]})", false);

    expect_body("cleanup execute valid", R::CleanupExecute, R"({"id":"plan-1"})", true);
    expect_body("cleanup execute empty id", R::CleanupExecute, R"({"id":""})", false);
    expect_body("cleanup execute numeric id", R::CleanupExecute, R"({"id":1})", false);
    expect_body("cleanup execute unknown key", R::CleanupExecute, R"({"id":"plan-1","force":true})", false);

    const QByteArray outputs =
        R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","mask":3,"values":1})";
    expect_body("digital outputs valid", R::DigitalOutputs, outputs, true);
    expect_body("digital outputs values outside mask", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","mask":1,"values":2})", false);
    expect_body("digital outputs mask over 255", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","mask":256,"values":0})", false);
    expect_body("digital outputs negative values", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","mask":3,"values":-1})", false);
    expect_body("digital outputs numeric expected_revision", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":7,"mask":3,"values":1})", false);
    expect_body("digital outputs unknown key", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","mask":3,"values":1,"x":0})",
                false);
    expect_body("digital outputs missing mask", R::DigitalOutputs,
                R"({"request_id":"r1","publisher_instance":"p1","expected_revision":"7","values":1})", false);

    for (const P::Route route : {R::Prepare, R::Test}) {
        const QString name = route == R::Prepare ? QStringLiteral("prepare") : QStringLiteral("test");
        expect_body(name + " empty body", route, "", true);
        expect_body(name + " empty object", route, "{}", true);
        expect_body(name + " object", route, R"({"fixture":"default"})", true);
        expect_body(name + " array", route, "[]", false);
        expect_body(name + " not JSON", route, "go", false);
    }

    expect_body("focus empty body", R::DesktopFocus, "", true);
    expect_body("focus empty object", R::DesktopFocus, "{}", true);
    expect_body("focus with camera", R::DesktopFocus, R"({"camera":"cam0"})", true);
    check(P::validate_body(R::DesktopFocus, R"({"camera":"cam 1"})").camera == "cam 1",
          "focus body yields the camera");
    check(P::validate_body(R::DesktopFocus, "").camera.isEmpty(), "focus without a body names no camera");
    expect_body("focus unknown key", R::DesktopFocus, R"({"camera":"cam0","x":1})", false);
    expect_body("focus only an unknown key", R::DesktopFocus, R"({"window":"main"})", false);
    expect_body("focus numeric camera", R::DesktopFocus, R"({"camera":1})", false);
    expect_body("focus empty camera", R::DesktopFocus, R"({"camera":""})", false);
    expect_body("focus array", R::DesktopFocus, "[]", false);
    expect_body("focus not JSON", R::DesktopFocus, "cam0", false);
}

// ---------------------------------------------------------------------------------------------
// Policy for the G2 routes: relays and Desktop camera routes

P::Request ws_request(const QString &path, const QString &query)
{
    P::Request request = make_request("GET", path, query);
    request.websocket = true;
    request.authorization.clear();
    return request;
}

void relay_policy()
{
    std::printf("-- relay and desktop route policy\n");
    const P::Snapshot snapshot = connected_snapshot();
    P::Snapshot disconnected = snapshot;
    disconnected.connected = false;
    const QString access = QStringLiteral("access_token=") + token;
    const QString wrong = QStringLiteral("access_token=") + QStringLiteral("cd").repeated(32);

    // Preview.
    const QString preview = QStringLiteral("/framelab/v1/cameras/cam0/preview");
    P::Decision decision = P::decide(ws_request(preview, access), snapshot);
    expect("WS preview accepted", decision, P::Kind::Relay);
    check(decision.route == P::Route::Preview && decision.camera == "cam0" &&
              decision.device_path == "/framelab/v1/cameras/cam0/preview",
          "WS preview relays to the same path without access_token [got " + decision.device_path + "]");
    decision = P::decide(ws_request("/analytics/v1/cameras/cam0/preview", access), snapshot);
    check(decision.kind == P::Kind::Relay && decision.device_path == "/framelab/v1/cameras/cam0/preview",
          "WS preview /analytics alias relays with the device prefix");
    P::Snapshot legacy = snapshot;
    legacy.device_prefix = QStringLiteral("/analytics");
    check(P::decide(ws_request(preview, access), legacy).device_path == "/analytics/v1/cameras/cam0/preview",
          "WS preview to a legacy /analytics device");
    decision = P::decide(ws_request("/framelab/v1/cameras/cam%201/preview", access), snapshot);
    check(decision.kind == P::Kind::Relay && decision.device_path == "/framelab/v1/cameras/cam%201/preview",
          "WS preview camera id is decoded and re-encoded");
    expect_deny("WS preview bad token", ws_request(preview, wrong), snapshot, "unauthorized", 401);
    expect_deny("WS preview missing token", ws_request(preview, ""), snapshot, "unauthorized", 401);
    expect_deny("WS preview gateway token as `token`", ws_request(preview, "token=" + token), snapshot,
                "unauthorized", 401);
    P::Request bad = ws_request(preview, access);
    bad.has_origin = true;
    expect_deny("WS preview Origin present", bad, snapshot, "unauthorized", 401);
    bad = ws_request(preview, access);
    bad.host = QStringLiteral("localhost:5000");
    expect_deny("WS preview wrong Host", bad, snapshot, "unauthorized", 401);
    bad = ws_request(preview, access);
    bad.authorization = QStringLiteral("Bearer ") + token;
    bad.query.clear();
    expect_deny("WS preview with only a Bearer header", bad, snapshot, "unauthorized", 401);
    expect_deny("WS preview extra query key", ws_request(preview, access + "&x=1"), snapshot, "invalid_request", 400);
    expect_deny("WS preview with a device token", ws_request(preview, access + "&token=abc"), snapshot,
                "invalid_request", 400);
    expect_deny("WS preview repeated access_token", ws_request(preview, access + "&" + access), snapshot,
                "invalid_request", 400);
    expect_deny("WS preview unknown camera", ws_request("/framelab/v1/cameras/cam9/preview", access), snapshot,
                "unknown_camera", 404);
    expect_deny("WS preview disconnected", ws_request(preview, access), disconnected, "not_connected", 503);
    P::Snapshot full = snapshot;
    full.preview_relays = P::max_preview_relays - 1;
    expect("WS preview below the limit", P::decide(ws_request(preview, access), full), P::Kind::Relay);
    full.preview_relays = P::max_preview_relays;
    expect_deny("WS fifth preview is busy", ws_request(preview, access), full, "busy", 409);

    // Job proxy.
    const QString proxy = QStringLiteral("/framelab/v1/jobs/job1/proxy");
    const QString with_token = access + QStringLiteral("&token=dev-Token_1");
    decision = P::decide(ws_request(proxy, with_token), snapshot);
    expect("WS job proxy accepted", decision, P::Kind::Relay);
    check(decision.route == P::Route::JobProxy && decision.id == "job1" &&
              decision.device_path == "/framelab/v1/jobs/job1/proxy?token=dev-Token_1",
          "WS job proxy passes token to the device [got " + decision.device_path + "]");
    check(!decision.device_path.contains("access_token") && !decision.device_path.contains(token),
          "WS job proxy never passes the gateway token on");
    expect("WS job proxy parameters in any order",
           P::decide(ws_request(proxy, QStringLiteral("token=abc&") + access), snapshot), P::Kind::Relay);
    expect("WS job proxy 256-character token",
           P::decide(ws_request(proxy, access + "&token=" + QString(256, QLatin1Char('a'))), snapshot),
           P::Kind::Relay);
    expect_deny("WS job proxy bad token", ws_request(proxy, wrong + "&token=abc"), snapshot, "unauthorized", 401);
    bad = ws_request(proxy, with_token);
    bad.has_origin = true;
    expect_deny("WS job proxy Origin present", bad, snapshot, "unauthorized", 401);
    bad = ws_request(proxy, with_token);
    bad.host = QStringLiteral("127.0.0.1:5001");
    expect_deny("WS job proxy wrong Host", bad, snapshot, "unauthorized", 401);
    expect_deny("WS job proxy for a job not started through the gateway",
                ws_request("/framelab/v1/jobs/other/proxy", with_token), snapshot, "unsupported_operation", 404);
    expect_deny("WS job proxy malformed job id", ws_request("/framelab/v1/jobs/a%20b/proxy", with_token), snapshot,
                "invalid_request", 400);
    expect_deny("WS job proxy missing token", ws_request(proxy, access), snapshot, "invalid_request", 400);
    expect_deny("WS job proxy empty token", ws_request(proxy, access + "&token="), snapshot, "invalid_request", 400);
    expect_deny("WS job proxy token without value", ws_request(proxy, access + "&token"), snapshot,
                "invalid_request", 400);
    expect_deny("WS job proxy token with an encoded slash", ws_request(proxy, access + "&token=a%2Fb"), snapshot,
                "invalid_request", 400);
    expect_deny("WS job proxy token with a dot", ws_request(proxy, access + "&token=a.b"), snapshot,
                "invalid_request", 400);
    expect_deny("WS job proxy 257-character token",
                ws_request(proxy, access + "&token=" + QString(257, QLatin1Char('a'))), snapshot, "invalid_request",
                400);
    expect_deny("WS job proxy repeated token", ws_request(proxy, with_token + "&token=abc"), snapshot,
                "invalid_request", 400);
    expect_deny("WS job proxy extra query key", ws_request(proxy, with_token + "&x=1"), snapshot, "invalid_request",
                400);
    expect_deny("WS job proxy disconnected", ws_request(proxy, with_token), disconnected, "not_connected", 503);
    P::Snapshot open = snapshot;
    open.proxy_jobs = {QStringLiteral("job1")};
    expect_deny("WS second job proxy for the same job is busy", ws_request(proxy, with_token), open, "busy", 409);
    open.gateway_jobs.append(QStringLiteral("job2"));
    expect("WS job proxy for another job is not busy",
           P::decide(ws_request("/framelab/v1/jobs/job2/proxy", with_token), open), P::Kind::Relay);

    // Desktop camera routes.
    for (const QString &leaf : {QStringLiteral("region"), QStringLiteral("frame")}) {
        const QString path = QStringLiteral("/desktop/v1/cameras/%1/") + leaf;
        decision = P::decide(make_request("GET", path.arg("cam%201")), snapshot);
        check(decision.kind == P::Kind::Local && decision.camera == "cam 1" &&
                  (leaf == "region" ? decision.route == P::Route::DesktopRegion
                                    : decision.route == P::Route::DesktopFrame),
              "GET " + leaf + " decodes the camera id");
        expect_deny("GET " + leaf + " unknown camera", make_request("GET", path.arg("cam9")), snapshot,
                    "unknown_camera", 404);
        P::Request ws = ws_request(path.arg("cam0"), access);
        expect_deny("WS on GET " + leaf + " is unsupported", ws, snapshot, "unsupported_operation", 404);
    }
    expect("POST focus with a JSON body",
           P::decide(make_request("POST", "/desktop/v1/focus", "", "application/json", 20), snapshot),
           P::Kind::Local);
    expect_deny("POST focus wrong content type",
                make_request("POST", "/desktop/v1/focus", "", "text/plain", 20), snapshot, "invalid_request", 400);
    expect_deny("POST focus oversized body",
                make_request("POST", "/desktop/v1/focus", "", "application/json", P::json_limit + 1), snapshot,
                "payload_too_large", 413);
}

// ---------------------------------------------------------------------------------------------
// validate_region (camera-region.ts regionGeometry)

void expect_region(const QString &name, const char *geometry, const QString &message)
{
    const QString got = validate_region(nlohmann::json::parse(geometry));
    const bool good = message.isEmpty() ? got.isEmpty() : got.contains(message);
    check(good, name + (good ? QString() : QStringLiteral(" [got \"") + got + "\"]"));
}

std::string ring(int count)
{
    // Convex polygon with `count` vertices around the image centre.
    nlohmann::json points = nlohmann::json::array();
    for (int i = 0; i < count; ++i) {
        const double angle = 2.0 * 3.14159265358979323846 * i / count;
        points.push_back({0.5 + 0.4 * std::cos(angle), 0.5 + 0.4 * std::sin(angle)});
    }
    nlohmann::json polygon = {{"kind", "polygon"}, {"source", {1920, 1080}}, {"points", points}};
    return polygon.dump();
}

void region_validation()
{
    std::printf("-- region validation\n");
    const QString circle_format = QStringLiteral("Draw a circle in the current source format.");
    const QString inside = QStringLiteral("Keep the entire circle inside the image.");
    const QString distinct = QStringLiteral("Choose distinct vertices enclosing an area.");
    const QString crossing = QStringLiteral("Trace the polygon in order without crossing its edges.");

    // Circle.
    {
        nlohmann::json circle = {{"kind", "circle"}, {"source", {1920, 1080}}, {"center", {0.5, 0.5}},
                                 {"radiusX", 0.1}, {"radiusY", 192.0 / 1080.0}};
        check(validate_region(circle).isEmpty(), "circle in 16:9 source pixels accepted");
    }
    expect_region("square-source circle accepted",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.5],"radiusX":0.2,"radiusY":0.2})", "");
    expect_region("circle touching the edges accepted",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.5],"radiusX":0.5,"radiusY":0.5})", "");
    expect_region("ellipse in source pixels refused",
                  R"({"kind":"circle","source":[1920,1080],"center":[0.5,0.5],"radiusX":0.1,"radiusY":0.1})",
                  circle_format);
    expect_region("circle outside the image refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.1,0.5],"radiusX":0.2,"radiusY":0.2})", inside);
    expect_region("circle over the bottom edge refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.9],"radiusX":0.2,"radiusY":0.2})", inside);
    expect_region("circle zero radius refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.5],"radiusX":0,"radiusY":0})", "radiusX");
    expect_region("circle center outside 0..1 refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[1.5,0.5],"radiusX":0.1,"radiusY":0.1})",
                  "center");
    expect_region("circle missing radiusY refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.5],"radiusX":0.1})", "Missing");
    expect_region("circle unknown key refused",
                  R"({"kind":"circle","source":[1000,1000],"center":[0.5,0.5],"radiusX":0.1,"radiusY":0.1,"label":"a"})",
                  "Unknown field");

    // Source.
    expect_region("fractional source refused",
                  R"({"kind":"circle","source":[1920.5,1080],"center":[0.5,0.5],"radiusX":0.1,"radiusY":0.1})",
                  "source");
    expect_region("zero source refused",
                  R"({"kind":"polygon","source":[0,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "source");
    expect_region("source over 65535 refused",
                  R"({"kind":"polygon","source":[65536,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "source");
    expect_region("source with three values refused",
                  R"({"kind":"polygon","source":[1920,1080,3],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "source");
    expect_region("integral float source accepted",
                  R"({"kind":"polygon","source":[1920.0,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "");

    // Polygon.
    expect_region("triangle accepted",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "");
    expect_region("square accepted",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0,0],[1,0],[1,1],[0,1]]})", "");
    expect_region("concave polygon accepted",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.4],[0.9,0.9],[0.1,0.9]]})",
                  "");
    expect_region("64 points accepted", ring(64).c_str(), "");
    expect_region("65 points refused", ring(65).c_str(), "3 to 64");
    expect_region("2 points refused", R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1]]})",
                  "3 to 64");
    expect_region("duplicate points refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9],[0.1,0.1]]})",
                  distinct);
    expect_region("zero area refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.5,0.5],[0.9,0.9]]})", distinct);
    expect_region("self-crossing polygon refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.9],[0.9,0.1],[0.2,0.8]]})",
                  crossing);
    expect_region("polygon touching itself refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.5],[0.9,0.9],[0.1,0.9],[0.5,0.5]]})",
                  distinct);
    expect_region("point outside 0..1 refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[1.2,0.1],[0.5,0.9]]})", "point");
    expect_region("negative coordinate refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[-0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "point");
    expect_region("point with three values refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1,0],[0.9,0.1],[0.5,0.9]]})", "point");
    expect_region("string coordinate refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[["0.1",0.1],[0.9,0.1],[0.5,0.9]]})", "point");
    expect_region("unknown kind refused",
                  R"({"kind":"rectangle","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})", "kind");
    expect_region("missing kind refused", R"({"source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]]})",
                  "kind");
    expect_region("polygon unknown key refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]],"label":"a"})",
                  "Unknown field");
    expect_region("polygon with circle fields refused",
                  R"({"kind":"polygon","source":[1920,1080],"points":[[0.1,0.1],[0.9,0.1],[0.5,0.9]],"radiusX":0.1})",
                  "Unknown field");
    expect_region("not an object refused", "[]", "object");
}

// ---------------------------------------------------------------------------------------------
// DesktopStore

QVariantMap circle_region()
{
    return {{"kind", "circle"},
            {"source", QVariantList{1000, 1000}},
            {"center", QVariantList{0.5, 0.5}},
            {"radiusX", 0.2},
            {"radiusY", 0.2}};
}

void store_test()
{
    std::printf("-- desktop store\n");
    QTemporaryDir dir;
    const QString path = dir.filePath(QStringLiteral("sub/framelab-store.json"));
    QString first_id;
    {
        DesktopStore store(path);
        check(store.region("cam0").isEmpty() && store.templates().isEmpty(), "a new store is empty");
        QStringList changed;
        QObject::connect(&store, &DesktopStore::region_changed, [&](const QString &camera) { changed.append(camera); });
        int template_changes = 0;
        QObject::connect(&store, &DesktopStore::templates_changed, [&] { ++template_changes; });

        check(store.set_region("cam0", circle_region()).isEmpty(), "set_region accepts a valid circle");
        check(changed == QStringList{"cam0"}, "region_changed is emitted once for the camera");
        check(QFile::exists(path), "the store file is written on change (directory created)");
        QVariantMap outside = circle_region();
        outside.insert("center", QVariantList{0.1, 0.5});
        check(store.set_region("cam0", outside) == "Keep the entire circle inside the image.",
              "set_region returns the validation message");
        check(store.region("cam0").value("center").toList().value(0).toDouble() == 0.5 && changed.size() == 1,
              "an invalid region changes nothing");
        QVariantMap triangle = {{"kind", "polygon"},
                                {"source", QVariantList{1920, 1080}},
                                {"points", QVariantList{QVariantList{0.1, 0.1}, QVariantList{0.9, 0.1},
                                                        QVariantList{0.5, 0.9}}}};
        check(store.set_region("cam 1", triangle).isEmpty(), "set_region accepts a polygon on another camera");
        check(!store.set_region("", triangle).isEmpty(), "set_region refuses an empty camera");

        first_id = store.save_template(QStringLiteral("  Count cells  "), QStringLiteral("Count the cells."));
        check(!first_id.isEmpty() && store.templates().size() == 1 &&
                  store.templates().value(0).toMap().value("name").toString() == "Count cells" &&
                  store.templates().value(0).toMap().value("text").toString() == "Count the cells." &&
                  store.templates().value(0).toMap().value("id").toString() == first_id,
              "save_template stores {id, name, text} with a trimmed name");
        check(template_changes == 1, "templates_changed on save");
        check(store.save_template(QStringLiteral("count CELLS"), QStringLiteral("x")).isEmpty(),
              "duplicate name ignoring case refused");
        check(store.save_template(QStringLiteral("   "), QStringLiteral("x")).isEmpty(), "blank name refused");
        check(store.save_template(QString(61, QLatin1Char('n')), QStringLiteral("x")).isEmpty(),
              "61-character name refused");
        check(store.save_template(QStringLiteral("Long text"), QString(16001, QLatin1Char('t'))).isEmpty(),
              "16001-character text refused");
        const QString second = store.save_template(QString(60, QLatin1Char('n')), QString(16000, QLatin1Char('t')));
        check(!second.isEmpty(), "60-character name and 16000-character text accepted");
        check(store.templates().size() == 2 && template_changes == 2, "refused saves change nothing");

        check(store.rename_template(first_id, QStringLiteral("Measure area")), "rename_template");
        check(store.rename_template(first_id, QStringLiteral("MEASURE AREA")), "rename to a case variant of itself");
        check(!store.rename_template(second, QStringLiteral("measure area")), "rename to another template's name refused");
        check(!store.rename_template(second, QString()), "rename to an empty name refused");
        check(!store.rename_template(QStringLiteral("missing"), QStringLiteral("x")), "rename unknown id refused");
        check(store.update_template(first_id, QStringLiteral("Measure the area.")), "update_template");
        check(!store.update_template(first_id, QString(16001, QLatin1Char('t'))), "update over 16000 characters refused");
        check(!store.update_template(QStringLiteral("missing"), QStringLiteral("x")), "update unknown id refused");
        check(store.delete_template(second) && !store.delete_template(second), "delete_template once");
        check(store.templates().size() == 1, "one template left");

        for (int i = store.templates().size(); i < DesktopStore::max_templates; ++i)
            store.save_template(QStringLiteral("Template %1").arg(i), QStringLiteral("t"));
        check(store.templates().size() == DesktopStore::max_templates, "100 templates can be saved");
        check(store.save_template(QStringLiteral("One more"), QStringLiteral("t")).isEmpty(),
              "the 101st template is refused");
        for (int i = 1; i < DesktopStore::max_templates; ++i)
            store.delete_template(store.templates().value(1).toMap().value("id").toString());
    }
    {
        DesktopStore store(path);
        const QVariantMap region = store.region("cam0");
        check(region.value("kind").toString() == "circle" && region.value("radiusX").toDouble() == 0.2 &&
                  region.value("source").toList().value(0).toInt() == 1000,
              "region survives a reload");
        check(store.region("cam 1").value("points").toList().size() == 3, "second camera's region survives a reload");
        const QVariantList templates = store.templates();
        check(templates.size() == 1 && templates.value(0).toMap().value("id").toString() == first_id &&
                  templates.value(0).toMap().value("name").toString() == "MEASURE AREA" &&
                  templates.value(0).toMap().value("text").toString() == "Measure the area.",
              "templates survive a reload");
        QStringList changed;
        QObject::connect(&store, &DesktopStore::region_changed, [&](const QString &camera) { changed.append(camera); });
        store.clear_region("cam0");
        store.clear_region("cam0");
        check(changed == QStringList{"cam0"}, "clear_region emits once, and only when there was a region");
    }
    {
        DesktopStore store(path);
        check(store.region("cam0").isEmpty() && !store.region("cam 1").isEmpty(), "a cleared region stays cleared");
    }
    for (const QByteArray &content :
         {QByteArray("not json"), QByteArray("[]"),
          QByteArray(R"({"regions":{"cam0":{"kind":"circle","source":[1000,1000],"center":[0.1,0.5],"radiusX":0.2,"radiusY":0.2}}})"),
          QByteArray(R"({"templates":[{"id":"a","name":"x","text":"t"},{"id":"b","name":"X","text":"t"}]})")}) {
        QFile::remove(path + ".bad");
        {
            QFile file(path);
            file.open(QIODevice::WriteOnly | QIODevice::Truncate);
            file.write(content);
        }
        DesktopStore store(path);
        QFile bad(path + ".bad");
        check(store.region("cam0").isEmpty() && store.templates().isEmpty() && !QFile::exists(path) &&
                  bad.open(QIODevice::ReadOnly) && bad.readAll() == content,
              "an invalid store file is moved to .bad and the store starts empty: " + QString::fromUtf8(content.left(24)));
    }
}

// ---------------------------------------------------------------------------------------------
// Area editor output (AppSettings.area_geometry in thorvision/ui/AppSettings.qml)

// Same arithmetic as the QML: whole source pixels divided by the source size, all doubles (QML
// numbers reach set_region as doubles).
QVariantMap editor_box(double w, double h, double left, double top, double bw, double bh)
{
    const double l = left / w;
    const double r = (left + bw) / w;
    const double t = top / h;
    const double b = (top + bh) / h;
    return {{"kind", "polygon"},
            {"source", QVariantList{w, h}},
            {"points", QVariantList{QVariantList{l, t}, QVariantList{r, t}, QVariantList{r, b}, QVariantList{l, b}}}};
}

QVariantMap editor_circle(double w, double h, double cx, double cy, double r)
{
    return {{"kind", "circle"},
            {"source", QVariantList{w, h}},
            {"center", QVariantList{cx / w, cy / h}},
            {"radiusX", r / w},
            {"radiusY", r / h}};
}

void editor_geometry_test()
{
    std::printf("-- area editor geometry\n");
    QTemporaryDir dir;
    DesktopStore store(dir.filePath(QStringLiteral("store.json")));
    const auto accepted = [&](const QString &name, const QVariantMap &geometry) {
        const QString problem = store.set_region(QStringLiteral("cam0"), geometry);
        check(problem.isEmpty(), name + (problem.isEmpty() ? QString() : QStringLiteral(" [") + problem + "]"));
    };
    accepted("editor rectangle accepted", editor_box(1920, 1080, 192, 108, 960, 540));
    accepted("editor square accepted", editor_box(1920, 1080, 690, 270, 540, 540));
    accepted("editor square in the bottom-right corner accepted", editor_box(1920, 1080, 1380, 540, 540, 540));
    accepted("editor one-pixel rectangle accepted", editor_box(1920, 1080, 0, 0, 1, 1));
    accepted("editor whole-picture rectangle accepted", editor_box(1920, 1080, 0, 0, 1920, 1080));
    accepted("editor circle accepted", editor_circle(1920, 1080, 960, 540, 270));
    accepted("editor circle touching the left edge accepted", editor_circle(1920, 1080, 270, 540, 270));
    accepted("editor circle touching top and bottom accepted", editor_circle(1920, 1080, 960, 540, 540));
    accepted("editor circle in an odd source accepted", editor_circle(1281, 721, 640, 360, 360));
    accepted("editor circle touching the right edge in an odd source accepted", editor_circle(1281, 721, 1001, 360, 280));
    check(store.region(QStringLiteral("cam0")).value("kind").toString() == "circle", "the last editor area is stored");
}

// ---------------------------------------------------------------------------------------------
// Proposals

void proposals_test()
{
    std::printf("-- proposals\n");
    Proposals proposals(nullptr, 300, 400);
    QStringList executed;
    QObject::connect(&proposals, &Proposals::execute, [&](const QString &id) { executed.append(id); });
    Proposals::Request request;
    request.method = QStringLiteral("PUT");
    request.path = QStringLiteral("/framelab/v1/cameras/cam0/extension");

    const QString first = proposals.create("cam0", "run", digest, 3, request);
    check(first.size() == 32 && proposals.status(first) == "pending", "create returns a 16-byte hex id, pending");
    check(proposals.create("cam0", "stop", QString(), 3, request).isEmpty(), "second proposal on the same camera is busy");
    const QString other = proposals.create("cam1", "stop", QString(), 1, request);
    check(!other.isEmpty(), "another camera can have its own proposal");
    check(proposals.pending().size() == 2, "pending lists both open proposals");
    check(proposals.open_cameras().contains("cam0") && proposals.open_cameras().contains("cam1"),
          "open cameras are reported");

    check(proposals.confirm(first) && executed == QStringList{first}, "confirm emits execute");
    check(proposals.status(first) == "confirmed", "confirmed while the device call runs");
    check(!proposals.confirm(first) && executed.size() == 1, "a proposal is confirmed only once");
    check(proposals.create("cam0", "run", digest, 3, request).isEmpty(), "a confirmed proposal still holds its camera");
    proposals.finish(first, "done");
    check(proposals.status(first) == "done", "finish records the result");
    check(!proposals.decline(first), "a finished proposal cannot be declined");

    check(proposals.decline(other) && proposals.status(other) == "declined", "decline");
    check(!proposals.confirm(other) && executed.size() == 1, "a declined proposal cannot be confirmed");

    const QString expiring = proposals.create("cam2", "run", digest, 1, request);
    check(wait_for([&] { return proposals.status(expiring) == "expired"; }, 2000), "pending proposal expires");
    check(!proposals.confirm(expiring) && executed.size() == 1, "an expired proposal cannot be confirmed");
    check(!proposals.create("cam2", "run", digest, 1, request).isEmpty(), "an expired proposal frees the camera");
    check(wait_for([&] { return !proposals.contains(expiring); }, 2000), "finished proposals are dropped after retention");

    const QString cleanup = proposals.create(QString(), "cleanup", QString(), -1, request);
    check(!cleanup.isEmpty() && proposals.create(QString(), "cleanup", QString(), -1, request).isEmpty(),
          "one device-wide cleanup proposal at a time");
    proposals.invalidate_all("device disconnected");
    check(proposals.status(cleanup) == "stale" && proposals.pending().isEmpty(), "invalidate_all ends open proposals stale");
}

// ---------------------------------------------------------------------------------------------
// AgentActivity

void activity_test()
{
    std::printf("-- agent activity\n");
    AgentActivity activity;
    int count_changes = 0;
    QObject::connect(&activity, &AgentActivity::count_changed, [&] { ++count_changes; });
    check(!activity.last_time().isValid(), "last_time is invalid before the first call");
    const QDateTime before = QDateTime::currentDateTime();
    activity.record("GET", QStringLiteral("/first"), "ok");
    check(activity.last_time().isValid() && activity.last_time() >= before &&
              activity.last_time() == activity.data(activity.index(0), AgentActivity::TimeRole).toDateTime(),
          "last_time is the newest row's time");
    check(count_changes == 1, "count_changed (last_time's notify) on record");
    for (int i = 0; i < AgentActivity::capacity + 5; ++i)
        activity.record("GET", QStringLiteral("/cameras/%1?x=1").arg(i), "ok");
    check(activity.rowCount() == AgentActivity::capacity, "activity is capped at 200 rows");
    const QModelIndex newest = activity.index(0);
    check(activity.data(newest, AgentActivity::PathRole).toString() ==
              QStringLiteral("/cameras/%1").arg(AgentActivity::capacity + 4),
          "newest first, query stripped");
    check(activity.roleNames().value(AgentActivity::OutcomeRole) == "outcome", "outcome role is named for QML");
    check(count_changes == AgentActivity::capacity + 6 &&
              activity.last_time() == activity.data(newest, AgentActivity::TimeRole).toDateTime(),
          "count_changed on every record, also at capacity, and last_time follows the newest row");
}

// ---------------------------------------------------------------------------------------------
// Server against a fake device

class FakeGatewayDevice : public GatewayDevice
{
public:
    QString url;
    QStringList cameras;
    bool is_connected = true;
    bool is_busy = false;
    QString base_url() const override { return is_connected ? url : QString(); }
    QStringList camera_ids() const override { return cameras; }
    bool connected() const override { return is_connected; }
    bool busy() const override { return is_busy; }
};

struct DeviceRequest {
    QByteArray method;
    QByteArray target;
    QByteArray body;
    QByteArray idempotency_key;
};

struct Reply {
    int status = 0;
    QByteArray body;
    QJsonObject json;
    bool transport_error = false;
    QByteArray content_type;
};

Reply call(QNetworkAccessManager &client, const QString &method, const QString &url, const QByteArray &body = {},
           const QList<QPair<QByteArray, QByteArray>> &headers = {})
{
    QNetworkRequest request{QUrl(url)};
    for (const auto &header : headers) request.setRawHeader(header.first, header.second);
    QNetworkReply *reply = client.sendCustomRequest(request, method.toLatin1(), body);
    wait_for([reply] { return reply->isFinished(); }, 10000);
    Reply result;
    const QVariant status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute);
    result.transport_error = !status.isValid();
    result.status = status.toInt();
    result.body = reply->readAll();
    result.json = QJsonDocument::fromJson(result.body).object();
    result.content_type = reply->rawHeader("Content-Type");
    reply->deleteLater();
    return result;
}

int count_method(const QList<DeviceRequest> &requests, const QByteArray &method)
{
    int count = 0;
    for (const auto &request : requests)
        if (request.method == method) ++count;
    return count;
}

void server_test()
{
    std::printf("-- server with a fake device\n");
    QTcpServer fake;
    check(fake.listen(QHostAddress::LocalHost, 0), "fake device listens");
    if (!fake.isListening()) return;
    QList<DeviceRequest> requests;
    int revision = 3;
    const QByteArray cameras_body = R"([{"id":1,"stable_id":"cam0"}])";

    QObject::connect(&fake, &QTcpServer::newConnection, [&] {
        while (fake.hasPendingConnections()) {
            QTcpSocket *socket = fake.nextPendingConnection();
            QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
            QObject::connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
                const QByteArray pending = socket->peek(socket->bytesAvailable());
                const qsizetype end = pending.indexOf("\r\n\r\n");
                if (end < 0) return;
                const QByteArray head = pending.left(end);
                qint64 length = 0;
                QByteArray key;
                for (const QByteArray &line : head.split('\n')) {
                    const QByteArray lower = line.trimmed().toLower();
                    if (lower.startsWith("content-length:")) length = lower.mid(15).trimmed().toLongLong();
                    if (lower.startsWith("idempotency-key:")) key = line.trimmed().mid(16).trimmed();
                }
                if (pending.size() < end + 4 + length) return;
                socket->read(end + 4 + length);
                const QList<QByteArray> first = head.left(head.indexOf("\r\n")).split(' ');
                DeviceRequest request;
                request.method = first.value(0);
                request.target = first.value(1);
                request.body = pending.mid(end + 4, length);
                request.idempotency_key = key;
                requests.append(request);

                int status = 404;
                QByteArray body = R"({"error":"not found"})";
                QByteArray type = "application/json";
                const QByteArray path = request.target;
                if (request.method == "GET" && path == "/cameras") {
                    status = 200;
                    body = cameras_body;
                    type = "application/vnd.test+json";
                } else if (request.method == "GET" && path == "/framelab/v1/state") {
                    status = 200;
                    body = R"({"cameras":{"cam0":{"revision":)" + QByteArray::number(revision) + "}}}";
                } else if (request.method == "POST" && path == "/framelab/v1/cleanup/plan") {
                    status = 409;
                    body = R"({"error":"cleanup preview is out of date"})";
                } else if (request.method == "PUT" && path == "/framelab/v1/cameras/cam0/extension") {
                    status = 200;
                    body = R"({"applied":true})";
                }
                socket->write("HTTP/1.1 " + QByteArray::number(status) + " X\r\nContent-Type: " + type +
                              "\r\nConnection: close\r\nContent-Length: " + QByteArray::number(body.size()) +
                              "\r\n\r\n" + body);
                socket->disconnectFromHost();
            });
        }
    });

    QTemporaryDir dir;
    FakeGatewayDevice device;
    device.url = QStringLiteral("http://127.0.0.1:%1/framelab").arg(fake.serverPort());
    device.cameras = {QStringLiteral("cam0")};
    Proposals proposals;
    AgentActivity activity;
    GatewayServer gateway(device, proposals, activity, QStringLiteral("9.9.9-test"), dir.path());
    QNetworkAccessManager client;

    check(!QFile::exists(gateway.discovery_path()), "no discovery file before start");
    check(gateway.start() && gateway.running() && gateway.port() > 0, "gateway starts on a free loopback port");
    check(gateway.token().size() == 64, "token is 32 random bytes in hex");
    {
        QFile file(gateway.discovery_path());
        check(file.open(QIODevice::ReadOnly), "discovery file exists while running");
        const QJsonObject discovery = QJsonDocument::fromJson(file.readAll()).object();
        check(discovery.value("url").toString() == gateway.url() &&
                  discovery.value("token").toString() == gateway.token() &&
                  discovery.value("pid").toInteger() == QCoreApplication::applicationPid() &&
                  discovery.value("started").toString().endsWith('Z'),
              "discovery file has url, token, pid and UTC start time");
    }

    const QString base = gateway.url();
    const QByteArray bearer = "Bearer " + gateway.token().toLatin1();
    const QList<QPair<QByteArray, QByteArray>> auth = {{"Authorization", bearer}};
    const QList<QPair<QByteArray, QByteArray>> json = {{"Authorization", bearer}, {"Content-Type", "application/json"}};

    // Refusals reach nobody.
    Reply reply = call(client, "GET", base + "/cameras", {}, {{"Authorization", "Bearer wrong"}});
    check(reply.status == 401 && reply.json.value("error").toString() == "unauthorized" &&
              !reply.json.value("detail").toString().isEmpty(),
          "wrong token is refused with unauthorized 401");
    reply = call(client, "GET", base + "/cameras", {}, {{"Authorization", bearer}, {"Origin", "http://example.test"}});
    check(reply.status == 401, "a request with Origin is refused");
    reply = call(client, "POST", base + "/jpeg", {}, auth);
    check(reply.status == 404 && reply.json.value("error").toString() == "unsupported_operation",
          "camera stream routes are refused");
    reply = call(client, "PUT", base + "/digital-io/outputs",
                 R"({"request_id":"r","publisher_instance":"p","expected_revision":"1","mask":1,"values":1,"extra":1})",
                 json);
    check(reply.status == 400 && reply.json.value("error").toString() == "invalid_request",
          "an invalid JSON body is refused with invalid_request 400");
    settle(200);
    check(requests.isEmpty(), "denied and invalid requests cause zero device requests");

    // Allowed GET is forwarded and returned unchanged.
    reply = call(client, "GET", base + "/cameras", {}, auth);
    check(reply.status == 200 && reply.body == cameras_body, "allowed GET returns the device body unchanged");
    check(requests.size() == 1 && requests.value(0).target == "/cameras", "allowed GET reaches the device once");

    // Device refusal.
    reply = call(client, "POST", base + "/framelab/v1/cleanup/plan", R"({"packages":[],"include_unused_cache":true})",
                 json);
    check(reply.status == 409 && reply.json.value("error").toString() == "device_error" &&
              reply.json.value("detail").toString() == "cleanup preview is out of date",
          "device 409 becomes device_error 409 with the device's message");

    // Local routes.
    reply = call(client, "GET", base + "/desktop/v1/status", {}, auth);
    check(reply.status == 200 && reply.json.value("desktop").toString() == "9.9.9-test" &&
              reply.json.value("device").toString() == "127.0.0.1" && reply.json.value("connected").toBool(),
          "status answers locally");
    reply = call(client, "GET", base + "/desktop/v1/proposals/" + proposal_id, {}, auth);
    check(reply.status == 404 && reply.json.value("error").toString() == "unsupported_operation",
          "unknown proposal id is unsupported_operation");

    // Human route: nothing reaches the device until Desktop confirms.
    const QByteArray put_body = R"({"digest":")" + digest.toLatin1() + R"(","config":{},"revision":3})";
    const auto put_headers = QList<QPair<QByteArray, QByteArray>>{
        {"Authorization", bearer}, {"Content-Type", "application/json"}, {"Idempotency-Key", "agent-key-1"}};
    qsizetype before = requests.size();
    reply = call(client, "PUT", base + "/framelab/v1/cameras/cam0/extension", put_body, put_headers);
    const QString confirmed_id = reply.json.value("proposal").toString();
    check(reply.status == 202 && reply.json.value("status").toString() == "pending" && confirmed_id.size() == 32,
          "PUT extension answers 202 with a pending proposal");
    reply = call(client, "PUT", base + "/framelab/v1/cameras/cam0/extension", put_body, put_headers);
    check(reply.status == 409 && reply.json.value("error").toString() == "busy",
          "a second change on the same camera is busy");
    settle(300);
    check(requests.size() == before, "the device sees nothing before confirmation");
    check(proposals.confirm(confirmed_id), "Desktop confirms the proposal");
    check(wait_for([&] { return proposals.status(confirmed_id) == "done"; }, 5000), "confirmed proposal ends done");
    const QList<DeviceRequest> after_confirm = requests.mid(before);
    check(after_confirm.size() == 2 && after_confirm.value(0).target == "/framelab/v1/state" &&
              count_method(after_confirm, "PUT") == 1,
          "confirm re-reads state, then sends exactly one PUT");
    check(after_confirm.value(1).idempotency_key == "agent-key-1" && after_confirm.value(1).body == put_body,
          "the PUT carries the agent's body and Idempotency-Key");
    reply = call(client, "GET", base + "/desktop/v1/proposals/" + confirmed_id, {}, auth);
    check(reply.status == 200 && reply.json.value("status").toString() == "done", "proposal status is pollable");

    // Changed revision: stale, nothing sent.
    revision = 4;
    before = requests.size();
    reply = call(client, "PUT", base + "/framelab/v1/cameras/cam0/extension", put_body, json);
    const QString stale_id = reply.json.value("proposal").toString();
    check(reply.status == 202, "second proposal accepted after the first finished");
    proposals.confirm(stale_id);
    check(wait_for([&] { return proposals.status(stale_id) == "stale"; }, 5000), "changed revision ends stale");
    settle(200);
    check(count_method(requests.mid(before), "PUT") == 0, "a stale proposal sends no PUT");

    // Decline: nothing sent.
    before = requests.size();
    reply = call(client, "DELETE", base + "/framelab/v1/cameras/cam0/extension?revision=4", {}, auth);
    const QString declined_id = reply.json.value("proposal").toString();
    check(reply.status == 202, "DELETE extension becomes a proposal");
    check(proposals.decline(declined_id), "Desktop declines the proposal");
    settle(300);
    check(requests.size() == before, "a declined proposal sends nothing");
    reply = call(client, "GET", base + "/desktop/v1/proposals/" + declined_id, {}, auth);
    check(reply.json.value("status").toString() == "declined", "declined status is pollable");

    check(activity.rowCount() > 0 &&
              activity.data(activity.index(0), AgentActivity::PathRole).toString().startsWith("/desktop/v1/proposals/"),
          "every request is recorded, newest first");

    // Device gone: no answer, write outcome uncertain.
    {
        QTcpServer closed;
        closed.listen(QHostAddress::LocalHost, 0);
        const quint16 port = closed.serverPort();
        closed.close();
        device.url = QStringLiteral("http://127.0.0.1:%1/framelab").arg(port);
        reply = call(client, "GET", base + "/version", {}, auth);
        check(reply.status == 504 && reply.json.value("error").toString() == "device_unreachable",
              "no device answer becomes device_unreachable 504");
        reply = call(client, "PUT", base + "/digital-io/outputs",
                     R"({"request_id":"r","publisher_instance":"p","expected_revision":"1","mask":1,"values":1})", json);
        check(reply.status == 504 && reply.json.value("detail").toString().contains("uncertain"),
              "an unanswered write says the outcome is uncertain");
    }

    gateway.stop();
    check(!gateway.running() && !QFile::exists(gateway.discovery_path()), "stop removes the discovery file");
}

// ---------------------------------------------------------------------------------------------
// Desktop routes: region, frame, focus

class FakeFrameSource : public FrameSource
{
public:
    QByteArray bytes;
    bool answer = true;
    int calls = 0;
    QString camera;
    void grab(const QString &requested, std::function<void(QByteArray jpeg)> done) override
    {
        ++calls;
        camera = requested;
        if (answer) done(bytes);
    }
};

void desktop_routes_test()
{
    std::printf("-- desktop routes\n");
    QTemporaryDir dir;
    DesktopStore store(dir.filePath(QStringLiteral("framelab-store.json")));
    FakeGatewayDevice device;
    device.url = QStringLiteral("http://127.0.0.1:9/framelab");  // local routes never reach the device
    device.cameras = {QStringLiteral("cam0"), QStringLiteral("cam 1")};
    Proposals proposals;
    AgentActivity activity;
    GatewayServer gateway(device, proposals, activity, QStringLiteral("9.9.9-test"), dir.path());
    gateway.set_store(&store);
    QStringList focused;
    QObject::connect(&gateway, &GatewayServer::focus_requested, [&](const QString &camera) { focused.append(camera); });
    QNetworkAccessManager client;
    check(gateway.start(), "gateway starts for the desktop routes");
    const QString base = gateway.url();
    const QByteArray bearer = "Bearer " + gateway.token().toLatin1();
    const QList<QPair<QByteArray, QByteArray>> auth = {{"Authorization", bearer}};
    const QList<QPair<QByteArray, QByteArray>> json = {{"Authorization", bearer}, {"Content-Type", "application/json"}};

    // Region.
    Reply reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/region", {}, auth);
    check(reply.status == 200 && reply.json.value("camera").toString() == "cam0" && reply.json.contains("region") &&
              reply.json.value("region").isNull(),
          "region route answers null when the store holds none");
    check(store.set_region("cam0", circle_region()).isEmpty(), "store holds a region for cam0");
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/region", {}, auth);
    check(reply.status == 200 && reply.json.value("region").toObject() == store.region_json("cam0") &&
              reply.json.value("region").toObject().value("kind").toString() == "circle",
          "region route returns what the store holds");
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam%201/region", {}, auth);
    check(reply.status == 200 && reply.json.value("camera").toString() == "cam 1" && reply.json.value("region").isNull(),
          "region route for another camera");
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam9/region", {}, auth);
    check(reply.status == 404 && reply.json.value("error").toString() == "unknown_camera",
          "region route for an unknown camera is unknown_camera");
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/region", {}, {{"Authorization", "Bearer wrong"}});
    check(reply.status == 401, "region route needs the token");

    // Frame.
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/frame", {}, auth);
    check(reply.status == 503 && reply.json.value("error").toString() == "frame_unavailable" &&
              !reply.json.value("detail").toString().isEmpty(),
          "frame route without a source is frame_unavailable 503");
    FakeFrameSource frames;
    frames.bytes = QByteArray::fromHex("ffd8ffe000104a46494600010100ffd9");
    gateway.set_frame_source(&frames);
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam%201/frame", {}, auth);
    check(reply.status == 200 && reply.body == frames.bytes && reply.content_type == "image/jpeg",
          "frame route returns the source's bytes as image/jpeg");
    check(frames.calls == 1 && frames.camera == "cam 1", "frame source is asked once for the decoded camera");
    frames.bytes.clear();
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/frame", {}, auth);
    check(reply.status == 503 && reply.json.value("error").toString() == "frame_unavailable",
          "empty frame bytes are frame_unavailable");
    frames.answer = false;
    QElapsedTimer timer;
    timer.start();
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam0/frame", {}, auth);
    check(reply.status == 503 && reply.json.value("error").toString() == "frame_unavailable" &&
              timer.elapsed() >= GatewayServer::frame_timeout_ms - 200 && timer.elapsed() < 8000,
          "a frame source that never answers times out after 3 s with frame_unavailable");
    const int before_unknown = frames.calls;
    reply = call(client, "GET", base + "/desktop/v1/cameras/cam9/frame", {}, auth);
    check(reply.status == 404 && reply.json.value("error").toString() == "unknown_camera" &&
              frames.calls == before_unknown,
          "frame route for an unknown camera does not ask the source");

    // Focus.
    reply = call(client, "POST", base + "/desktop/v1/focus", {}, auth);
    check(reply.status == 200 && reply.json.value("ok").toBool(), "focus answers {\"ok\": true}");
    check(focused == QStringList{QString()}, "focus emits focus_requested once, without a camera");
    reply = call(client, "POST", base + "/desktop/v1/focus", R"({"camera":"cam 1"})", json);
    check(reply.status == 200 && focused == QStringList({QString(), QStringLiteral("cam 1")}),
          "focus with a camera emits focus_requested(camera) once");
    reply = call(client, "POST", base + "/desktop/v1/focus", R"({"camera":"cam9"})", json);
    check(reply.status == 404 && reply.json.value("error").toString() == "unknown_camera" && focused.size() == 2,
          "focus on an unknown camera is unknown_camera and emits nothing");
    reply = call(client, "POST", base + "/desktop/v1/focus", R"({"camera":"cam0","raise":true})", json);
    check(reply.status == 400 && reply.json.value("error").toString() == "invalid_request" && focused.size() == 2,
          "focus with an unknown key is invalid_request and emits nothing");
    reply = call(client, "POST", base + "/desktop/v1/focus?camera=cam0", {}, auth);
    check(reply.status == 400 && focused.size() == 2, "focus with a query is invalid_request");

    gateway.stop();
    gateway.set_frame_source(nullptr);
}

// ---------------------------------------------------------------------------------------------
// WebSocket relays against a fake device (HTTP and WebSocket on one port)

// Opens `url` and waits until the socket is connected or has failed. Returns true if connected.
bool try_open(QWebSocket &socket, const QString &url)
{
    bool failed = false;
    const auto a = QObject::connect(&socket, &QWebSocket::errorOccurred, [&] { failed = true; });
    const auto b = QObject::connect(&socket, &QWebSocket::disconnected, [&] { failed = true; });
    socket.open(QUrl(url));
    wait_for([&] { return failed || socket.state() == QAbstractSocket::ConnectedState; }, 5000);
    QObject::disconnect(a);
    QObject::disconnect(b);
    return !failed && socket.state() == QAbstractSocket::ConnectedState;
}

void relay_test()
{
    std::printf("-- websocket relays with a fake device\n");
    QTcpServer fake;
    check(fake.listen(QHostAddress::LocalHost, 0), "fake device listens");
    if (!fake.isListening()) return;
    QWebSocketServer device_ws(QStringLiteral("fake-device"), QWebSocketServer::NonSecureMode);
    QList<QWebSocket *> device_sockets;
    QStringList device_targets;      // path?query of every device WebSocket
    QList<QByteArray> device_received;  // "T:" text or "B:" binary messages from the gateway
    int http_requests = 0;

    QObject::connect(&device_ws, &QWebSocketServer::newConnection, [&] {
        while (device_ws.hasPendingConnections()) {
            QWebSocket *socket = device_ws.nextPendingConnection();
            const QUrl url = socket->requestUrl();
            device_targets.append(url.path(QUrl::FullyEncoded) +
                                  (url.hasQuery() ? QStringLiteral("?") + url.query(QUrl::FullyEncoded) : QString()));
            device_sockets.append(socket);
            QObject::connect(socket, &QWebSocket::textMessageReceived,
                             [&](const QString &message) { device_received.append("T:" + message.toUtf8()); });
            QObject::connect(socket, &QWebSocket::binaryMessageReceived,
                             [&](const QByteArray &message) { device_received.append("B:" + message); });
        }
    });
    QObject::connect(&fake, &QTcpServer::newConnection, [&] {
        while (fake.hasPendingConnections()) {
            QTcpSocket *socket = fake.nextPendingConnection();
            QObject::connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
                const QByteArray pending = socket->peek(socket->bytesAvailable());
                const qsizetype end = pending.indexOf("\r\n\r\n");
                if (end < 0) return;
                const QByteArray head = pending.left(end);
                if (head.toLower().contains("upgrade: websocket")) {
                    // Hand the untouched handshake to the WebSocket server.
                    QObject::disconnect(socket, &QTcpSocket::readyRead, nullptr, nullptr);
                    device_ws.handleConnection(socket);
                    QTimer::singleShot(0, socket, [socket] {
                        if (socket->bytesAvailable() > 0) emit socket->readyRead();
                    });
                    return;
                }
                qint64 length = 0;
                for (const QByteArray &line : head.split('\n')) {
                    const QByteArray lower = line.trimmed().toLower();
                    if (lower.startsWith("content-length:")) length = lower.mid(15).trimmed().toLongLong();
                }
                if (pending.size() < end + 4 + length) return;
                socket->read(end + 4 + length);
                ++http_requests;
                const QList<QByteArray> first = head.left(head.indexOf("\r\n")).split(' ');
                int status = 404;
                QByteArray body = R"({"error":"not found"})";
                if (first.value(0) == "POST" && first.value(1).endsWith("/prepare")) {
                    status = 200;
                    body = R"({"id":"job1","state":"running","proxy_token":"devtok_1"})";
                } else if (first.value(0) == "GET" && first.value(1) == "/framelab/v1/jobs/job1") {
                    status = 200;
                    body = R"({"id":"job1","state":"running"})";
                }
                QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
                socket->write("HTTP/1.1 " + QByteArray::number(status) +
                              " X\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
                              QByteArray::number(body.size()) + "\r\n\r\n" + body);
                socket->disconnectFromHost();
            });
        }
    });

    QTemporaryDir dir;
    FakeGatewayDevice device;
    device.url = QStringLiteral("http://127.0.0.1:%1/framelab").arg(fake.serverPort());
    device.cameras = {QStringLiteral("cam0"), QStringLiteral("cam 1")};
    Proposals proposals;
    AgentActivity activity;
    GatewayServer gateway(device, proposals, activity, QStringLiteral("9.9.9-test"), dir.path());
    QNetworkAccessManager client;
    check(gateway.start(), "gateway starts for the relays");
    const QString ws_base = gateway.ws_url();
    const QString access = QStringLiteral("access_token=") + gateway.token();
    const QString preview_url = ws_base + "/framelab/v1/cameras/cam0/preview?" + access;

    // Refused upgrades reach nobody.
    {
        QWebSocket refused;
        check(!try_open(refused, ws_base + "/framelab/v1/cameras/cam0/preview?access_token=wrong"),
              "WS preview with a wrong access_token is refused");
        QWebSocket unknown;
        check(!try_open(unknown, ws_base + "/framelab/v1/cameras/cam9/preview?" + access),
              "WS preview of an unknown camera is refused");
        QWebSocket not_started;
        check(!try_open(not_started, ws_base + "/framelab/v1/jobs/job1/proxy?" + access + "&token=devtok_1"),
              "WS job proxy before the job was started through the gateway is refused");
        QWebSocket on_http;
        check(!try_open(on_http, ws_base + "/cameras?" + access), "WS on an HTTP route is refused");
        settle(300);
        check(device_targets.isEmpty() && http_requests == 0, "refused upgrades cause zero device connections");
    }

    // Preview: device -> agent unchanged, agent -> device dropped, device close closes the agent.
    {
        const int rows = activity.rowCount();
        QWebSocket agent;
        QList<QByteArray> got;
        QObject::connect(&agent, &QWebSocket::binaryMessageReceived, [&](const QByteArray &m) { got.append("B:" + m); });
        QObject::connect(&agent, &QWebSocket::textMessageReceived,
                         [&](const QString &m) { got.append("T:" + m.toUtf8()); });
        check(try_open(agent, preview_url), "WS preview upgrade accepted");
        check(wait_for([&] { return device_sockets.size() == 1; }, 5000), "the gateway opens one device WebSocket");
        check(device_targets.value(0) == "/framelab/v1/cameras/cam0/preview",
              "device preview path has no gateway token [got " + device_targets.value(0) + "]");
        QWebSocket *device_side = device_sockets.value(0);
        QByteArray frame("TVP1");
        const QByteArray header = R"({"camera":"cam0","sequence":7})";
        const quint32 size = static_cast<quint32>(header.size());
        for (int i = 0; i < 4; ++i) frame.append(static_cast<char>((size >> (8 * i)) & 0xff));
        frame.append(header);
        frame.append(QByteArray::fromHex("ffd8ffe00010004a00ffd9"));
        if (device_side) {
            device_side->sendBinaryMessage(frame);
            device_side->sendTextMessage(QStringLiteral("{\"status\":\"stale\"}"));
        }
        check(wait_for([&] { return got.size() == 2; }, 5000) && got.value(0) == "B:" + frame &&
                  got.value(1) == "T:{\"status\":\"stale\"}",
              "device binary and text messages reach the agent unchanged");
        agent.sendTextMessage(QStringLiteral("{\"type\":\"ping\"}"));
        agent.sendBinaryMessage("agent bytes");
        settle(300);
        check(device_received.isEmpty(), "agent messages on the preview never reach the device");
        bool agent_closed = false;
        QObject::connect(&agent, &QWebSocket::disconnected, [&] { agent_closed = true; });
        if (device_side) device_side->close();
        check(wait_for([&] { return agent_closed; }, 5000), "closing the device side closes the agent side");
        check(activity.rowCount() == rows + 1 &&
                  activity.data(activity.index(0), AgentActivity::MethodRole).toString() == "WS" &&
                  activity.data(activity.index(0), AgentActivity::PathRole).toString() ==
                      "/framelab/v1/cameras/cam0/preview",
              "one activity row per upgrade, not per message");
    }

    // At most 4 previews at once; closing the agent side closes the device side.
    {
        settle(200);
        const qsizetype first = device_sockets.size();
        QList<QWebSocket *> agents;
        bool all_open = true;
        for (int i = 0; i < GatewayPolicy::max_preview_relays; ++i) {
            auto *agent = new QWebSocket();
            agents.append(agent);
            all_open = try_open(*agent, preview_url) && all_open;
        }
        check(all_open, "4 previews can be open at once");
        check(wait_for([&] { return device_sockets.size() == first + 4; }, 5000), "each preview has its device socket");
        QWebSocket fifth;
        check(!try_open(fifth, preview_url), "a fifth preview is busy");
        settle(200);
        check(device_sockets.size() == first + 4, "the refused fifth preview opens no device socket");
        int device_closed = 0;
        QObject guard;  // ends these connections with the block
        for (qsizetype i = first; i < device_sockets.size(); ++i)
            QObject::connect(device_sockets[i], &QWebSocket::disconnected, &guard, [&] { ++device_closed; });
        agents.value(0)->close();
        check(wait_for([&] { return device_closed > 0; }, 5000), "closing the agent side closes the device side");
        settle(200);
        check(device_closed == 1, "only that relay's device socket is closed");
        for (QWebSocket *agent : agents) {
            agent->close();
            agent->deleteLater();
        }
        settle(300);
        QWebSocket again;
        check(try_open(again, preview_url), "a preview can open again once others closed");
        again.close();
        settle(200);
    }

    // Job proxy.
    {
        const QByteArray bearer = "Bearer " + gateway.token().toLatin1();
        Reply reply = call(client, "POST", gateway.url() + "/framelab/v1/packages/" + digest + "/prepare", {},
                           {{"Authorization", bearer}});
        check(reply.status == 200 && reply.json.value("id").toString() == "job1", "a job is started through the gateway");
        const qsizetype first = device_sockets.size();
        const QString proxy_url = ws_base + "/framelab/v1/jobs/job1/proxy?" + access + "&token=devtok_1";
        QWebSocket agent;
        QList<QByteArray> got;
        QObject::connect(&agent, &QWebSocket::binaryMessageReceived, [&](const QByteArray &m) { got.append("B:" + m); });
        QObject::connect(&agent, &QWebSocket::textMessageReceived,
                         [&](const QString &m) { got.append("T:" + m.toUtf8()); });
        check(try_open(agent, proxy_url), "WS job proxy upgrade accepted");
        // Sent at once: may arrive before the device socket is open and must still be delivered.
        agent.sendTextMessage(QStringLiteral("{\"type\":\"opened\",\"id\":\"c1\"}"));
        agent.sendBinaryMessage(QByteArray("\x00\x01\x02", 3));
        check(wait_for([&] { return device_sockets.size() == first + 1; }, 5000), "the proxy opens one device socket");
        const QString target = device_targets.value(first);
        check(target == "/framelab/v1/jobs/job1/proxy?token=devtok_1",
              "the device sees token but not access_token [got " + target + "]");
        check(!target.contains("access_token") && !target.contains(gateway.token()),
              "the gateway token never reaches the device");
        check(wait_for([&] { return device_received.size() == 2; }, 5000) &&
                  device_received.value(0) == "T:{\"type\":\"opened\",\"id\":\"c1\"}" &&
                  device_received.value(1) == "B:" + QByteArray("\x00\x01\x02", 3),
              "agent text and binary messages reach the device unchanged, in order");
        QWebSocket *device_side = device_sockets.value(first);
        if (device_side) {
            device_side->sendTextMessage(QStringLiteral("{\"type\":\"connect\",\"id\":\"c2\"}"));
            device_side->sendBinaryMessage("device bytes");
        }
        check(wait_for([&] { return got.size() == 2; }, 5000) && got.value(0) == "T:{\"type\":\"connect\",\"id\":\"c2\"}" &&
                  got.value(1) == "B:device bytes",
              "device messages reach the agent unchanged");
        QWebSocket second;
        check(!try_open(second, proxy_url), "a second proxy for the same job is busy");
        QWebSocket other;
        check(!try_open(other, ws_base + "/framelab/v1/jobs/other/proxy?" + access + "&token=devtok_1"),
              "a proxy for a job not started through the gateway is refused");
        settle(200);
        check(device_sockets.size() == first + 1, "refused proxies open no device socket");

        bool agent_closed = false;
        bool device_closed = false;
        QObject guard;  // ends the device connection with the block
        QObject::connect(&agent, &QWebSocket::disconnected, [&] { agent_closed = true; });
        if (device_side)
            QObject::connect(device_side, &QWebSocket::disconnected, &guard, [&] { device_closed = true; });
        gateway.stop();
        check(wait_for([&] { return agent_closed && device_closed; }, 5000), "stop closes every relay, both sides");
    }
}

// ---------------------------------------------------------------------------------------------
// new_analysis and job_open for the Desktop panel

void new_analysis_test()
{
    std::printf("-- new analysis and job_open\n");
    QTcpServer fake;
    check(fake.listen(QHostAddress::LocalHost, 0), "fake device listens");
    if (!fake.isListening()) return;
    QList<DeviceRequest> requests;
    QHash<QByteArray, QByteArray> jobs;  // job id -> GET /jobs/{id} body
    int next_job = 1;
    QByteArray refuse_test;  // non-empty: POST test answers 409 with this error

    QObject::connect(&fake, &QTcpServer::newConnection, [&] {
        while (fake.hasPendingConnections()) {
            QTcpSocket *socket = fake.nextPendingConnection();
            QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
            QObject::connect(socket, &QTcpSocket::readyRead, socket, [&, socket] {
                const QByteArray pending = socket->peek(socket->bytesAvailable());
                const qsizetype end = pending.indexOf("\r\n\r\n");
                if (end < 0) return;
                const QByteArray head = pending.left(end);
                qint64 length = 0;
                for (const QByteArray &line : head.split('\n')) {
                    const QByteArray lower = line.trimmed().toLower();
                    if (lower.startsWith("content-length:")) length = lower.mid(15).trimmed().toLongLong();
                }
                if (pending.size() < end + 4 + length) return;
                socket->read(end + 4 + length);
                const QList<QByteArray> first = head.left(head.indexOf("\r\n")).split(' ');
                DeviceRequest request;
                request.method = first.value(0);
                request.target = first.value(1);
                requests.append(request);

                int status = 404;
                QByteArray body = R"({"error":"not found"})";
                const QByteArray path = request.target;
                if (request.method == "POST" && path == "/framelab/v1/packages") {
                    status = 200;
                    body = R"({"digest":")" + digest.toLatin1() + R"(","manifest":{"name":"Mouse tracker","version":"1"}})";
                } else if (request.method == "POST" && path == "/framelab/v1/packages/" + digest.toLatin1() + "/test") {
                    if (!refuse_test.isEmpty()) {
                        status = 409;
                        body = R"({"error":")" + refuse_test + R"("})";
                    } else {
                        const QByteArray id = "job" + QByteArray::number(next_job++);
                        jobs.insert(id, R"({"id":")" + id + R"(","state":"running"})");
                        status = 200;
                        body = jobs.value(id);
                    }
                } else if (request.method == "GET" && path.startsWith("/framelab/v1/jobs/")) {
                    const QByteArray id = path.mid(18);
                    if (jobs.contains(id)) {
                        status = 200;
                        body = jobs.value(id);
                    }
                }
                socket->write("HTTP/1.1 " + QByteArray::number(status) +
                              " X\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: " +
                              QByteArray::number(body.size()) + "\r\n\r\n" + body);
                socket->disconnectFromHost();
            });
        }
    });

    QTemporaryDir dir;
    FakeGatewayDevice device;
    device.url = QStringLiteral("http://127.0.0.1:%1/framelab").arg(fake.serverPort());
    device.cameras = {QStringLiteral("cam0")};
    Proposals proposals;
    AgentActivity activity;
    GatewayServer gateway(device, proposals, activity, QStringLiteral("9.9.9-test"), dir.path());
    int analysis_signals = 0;
    int job_signals = 0;
    QObject::connect(&gateway, &GatewayServer::new_analysis_changed, [&] { ++analysis_signals; });
    QObject::connect(&gateway, &GatewayServer::job_open_changed, [&] { ++job_signals; });
    QNetworkAccessManager client;
    check(gateway.start(), "gateway starts for new_analysis");
    const QString base = gateway.url();
    const QByteArray bearer = "Bearer " + gateway.token().toLatin1();
    const QList<QPair<QByteArray, QByteArray>> auth = {{"Authorization", bearer}};
    const QString test_url = base + "/framelab/v1/packages/" + digest + "/test";
    const auto stage = [&] { return gateway.new_analysis().value("stage").toString(); };

    check(gateway.new_analysis().isEmpty() && !gateway.job_open(), "no new analysis and no job at start");

    // Upload -> uploaded.
    Reply reply = call(client, "POST", base + "/framelab/v1/packages", "archive bytes",
                       {{"Authorization", bearer}, {"Content-Type", "application/octet-stream"}});
    check(reply.status == 200, "upload is forwarded");
    QVariantMap analysis = gateway.new_analysis();
    check(analysis.value("digest").toString() == digest && analysis.value("name").toString() == "Mouse tracker" &&
              analysis.value("stage").toString() == "uploaded" && analysis.value("message").toString().isEmpty(),
          "upload -> {digest, name from manifest, stage uploaded, no message}");
    check(analysis_signals == 1, "new_analysis_changed once for the upload");

    // Test job running -> testing, job_open.
    reply = call(client, "POST", test_url, {}, auth);
    check(reply.status == 200 && reply.json.value("id").toString() == "job1", "test job starts through the gateway");
    check(stage() == "testing" && gateway.new_analysis().value("name").toString() == "Mouse tracker",
          "test job running -> testing, name kept");
    check(gateway.job_open() && job_signals >= 1, "job_open while the test job runs");
    qsizetype before = requests.size();
    reply = call(client, "POST", test_url, {}, auth);
    check(reply.status == 409 && reply.json.value("error").toString() == "busy" && requests.size() == before,
          "a second test while one runs is busy and reaches nobody");

    // Finished ok -> tested.
    jobs.insert("job1", R"({"id":"job1","state":"succeeded","report":{"frames":120}})");
    check(wait_for([&] { return stage() == "tested"; }, 5000), "test job finished ok -> tested");
    check(gateway.new_analysis().value("message").toString().isEmpty(), "a passed test has no message");
    check(!gateway.job_open(), "job_open ends with the job");

    // Finished with an error -> failed with the device's message.
    reply = call(client, "POST", test_url, {}, auth);
    check(reply.status == 200 && reply.json.value("id").toString() == "job2" && stage() == "testing",
          "second test job -> testing");
    const QString fault = QStringLiteral("Traceback (most recent call last): model file 'arena.onnx' not found");
    jobs.insert("job2", R"({"id":"job2","state":"failed","report":{"fault":{"message":")" + fault.toUtf8() +
                            R"("}}})");
    check(wait_for([&] { return stage() == "failed"; }, 5000), "test job finished with an error -> failed");
    check(gateway.new_analysis().value("message").toString() == fault,
          "failed carries the device's message unchanged");
    check(!gateway.job_open(), "job_open ends with the failed job");

    // A new upload starts over; a refused test start is failed with the device's message.
    call(client, "POST", base + "/framelab/v1/packages", "archive bytes",
         {{"Authorization", bearer}, {"Content-Type", "application/octet-stream"}});
    check(stage() == "uploaded" && gateway.new_analysis().value("message").toString().isEmpty(),
          "a new upload -> uploaded again");
    refuse_test = "runtime mismatch: the camera runtime is 3.1";
    reply = call(client, "POST", test_url, {}, auth);
    check(reply.status == 409 && reply.json.value("error").toString() == "device_error", "refused test start");
    check(stage() == "failed" &&
              gateway.new_analysis().value("message").toString() == "runtime mismatch: the camera runtime is 3.1",
          "refused test start -> failed with the device's message");
    check(!gateway.job_open(), "no job after a refused start");
    refuse_test.clear();

    // job_open follows GatewayDevice::busy().
    job_signals = 0;
    device.is_busy = true;
    gateway.device_busy_changed();
    check(gateway.job_open() && job_signals == 1, "job_open is true while Desktop is busy");
    before = requests.size();
    reply = call(client, "POST", test_url, {}, auth);
    check(reply.status == 409 && reply.json.value("error").toString() == "busy" && requests.size() == before,
          "a test while Desktop is busy is busy and reaches nobody");
    gateway.device_busy_changed();
    check(job_signals == 1, "no signal when nothing changed");
    device.is_busy = false;
    gateway.device_busy_changed();
    check(!gateway.job_open() && job_signals == 2, "job_open ends when Desktop is no longer busy");

    gateway.stop();
    check(gateway.new_analysis().isEmpty(), "stop forgets the new analysis");
}
}  // namespace

int main(int argc, char *argv[])
{
    QCoreApplication app(argc, argv);
    policy_table();
    body_validation();
    relay_policy();
    region_validation();
    store_test();
    editor_geometry_test();
    proposals_test();
    activity_test();
    server_test();
    desktop_routes_test();
    relay_test();
    new_analysis_test();
    std::printf("%s (%d failure(s))\n", failures ? "FAILED" : "PASSED", failures);
    return failures;
}
