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
#include <cstdio>
#include <functional>

#include "../src/gateway/AgentActivity.h"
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

    // Unlisted methods and paths, deferred routes (G2), refused streams.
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
        {"GET", "/framelab/v1/events"},
        {"GET", "/desktop/v1/cameras/cam0/region"},
        {"GET", "/desktop/v1/cameras/cam0/frame"},
        {"POST", "/desktop/v1/focus"},
        {"POST", "/desktop/v1/status"},
        {"GET", "/desktop/v2/status"},
    };
    for (const auto &entry : unlisted)
        expect_deny(entry.first + " " + entry.second + " unsupported", make_request(entry.first, entry.second), snapshot,
                    "unsupported_operation", 404);

    // WebSocket upgrades: token in the query, routes deferred to G2.
    {
        P::Request ws = make_request("GET", "/framelab/v1/cameras/cam0/preview", "access_token=" + token);
        ws.websocket = true;
        ws.authorization.clear();
        expect_deny("WS preview with access_token is unsupported (G2)", ws, snapshot, "unsupported_operation", 404);
        ws.query.clear();
        expect_deny("WS preview without token is unauthorized", ws, snapshot, "unauthorized", 401);
        ws = make_request("GET", "/framelab/v1/jobs/job1/proxy", "token=" + token);
        ws.websocket = true;
        ws.authorization.clear();
        expect_deny("WS job proxy with token is unsupported (G2)", ws, snapshot, "unsupported_operation", 404);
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
    for (int i = 0; i < AgentActivity::capacity + 5; ++i)
        activity.record("GET", QStringLiteral("/cameras/%1?x=1").arg(i), "ok");
    check(activity.rowCount() == AgentActivity::capacity, "activity is capped at 200 rows");
    const QModelIndex newest = activity.index(0);
    check(activity.data(newest, AgentActivity::PathRole).toString() ==
              QStringLiteral("/cameras/%1").arg(AgentActivity::capacity + 4),
          "newest first, query stripped");
    check(activity.roleNames().value(AgentActivity::OutcomeRole) == "outcome", "outcome role is named for QML");
}

// ---------------------------------------------------------------------------------------------
// Server against a fake device

class FakeGatewayDevice : public GatewayDevice
{
public:
    QString url;
    QStringList cameras;
    bool is_connected = true;
    QString base_url() const override { return is_connected ? url : QString(); }
    QStringList camera_ids() const override { return cameras; }
    bool connected() const override { return is_connected; }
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
}  // namespace

int main(int argc, char *argv[])
{
    QCoreApplication app(argc, argv);
    policy_table();
    body_validation();
    proposals_test();
    activity_test();
    server_test();
    std::printf("%s (%d failure(s))\n", failures ? "FAILED" : "PASSED", failures);
    return failures;
}
