#include "DesktopStore.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>
#include <QSet>
#include <QUuid>
#include <algorithm>
#include <array>
#include <cmath>
#include <initializer_list>
#include <string>
#include <vector>
#include <spdlog/spdlog.h>

namespace
{
using json = nlohmann::json;
using Point = std::array<double, 2>;

// Fields must be exactly `allowed` (the bridge's zod schema would strip unknown keys; Desktop
// refuses them so nothing unexpected is stored).
QString check_keys(const json &object, std::initializer_list<const char *> allowed)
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

// camera-region.ts `unit`: z.number().min(0).max(1)
bool unit(const json &value, double &out)
{
    if (!value.is_number()) return false;
    out = value.get<double>();
    return std::isfinite(out) && out >= 0.0 && out <= 1.0;
}

// camera-region.ts `dimension`: z.number().int().min(1).max(65535)
bool dimension(const json &value, double &out)
{
    if (!value.is_number()) return false;
    out = value.get<double>();
    return std::isfinite(out) && std::floor(out) == out && out >= 1.0 && out <= 65535.0;
}

// camera-region.ts `point`: z.tuple([unit, unit])
bool point(const json &value, Point &out)
{
    return value.is_array() && value.size() == 2 && unit(value[0], out[0]) && unit(value[1], out[1]);
}

// camera-region.ts `cross`
double cross(const Point &a, const Point &b, const Point &c)
{
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

// camera-region.ts `intersects`: inclusive for overlapping/touching edges.
bool intersects(const Point &a, const Point &b, const Point &c, const Point &d)
{
    for (int axis = 0; axis < 2; ++axis) {
        if (std::max(a[axis], b[axis]) < std::min(c[axis], d[axis]) ||
            std::max(c[axis], d[axis]) < std::min(a[axis], b[axis]))
            return false;
    }
    return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
}

QJsonObject to_qt(const json &value)
{
    return QJsonDocument::fromJson(QByteArray::fromStdString(value.dump())).object();
}

json from_qt(const QJsonObject &object)
{
    const QByteArray bytes = QJsonDocument(object).toJson(QJsonDocument::Compact);
    return json::parse(bytes.constData(), bytes.constData() + bytes.size(), nullptr, false);
}

bool usable_camera(const QString &camera) { return !camera.isEmpty() && camera.size() <= 1024; }
}  // namespace

QString validate_region(const json &geometry)
{
    if (!geometry.is_object()) return QStringLiteral("The area must be a JSON object.");
    // z.discriminatedUnion('kind', ...)
    const auto kind_it = geometry.find("kind");
    if (kind_it == geometry.end() || !kind_it->is_string() ||
        (*kind_it != "circle" && *kind_it != "polygon"))
        return QStringLiteral("The area kind must be \"circle\" or \"polygon\".");
    const bool circle = *kind_it == "circle";

    QString problem = circle ? check_keys(geometry, {"kind", "source", "center", "radiusX", "radiusY"})
                             : check_keys(geometry, {"kind", "source", "points"});
    if (!problem.isEmpty()) return problem;

    // source: z.tuple([dimension, dimension])
    const json &source = geometry["source"];
    double width = 0;
    double height = 0;
    if (!source.is_array() || source.size() != 2 || !dimension(source[0], width) || !dimension(source[1], height))
        return QStringLiteral("\"source\" must be the source width and height in pixels (whole numbers 1 to 65535).");

    if (circle) {
        // center: point; radiusX, radiusY: unit.gt(0)
        Point center{};
        if (!point(geometry["center"], center))
            return QStringLiteral("\"center\" must be two coordinates from 0 to 1.");
        double radius_x = 0;
        double radius_y = 0;
        if (!unit(geometry["radiusX"], radius_x) || !unit(geometry["radiusY"], radius_y) || radius_x <= 0.0 ||
            radius_y <= 0.0)
            return QStringLiteral("\"radiusX\" and \"radiusY\" must be greater than 0 and at most 1.");
        const double x = center[0];
        const double y = center[1];
        // Same radius in source pixels, tolerance 1e-6.
        if (std::abs(radius_x * width - radius_y * height) > 1e-6)
            return QStringLiteral("Draw a circle in the current source format.");
        // Entire circle inside the image, tolerance 1e-12.
        if (radius_x > std::min(x, 1.0 - x) + 1e-12 || radius_y > std::min(y, 1.0 - y) + 1e-12)
            return QStringLiteral("Keep the entire circle inside the image.");
        return {};
    }

    // points: z.array(point).min(3).max(64)
    const json &points = geometry["points"];
    if (!points.is_array() || points.size() < 3 || points.size() > 64)
        return QStringLiteral("\"points\" must list 3 to 64 points.");
    std::vector<Point> pts;
    pts.reserve(points.size());
    for (const json &item : points) {
        Point p{};
        if (!point(item, p)) return QStringLiteral("Every point must be two coordinates from 0 to 1.");
        pts.push_back(p);
    }
    const std::size_t n = pts.size();

    // Shoelace sum (twice the signed area), tolerance 1e-12, and distinct vertices.
    double area = 0;
    for (std::size_t i = 0; i < n; ++i) {
        const Point &next = pts[(i + 1) % n];
        area += pts[i][0] * next[1] - next[0] * pts[i][1];
    }
    bool distinct = true;
    for (std::size_t i = 0; i < n && distinct; ++i)
        for (std::size_t j = i + 1; j < n && distinct; ++j)
            if (pts[i][0] == pts[j][0] && pts[i][1] == pts[j][1]) distinct = false;
    if (std::abs(area) < 1e-12 || !distinct) return QStringLiteral("Choose distinct vertices enclosing an area.");

    // No two non-adjacent edges may touch or cross.
    for (std::size_t i = 0; i < n; ++i) {
        for (std::size_t j = i + 2; j < n; ++j) {
            if (i == 0 && j + 1 == n) continue;
            if (intersects(pts[i], pts[i + 1], pts[j], pts[(j + 1) % n]))
                return QStringLiteral("Trace the polygon in order without crossing its edges.");
        }
    }
    return {};
}

DesktopStore::DesktopStore(const QString &path, QObject *parent) : QObject(parent), _path(path) { load(); }

void DesktopStore::load()
{
    QFile file(_path);
    if (!file.exists()) return;

    const auto reject = [this](const char *why) {
        _regions.clear();
        _templates.clear();
        const QString bad = _path + QStringLiteral(".bad");
        QFile::remove(bad);
        if (QFile::rename(_path, bad))
            spdlog::warn("FrameLab store: {} is {}; moved to {}", _path.toStdString(), why, bad.toStdString());
        else
            spdlog::warn("FrameLab store: {} is {} and could not be moved aside", _path.toStdString(), why);
    };

    if (!file.open(QIODevice::ReadOnly)) {
        reject("unreadable");
        return;
    }
    const QByteArray bytes = file.readAll();
    file.close();
    const json root = json::parse(bytes.constData(), bytes.constData() + bytes.size(), nullptr, false);
    if (root.is_discarded() || !root.is_object()) {
        reject("not valid JSON");
        return;
    }

    const auto regions = root.find("regions");
    if (regions != root.end()) {
        if (!regions->is_object()) {
            reject("not a valid store");
            return;
        }
        for (auto it = regions->begin(); it != regions->end(); ++it) {
            const QString camera = QString::fromStdString(it.key());
            if (!usable_camera(camera) || !validate_region(it.value()).isEmpty()) {
                reject("not a valid store");
                return;
            }
            _regions.insert(camera, to_qt(it.value()));
        }
    }

    const auto templates = root.find("templates");
    if (templates != root.end()) {
        if (!templates->is_array() || templates->size() > static_cast<std::size_t>(max_templates)) {
            reject("not a valid store");
            return;
        }
        for (const json &item : *templates) {
            if (!item.is_object() || !item.contains("id") || !item.contains("name") || !item.contains("text") ||
                !item["id"].is_string() || !item["name"].is_string() || !item["text"].is_string()) {
                reject("not a valid store");
                return;
            }
            Template entry;
            entry.id = QString::fromStdString(item["id"].get<std::string>());
            entry.text = QString::fromStdString(item["text"].get<std::string>());
            const QString name = usable_name(QString::fromStdString(item["name"].get<std::string>()), QString());
            if (entry.id.isEmpty() || template_index(entry.id) >= 0 || name.isEmpty() ||
                entry.text.size() > max_text_length) {
                reject("not a valid store");
                return;
            }
            entry.name = name;
            _templates.append(entry);
        }
    }
}

void DesktopStore::save() const
{
    QJsonObject regions;
    for (auto it = _regions.constBegin(); it != _regions.constEnd(); ++it) regions.insert(it.key(), it.value());
    QJsonArray templates;
    for (const Template &entry : _templates) {
        QJsonObject object;
        object.insert(QStringLiteral("id"), entry.id);
        object.insert(QStringLiteral("name"), entry.name);
        object.insert(QStringLiteral("text"), entry.text);
        templates.append(object);
    }
    QJsonObject root;
    root.insert(QStringLiteral("version"), 1);
    root.insert(QStringLiteral("regions"), regions);
    root.insert(QStringLiteral("templates"), templates);

    QDir().mkpath(QFileInfo(_path).absolutePath());
    QSaveFile file(_path);
    if (!file.open(QIODevice::WriteOnly)) {
        spdlog::warn("FrameLab store: cannot write {}", _path.toStdString());
        return;
    }
    file.write(QJsonDocument(root).toJson(QJsonDocument::Indented));
    if (!file.commit()) spdlog::warn("FrameLab store: cannot write {}", _path.toStdString());
}

QVariantMap DesktopStore::region(const QString &camera) const { return _regions.value(camera).toVariantMap(); }

QString DesktopStore::set_region(const QString &camera, const QVariantMap &geometry)
{
    if (!usable_camera(camera)) return tr("Choose a camera.");
    const QJsonObject object = QJsonObject::fromVariantMap(geometry);
    const json value = from_qt(object);
    const QString problem = validate_region(value);
    if (!problem.isEmpty()) return problem;
    _regions.insert(camera, to_qt(value));
    save();
    emit region_changed(camera);
    return {};
}

void DesktopStore::clear_region(const QString &camera)
{
    if (!_regions.remove(camera)) return;
    save();
    emit region_changed(camera);
}

QVariantList DesktopStore::templates() const
{
    QVariantList list;
    for (const Template &entry : _templates) {
        QVariantMap map;
        map.insert(QStringLiteral("id"), entry.id);
        map.insert(QStringLiteral("name"), entry.name);
        map.insert(QStringLiteral("text"), entry.text);
        list.append(map);
    }
    return list;
}

int DesktopStore::template_index(const QString &id) const
{
    for (int i = 0; i < _templates.size(); ++i)
        if (_templates[i].id == id) return i;
    return -1;
}

QString DesktopStore::usable_name(const QString &name, const QString &except_id) const
{
    const QString trimmed = name.trimmed();
    if (trimmed.isEmpty() || trimmed.size() > max_name_length) return {};
    for (const Template &entry : _templates)
        if (entry.id != except_id && entry.name.compare(trimmed, Qt::CaseInsensitive) == 0) return {};
    return trimmed;
}

QString DesktopStore::save_template(const QString &name, const QString &text)
{
    if (_templates.size() >= max_templates || text.size() > max_text_length) return {};
    const QString usable = usable_name(name, QString());
    if (usable.isEmpty()) return {};
    Template entry;
    entry.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    entry.name = usable;
    entry.text = text;
    _templates.append(entry);
    save();
    emit templates_changed();
    return entry.id;
}

bool DesktopStore::rename_template(const QString &id, const QString &name)
{
    const int index = template_index(id);
    if (index < 0) return false;
    const QString usable = usable_name(name, id);
    if (usable.isEmpty()) return false;
    _templates[index].name = usable;
    save();
    emit templates_changed();
    return true;
}

bool DesktopStore::update_template(const QString &id, const QString &text)
{
    const int index = template_index(id);
    if (index < 0 || text.size() > max_text_length) return false;
    _templates[index].text = text;
    save();
    emit templates_changed();
    return true;
}

bool DesktopStore::delete_template(const QString &id)
{
    const int index = template_index(id);
    if (index < 0) return false;
    _templates.removeAt(index);
    save();
    emit templates_changed();
    return true;
}
