#include "GatewayPolicy.h"

#include <QUrl>
#include <cstdint>
#include <initializer_list>
#include <nlohmann/json.hpp>
#include <string>

namespace
{
using Route = GatewayPolicy::Route;
using Decision = GatewayPolicy::Decision;

const QString unauthorized = QStringLiteral("unauthorized");
const QString unsupported = QStringLiteral("unsupported_operation");
const QString invalid = QStringLiteral("invalid_request");
const QString too_large = QStringLiteral("payload_too_large");

struct MethodRoute {
    QString method;
    Route route;
};

struct PathMatch {
    enum class Type { None, Route, Deferred, Refused };
    Type type = Type::None;
    QString detail;
    QList<MethodRoute> methods;
    bool framelab = false;  // forwarded under the device FrameLab prefix
    QString parameter;      // raw path parameter segment (id, digest or camera)
};

PathMatch route_match(std::initializer_list<MethodRoute> methods, bool framelab, const QString &parameter = {})
{
    PathMatch match;
    match.type = PathMatch::Type::Route;
    match.methods = QList<MethodRoute>(methods);
    match.framelab = framelab;
    match.parameter = parameter;
    return match;
}

PathMatch deferred(const QString &detail)
{
    PathMatch match;
    match.type = PathMatch::Type::Deferred;
    match.detail = detail;
    return match;
}

PathMatch match_path(const QStringList &s)
{
    const auto n = s.size();
    if (n == 0) return {};
    if (s[0] == "framelab" || s[0] == "analytics") {
        // `/analytics` is an alias of `/framelab`.
        if (n < 2 || s[1] != "v1") return {};
        if (n == 3 && s[2] == "capabilities") return route_match({{"GET", Route::Capabilities}}, true);
        if (n == 3 && s[2] == "state") return route_match({{"GET", Route::State}}, true);
        if (n == 3 && s[2] == "packages")
            return route_match({{"GET", Route::Packages}, {"POST", Route::UploadPackage}}, true);
        if (n == 4 && s[2] == "jobs") return route_match({{"GET", Route::Job}}, true, s[3]);
        if (n == 5 && s[2] == "packages" && s[4] == "prepare")
            return route_match({{"POST", Route::Prepare}}, true, s[3]);
        if (n == 5 && s[2] == "packages" && s[4] == "test")
            return route_match({{"POST", Route::Test}}, true, s[3]);
        if (n == 5 && s[2] == "cameras" && s[4] == "extension")
            return route_match({{"PUT", Route::PutExtension}, {"DELETE", Route::DeleteExtension}}, true, s[3]);
        if (n == 3 && s[2] == "cleanup") return {};
        if (n == 4 && s[2] == "cleanup" && s[3] == "plan") return route_match({{"POST", Route::CleanupPlan}}, true);
        if (n == 4 && s[2] == "cleanup" && s[3] == "execute")
            return route_match({{"POST", Route::CleanupExecute}}, true);
        // WebSocket relays (camera preview, job proxy) are package G2.
        if (n == 5 && s[2] == "cameras" && s[4] == "preview")
            return deferred(QStringLiteral("The camera preview relay is not available in this Desktop version."));
        if (n == 5 && s[2] == "jobs" && s[4] == "proxy")
            return deferred(QStringLiteral("The job proxy relay is not available in this Desktop version."));
        return {};
    }
    if (n == 1 && s[0] == "cameras") return route_match({{"GET", Route::Cameras}}, false);
    if (n == 1 && s[0] == "version") return route_match({{"GET", Route::Version}}, false);
    if (n == 1 && s[0] == "digital-io") return route_match({{"GET", Route::DigitalIo}}, false);
    if (n == 2 && s[0] == "digital-io" && s[1] == "outputs")
        return route_match({{"PUT", Route::DigitalOutputs}}, false);
    if (n == 1 && (s[0] == "jpeg" || s[0] == "h265")) {
        PathMatch match;
        match.type = PathMatch::Type::Refused;
        match.detail = QStringLiteral("Desktop owns the camera streams; agents cannot open them.");
        return match;
    }
    if (n >= 2 && s[0] == "desktop" && s[1] == "v1") {
        if (n == 3 && s[2] == "status") return route_match({{"GET", Route::DesktopStatus}}, false);
        if (n == 4 && s[2] == "proposals") return route_match({{"GET", Route::DesktopProposal}}, false, s[3]);
        // Desktop region, frame and focus routes are package G2.
        if (n == 5 && s[2] == "cameras" && (s[4] == "region" || s[4] == "frame"))
            return deferred(QStringLiteral("This Desktop route is not available in this Desktop version."));
        if (n == 3 && s[2] == "focus")
            return deferred(QStringLiteral("This Desktop route is not available in this Desktop version."));
    }
    return {};
}

bool is_lower_hex(const QString &value, int length)
{
    if (value.size() != length) return false;
    for (const QChar c : value)
        if (!((c >= QLatin1Char('0') && c <= QLatin1Char('9')) || (c >= QLatin1Char('a') && c <= QLatin1Char('f'))))
            return false;
    return true;
}

bool is_job_id(const QString &value)
{
    if (value.isEmpty() || value.size() > 128 || value == "." || value == "..") return false;
    for (const QChar c : value) {
        const bool ok = (c >= QLatin1Char('a') && c <= QLatin1Char('z')) ||
                        (c >= QLatin1Char('A') && c <= QLatin1Char('Z')) ||
                        (c >= QLatin1Char('0') && c <= QLatin1Char('9')) || c == QLatin1Char('-') ||
                        c == QLatin1Char('_') || c == QLatin1Char('.');
        if (!ok) return false;
    }
    return true;
}

QString media_type(const QString &content_type)
{
    return content_type.section(QLatin1Char(';'), 0, 0).trimmed().toLower();
}

bool takes_no_body(Route route)
{
    switch (route) {
    case Route::Capabilities:
    case Route::State:
    case Route::Packages:
    case Route::Job:
    case Route::Cameras:
    case Route::Version:
    case Route::DigitalIo:
    case Route::DeleteExtension:
    case Route::DesktopStatus:
    case Route::DesktopProposal:
        return true;
    default:
        return false;
    }
}

bool is_non_negative_integer(const nlohmann::json &value)
{
    if (value.is_number_unsigned()) return true;
    return value.is_number_integer() && value.get<std::int64_t>() >= 0;
}

bool is_byte(const nlohmann::json &value)
{
    if (!value.is_number_integer()) return false;
    if (value.is_number_unsigned()) return value.get<std::uint64_t>() <= 255;
    const auto v = value.get<std::int64_t>();
    return v >= 0 && v <= 255;
}

GatewayPolicy::BodyCheck body_error(const QString &detail)
{
    GatewayPolicy::BodyCheck check;
    check.ok = false;
    check.detail = detail;
    return check;
}

// Returns an empty string when `object` has exactly the keys in `allowed`; otherwise a
// description of the first unknown or missing key.
QString check_keys(const nlohmann::json &object, std::initializer_list<const char *> allowed)
{
    for (auto it = object.begin(); it != object.end(); ++it) {
        bool known = false;
        for (const char *key : allowed)
            if (it.key() == key) known = true;
        if (!known) return QStringLiteral("Unknown field \"%1\".").arg(QString::fromStdString(it.key()));
    }
    for (const char *key : allowed)
        if (!object.contains(key)) return QStringLiteral("Missing field \"%1\".").arg(QLatin1String(key));
    return {};
}
}  // namespace

Decision GatewayPolicy::deny(const QString &error, int status, const QString &detail)
{
    Decision decision;
    decision.kind = Kind::Deny;
    decision.error = error;
    decision.status = status;
    decision.detail = detail;
    return decision;
}

bool GatewayPolicy::constant_time_equals(const QByteArray &a, const QByteArray &b)
{
    // Runs over the longer input so the time does not depend on where the inputs differ.
    const qsizetype length = qMax(a.size(), b.size());
    unsigned int difference = a.size() == b.size() ? 0u : 1u;
    for (qsizetype i = 0; i < length; ++i) {
        const unsigned int x = i < a.size() ? static_cast<unsigned int>(static_cast<unsigned char>(a.at(i))) : 0u;
        const unsigned int y = i < b.size() ? static_cast<unsigned int>(static_cast<unsigned char>(b.at(i))) : 0u;
        difference |= x ^ y;
    }
    return difference == 0 && length > 0;
}

bool GatewayPolicy::is_digest(const QString &value) { return is_lower_hex(value, 64); }

bool GatewayPolicy::has_json_body(Route route)
{
    return route == Route::PutExtension || route == Route::CleanupPlan || route == Route::CleanupExecute ||
           route == Route::DigitalOutputs || route == Route::Prepare || route == Route::Test;
}

Decision GatewayPolicy::decide(const Request &request, const Snapshot &snapshot)
{
    // 1. Access.
    QByteArray token;
    if (request.websocket) {
        // WebSockets carry the token as `access_token` (or `token`) query parameter.
        const auto pairs = request.query.split(QLatin1Char('&'), Qt::SkipEmptyParts);
        for (const auto &pair : pairs) {
            const auto key = QUrl::fromPercentEncoding(pair.section(QLatin1Char('='), 0, 0).toUtf8());
            if (key == "access_token" || key == "token")
                token = QUrl::fromPercentEncoding(pair.section(QLatin1Char('='), 1).toUtf8()).toUtf8();
        }
    } else {
        const auto authorization = request.authorization.trimmed();
        if (authorization.startsWith(QLatin1String("Bearer "), Qt::CaseInsensitive))
            token = authorization.mid(7).trimmed().toUtf8();
    }
    if (snapshot.expected_token.isEmpty() || !constant_time_equals(token, snapshot.expected_token.toUtf8()))
        return deny(unauthorized, 401, QStringLiteral("Missing or wrong gateway token."));
    if (request.has_origin)
        return deny(unauthorized, 401, QStringLiteral("Requests from web pages are refused."));
    if (snapshot.expected_host.isEmpty() || request.host != snapshot.expected_host)
        return deny(unauthorized, 401, QStringLiteral("Wrong Host header; use %1.").arg(snapshot.expected_host));

    // 2. Route.
    if (!request.path.startsWith(QLatin1Char('/')))
        return deny(unsupported, 404, QStringLiteral("Not a gateway route."));
    const QStringList segments = request.path.mid(1).split(QLatin1Char('/'));
    for (const auto &segment : segments)
        if (segment.isEmpty()) return deny(unsupported, 404, QStringLiteral("Not a gateway route."));
    const PathMatch match = match_path(segments);
    if (match.type == PathMatch::Type::None) return deny(unsupported, 404, QStringLiteral("Not a gateway route."));
    if (match.type == PathMatch::Type::Deferred || match.type == PathMatch::Type::Refused)
        return deny(unsupported, 404, match.detail);
    if (request.websocket)
        return deny(unsupported, 404, QStringLiteral("This route does not accept WebSocket connections."));
    Route route = Route::None;
    for (const auto &candidate : match.methods)
        if (candidate.method == request.method) route = candidate.route;
    if (route == Route::None)
        return deny(unsupported, 404,
                    QStringLiteral("Method %1 is not supported on this route.").arg(request.method));

    Decision decision;
    decision.route = route;

    // 3. Path parameters, query, content type, size.
    switch (route) {
    case Route::Job:
        if (!is_job_id(match.parameter)) return deny(invalid, 400, QStringLiteral("Malformed job id."));
        decision.id = match.parameter;
        break;
    case Route::DesktopProposal:
        if (!is_lower_hex(match.parameter, 32)) return deny(invalid, 400, QStringLiteral("Malformed proposal id."));
        decision.id = match.parameter;
        break;
    case Route::Prepare:
    case Route::Test:
        if (!is_digest(match.parameter))
            return deny(invalid, 400, QStringLiteral("The package digest must be 64 lowercase hex characters."));
        decision.digest = match.parameter;
        break;
    case Route::PutExtension:
    case Route::DeleteExtension: {
        const QString camera = QUrl::fromPercentEncoding(match.parameter.toUtf8());
        if (camera.isEmpty() || camera.size() > 256)
            return deny(invalid, 400, QStringLiteral("Malformed camera id."));
        decision.camera = camera;
        break;
    }
    default:
        break;
    }

    if (route == Route::DeleteExtension) {
        const auto pairs = request.query.split(QLatin1Char('&'));
        if (request.query.isEmpty() || pairs.size() != 1 || !pairs[0].startsWith(QLatin1String("revision=")))
            return deny(invalid, 400, QStringLiteral("Stopping an analysis needs exactly one query parameter: revision."));
        const QString value = pairs[0].mid(9);
        bool ok = false;
        const qlonglong revision = value.toLongLong(&ok);
        bool digits = !value.isEmpty();
        for (const QChar c : value)
            if (c < QLatin1Char('0') || c > QLatin1Char('9')) digits = false;
        if (!ok || !digits || revision < 0)
            return deny(invalid, 400, QStringLiteral("The revision must be a non-negative integer."));
        decision.revision = revision;
    } else if (!request.query.isEmpty()) {
        return deny(invalid, 400, QStringLiteral("Query parameters are not accepted on this route."));
    }

    const QString type = media_type(request.content_type);
    if (takes_no_body(route)) {
        if (request.content_length > 0) return deny(invalid, 400, QStringLiteral("This route takes no request body."));
    } else if (route == Route::UploadPackage) {
        if (type != "application/octet-stream")
            return deny(invalid, 400, QStringLiteral("Package uploads must be sent as application/octet-stream."));
        if (request.content_length <= 0) return deny(invalid, 400, QStringLiteral("The package upload is empty."));
        if (request.content_length > upload_limit)
            return deny(too_large, 413, QStringLiteral("Package uploads are limited to 256 MiB."));
    } else if (route == Route::Prepare || route == Route::Test) {
        if (request.content_length > 0 && type != "application/json")
            return deny(invalid, 400, QStringLiteral("The request body must be application/json."));
        if (request.content_length > json_limit)
            return deny(too_large, 413, QStringLiteral("JSON request bodies are limited to 1 MiB."));
    } else {
        if (type != "application/json")
            return deny(invalid, 400, QStringLiteral("The request body must be application/json."));
        if (request.content_length <= 0) return deny(invalid, 400, QStringLiteral("The request body is empty."));
        if (request.content_length > json_limit)
            return deny(too_large, 413, QStringLiteral("JSON request bodies are limited to 1 MiB."));
    }

    // Local routes answer from Desktop itself.
    if (route == Route::DesktopStatus || route == Route::DesktopProposal) {
        decision.kind = Kind::Local;
        return decision;
    }

    // 4. State.
    if (!snapshot.connected)
        return deny(QStringLiteral("not_connected"), 503, QStringLiteral("The device FrameLab service is not connected."));
    if ((route == Route::PutExtension || route == Route::DeleteExtension) &&
        !snapshot.camera_ids.contains(decision.camera))
        return deny(QStringLiteral("unknown_camera"), 404,
                    QStringLiteral("Camera \"%1\" is not in the current camera list.").arg(decision.camera));
    if (route == Route::Job && !snapshot.gateway_jobs.contains(decision.id))
        return deny(unsupported, 404, QStringLiteral("Only jobs started through the gateway can be read."));
    if ((route == Route::Prepare || route == Route::Test) && snapshot.job_open)
        return deny(QStringLiteral("busy"), 409, QStringLiteral("A preparation or test job is already running."));
    if ((route == Route::PutExtension || route == Route::DeleteExtension) &&
        snapshot.proposal_cameras.contains(decision.camera))
        return deny(QStringLiteral("busy"), 409,
                    QStringLiteral("A change on this camera is already waiting for confirmation in Desktop."));
    if (route == Route::CleanupExecute && snapshot.proposal_cameras.contains(QString()))
        return deny(QStringLiteral("busy"), 409, QStringLiteral("A cleanup is already waiting for confirmation in Desktop."));

    // Device path: FrameLab routes keep the device's own prefix (/framelab or /analytics).
    decision.device_method = request.method;
    if (match.framelab) {
        const QString prefix = snapshot.device_prefix.isEmpty() ? QStringLiteral("/framelab") : snapshot.device_prefix;
        QString suffix;
        if (route == Route::PutExtension || route == Route::DeleteExtension) {
            suffix = QStringLiteral("/v1/cameras/%1/extension").arg(QString::fromUtf8(QUrl::toPercentEncoding(decision.camera)));
            if (route == Route::DeleteExtension) suffix += QStringLiteral("?revision=%1").arg(decision.revision);
        } else {
            suffix = QLatin1Char('/') + segments.mid(1).join(QLatin1Char('/'));
        }
        decision.device_path = prefix + suffix;
    } else {
        decision.device_path = request.path;
    }

    decision.kind = (route == Route::PutExtension || route == Route::DeleteExtension || route == Route::CleanupExecute)
                        ? Kind::Human
                        : Kind::Forward;
    return decision;
}

GatewayPolicy::BodyCheck GatewayPolicy::validate_body(Route route, const QByteArray &body)
{
    if ((route == Route::Prepare || route == Route::Test) && body.isEmpty()) return {};
    if (!has_json_body(route)) {
        if (body.isEmpty() || route == Route::UploadPackage) return {};
        return body_error(QStringLiteral("This route takes no request body."));
    }
    const auto json = nlohmann::json::parse(body.constData(), body.constData() + body.size(), nullptr, false);
    if (json.is_discarded()) return body_error(QStringLiteral("The request body is not valid JSON."));
    if (!json.is_object()) return body_error(QStringLiteral("The request body must be a JSON object."));

    QString problem;
    switch (route) {
    case Route::Prepare:
    case Route::Test:
        return {};
    case Route::PutExtension: {
        problem = check_keys(json, {"digest", "config", "revision"});
        if (!problem.isEmpty()) return body_error(problem);
        if (!json["digest"].is_string() || !is_digest(QString::fromStdString(json["digest"].get<std::string>())))
            return body_error(QStringLiteral("\"digest\" must be 64 lowercase hex characters."));
        if (!json["config"].is_object()) return body_error(QStringLiteral("\"config\" must be an object."));
        if (!is_non_negative_integer(json["revision"]))
            return body_error(QStringLiteral("\"revision\" must be a non-negative integer."));
        BodyCheck check;
        check.digest = QString::fromStdString(json["digest"].get<std::string>());
        check.revision = json["revision"].is_number_unsigned()
                             ? static_cast<qint64>(json["revision"].get<std::uint64_t>())
                             : static_cast<qint64>(json["revision"].get<std::int64_t>());
        return check;
    }
    case Route::CleanupPlan: {
        problem = check_keys(json, {"packages", "include_unused_cache"});
        if (!problem.isEmpty()) return body_error(problem);
        if (!json["packages"].is_array()) return body_error(QStringLiteral("\"packages\" must be an array of digests."));
        for (const auto &item : json["packages"])
            if (!item.is_string() || !is_digest(QString::fromStdString(item.get<std::string>())))
                return body_error(QStringLiteral("\"packages\" must be an array of digests."));
        if (!json["include_unused_cache"].is_boolean())
            return body_error(QStringLiteral("\"include_unused_cache\" must be true or false."));
        return {};
    }
    case Route::CleanupExecute: {
        problem = check_keys(json, {"id"});
        if (!problem.isEmpty()) return body_error(problem);
        if (!json["id"].is_string() || json["id"].get<std::string>().empty())
            return body_error(QStringLiteral("\"id\" must be a non-empty string."));
        return {};
    }
    case Route::DigitalOutputs: {
        problem = check_keys(json, {"request_id", "publisher_instance", "expected_revision", "mask", "values"});
        if (!problem.isEmpty()) return body_error(problem);
        for (const char *key : {"request_id", "publisher_instance", "expected_revision"})
            if (!json[key].is_string())
                return body_error(QStringLiteral("\"%1\" must be a string.").arg(QLatin1String(key)));
        if (!is_byte(json["mask"]) || !is_byte(json["values"]))
            return body_error(QStringLiteral("\"mask\" and \"values\" must be integers from 0 to 255."));
        const auto mask = json["mask"].get<std::int64_t>();
        const auto values = json["values"].get<std::int64_t>();
        if ((values & ~mask) != 0) return body_error(QStringLiteral("\"values\" sets bits outside \"mask\"."));
        return {};
    }
    default:
        return {};
    }
}
