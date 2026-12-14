#pragma once

#include <QHash>
#include <QJsonObject>
#include <QList>
#include <QObject>
#include <QString>
#include <QVariantList>
#include <QVariantMap>
#include <nlohmann/json.hpp>

// Checks one drawn area (port of `regionGeometry` in framelab/agent-bridge/src/camera-region.ts).
// Coordinates are fractions of the uncropped source frame. Returns an empty string when the
// geometry is valid, otherwise a message for the user.
QString validate_region(const nlohmann::json &geometry);

// Desktop-owned FrameLab data (spec 2, `DesktopStore`): the area drawn per camera and the
// prompt templates. Everything lives in one JSON file that is rewritten on every change.
class DesktopStore : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QVariantList templates READ templates NOTIFY templates_changed)

public:
    static constexpr int max_templates = 100;
    static constexpr int max_name_length = 60;
    static constexpr int max_text_length = 16000;

    // Loads `path` if it exists. A file that cannot be read or is not a valid store is renamed
    // to `<path>.bad` and the store starts empty.
    explicit DesktopStore(const QString &path, QObject *parent = nullptr);

    QString path() const { return _path; }

    // Regions per camera stable_id. region() is empty when the camera has none.
    Q_INVOKABLE QVariantMap region(const QString &camera) const;
    QJsonObject region_json(const QString &camera) const { return _regions.value(camera); }
    // Returns an empty string on success, otherwise the validation message (nothing changes).
    Q_INVOKABLE QString set_region(const QString &camera, const QVariantMap &geometry);
    Q_INVOKABLE void clear_region(const QString &camera);

    // Prompt templates: each {id, name, text}, in creation order.
    QVariantList templates() const;
    // Returns the new id, or an empty string when the name or text is not accepted.
    Q_INVOKABLE QString save_template(const QString &name, const QString &text);
    Q_INVOKABLE bool rename_template(const QString &id, const QString &name);
    Q_INVOKABLE bool update_template(const QString &id, const QString &text);
    Q_INVOKABLE bool delete_template(const QString &id);

signals:
    void region_changed(const QString &camera);
    void templates_changed();

private:
    struct Template {
        QString id;
        QString name;
        QString text;
    };

    QString _path;
    QHash<QString, QJsonObject> _regions;
    QList<Template> _templates;

    void load();
    void save() const;
    int template_index(const QString &id) const;
    // Trimmed name if it is 1..60 characters and no other template (except `except_id`) has it
    // ignoring case; otherwise an empty string.
    QString usable_name(const QString &name, const QString &except_id) const;
};
