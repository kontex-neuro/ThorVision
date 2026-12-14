#pragma once

#include <QByteArray>
#include <QString>
#include <QStringList>

// Pure decision function for the FrameLab gateway (no network, no I/O).
//
// Every agent request is checked in this order:
//   1. access: bearer token, no Origin header, Host is exactly 127.0.0.1:<port>
//   2. route: method and path must be in the route table (spec 3.2), anything else is
//      `unsupported_operation`
//   3. parameters: path parameters, query, content type, body size
//   4. state: `not_connected`, `unknown_camera`, `busy`
// JSON bodies are checked separately by validate_body() once the body has arrived.
class GatewayPolicy
{
public:
    enum class Kind { Deny, Forward, Human, Local };

    enum class Route {
        None,
        Capabilities,     // GET  /framelab/v1/capabilities
        State,            // GET  /framelab/v1/state
        Packages,         // GET  /framelab/v1/packages
        Job,              // GET  /framelab/v1/jobs/{id}
        Cameras,          // GET  /cameras
        Version,          // GET  /version
        DigitalIo,        // GET  /digital-io
        UploadPackage,    // POST /framelab/v1/packages
        Prepare,          // POST /framelab/v1/packages/{digest}/prepare
        Test,             // POST /framelab/v1/packages/{digest}/test
        DigitalOutputs,   // PUT  /digital-io/outputs
        PutExtension,     // PUT  /framelab/v1/cameras/{id}/extension     (human)
        DeleteExtension,  // DELETE /framelab/v1/cameras/{id}/extension  (human)
        CleanupPlan,      // POST /framelab/v1/cleanup/plan
        CleanupExecute,   // POST /framelab/v1/cleanup/execute           (human)
        DesktopStatus,    // GET  /desktop/v1/status                     (local)
        DesktopProposal,  // GET  /desktop/v1/proposals/{id}             (local)
    };

    struct Request {
        QString method;          // "GET", "PUT", ... upper case
        QString path;            // raw (percent-encoded) path, without query
        QString query;           // raw query, without '?'
        bool websocket = false;  // request asks for a WebSocket upgrade
        bool has_origin = false; // an Origin header is present (any value)
        QString authorization;   // Authorization header value
        QString host;            // Host header value
        QString content_type;    // Content-Type header value
        qint64 content_length = 0;  // body size in bytes
    };

    struct Snapshot {
        bool connected = false;
        QStringList camera_ids;
        bool job_open = false;
        QStringList gateway_jobs;
        // Cameras with an open (pending or confirmed) proposal. An empty string stands for the
        // device-wide cleanup proposal.
        QStringList proposal_cameras;
        QString expected_token;
        QString expected_host;  // "127.0.0.1:<port>"
        // Device-side FrameLab prefix used for forwarding: "/framelab" or "/analytics"
        // (the path of ExtensionClient::extensions_url()).
        QString device_prefix = QStringLiteral("/framelab");
    };

    struct Decision {
        Kind kind = Kind::Deny;
        QString error;   // error code for Deny
        int status = 0;  // HTTP status for Deny
        QString detail;
        Route route = Route::None;
        QString device_method;  // for Forward / Human
        QString device_path;    // path (+ query) on the device host, for Forward / Human
        QString id;             // job id or proposal id from the path
        QString camera;         // decoded camera stable_id
        QString digest;         // digest from the path
        qint64 revision = -1;   // revision from the DELETE query
    };

    struct BodyCheck {
        bool ok = true;
        QString detail;
        QString digest;        // PUT extension
        qint64 revision = -1;  // PUT extension
    };

    static constexpr qint64 upload_limit = 256LL * 1024 * 1024;
    static constexpr qint64 json_limit = 1024LL * 1024;

    static Decision decide(const Request &request, const Snapshot &snapshot);
    static BodyCheck validate_body(Route route, const QByteArray &body);
    // True for routes whose body is validated by validate_body().
    static bool has_json_body(Route route);

    static bool constant_time_equals(const QByteArray &a, const QByteArray &b);
    static bool is_digest(const QString &value);

    static Decision deny(const QString &error, int status, const QString &detail);
};
