#include "Proposals.h"

#include <QDateTime>
#include <QRandomGenerator>
#include <QVariantMap>

Proposals::Proposals(QObject *parent, int expiry_ms, int retention_ms)
    : QObject(parent), _expiry_ms(expiry_ms), _retention_ms(retention_ms)
{
    _clock.start();
    _sweep.setInterval(qBound(10, qMin(_expiry_ms, _retention_ms) / 10, 1000));
    connect(&_sweep, &QTimer::timeout, this, &Proposals::sweep);
    _sweep.start();
}

QString Proposals::new_id()
{
    quint32 words[4];
    QRandomGenerator::system()->fillRange(words, 4);
    return QString::fromLatin1(QByteArray(reinterpret_cast<const char *>(words), sizeof(words)).toHex());
}

bool Proposals::is_open(const Entry &entry) { return entry.status == "pending" || entry.status == "confirmed"; }

QString Proposals::create(const QString &camera, const QString &action, const QString &digest, qint64 revision,
                          const Request &request)
{
    sweep();
    for (const auto &entry : std::as_const(_entries))
        if (is_open(entry) && entry.camera == camera) return {};
    Entry entry;
    entry.id = new_id();
    while (_entries.contains(entry.id)) entry.id = new_id();
    entry.camera = camera;
    entry.action = action;
    entry.digest = digest;
    entry.revision = revision;
    entry.request = request;
    entry.status = QStringLiteral("pending");
    entry.created_ms = _clock.elapsed();
    _entries.insert(entry.id, entry);
    _order.append(entry.id);
    emit changed();
    return entry.id;
}

bool Proposals::confirm(const QString &id)
{
    sweep();
    auto found = _entries.find(id);
    if (found == _entries.end() || found->status != "pending") return false;
    found->status = QStringLiteral("confirmed");
    emit changed();
    emit execute(id);
    return true;
}

bool Proposals::decline(const QString &id)
{
    sweep();
    auto found = _entries.find(id);
    if (found == _entries.end() || found->status != "pending") return false;
    found->status = QStringLiteral("declined");
    found->detail = tr("Declined in ThorVision Desktop.");
    found->finished_ms = _clock.elapsed();
    emit changed();
    return true;
}

void Proposals::finish(const QString &id, const QString &status, const QString &detail)
{
    auto found = _entries.find(id);
    if (found == _entries.end() || !is_open(*found)) return;
    found->status = status;
    found->detail = detail;
    found->finished_ms = _clock.elapsed();
    emit changed();
}

void Proposals::invalidate_all(const QString &detail)
{
    bool any = false;
    for (auto it = _entries.begin(); it != _entries.end(); ++it) {
        if (!is_open(*it)) continue;
        it->status = QStringLiteral("stale");
        it->detail = detail;
        it->finished_ms = _clock.elapsed();
        any = true;
    }
    if (any) emit changed();
}

void Proposals::sweep()
{
    const qint64 now = _clock.elapsed();
    bool any = false;
    for (auto it = _entries.begin(); it != _entries.end(); ++it) {
        if (it->status == "pending" && now - it->created_ms >= _expiry_ms) {
            it->status = QStringLiteral("expired");
            it->detail = tr("Nobody confirmed this change in Desktop in time.");
            it->finished_ms = now;
            any = true;
        }
    }
    for (auto it = _order.begin(); it != _order.end();) {
        auto found = _entries.find(*it);
        if (found == _entries.end()) {
            it = _order.erase(it);
            continue;
        }
        if (!is_open(*found) && found->finished_ms >= 0 && now - found->finished_ms >= _retention_ms) {
            _entries.erase(found);
            it = _order.erase(it);
            any = true;
            continue;
        }
        ++it;
    }
    if (any) emit changed();
}

bool Proposals::contains(const QString &id)
{
    sweep();
    return _entries.contains(id);
}

Proposals::Entry Proposals::entry(const QString &id)
{
    sweep();
    return _entries.value(id);
}

QString Proposals::status(const QString &id)
{
    sweep();
    return _entries.value(id).status;
}

QVariantMap Proposals::outcome(const QString &id)
{
    sweep();
    const auto found = _entries.constFind(id);
    if (found == _entries.constEnd()) return {};
    QVariantMap item;
    item.insert(QStringLiteral("status"), found->status);
    item.insert(QStringLiteral("detail"), found->detail);
    return item;
}

QStringList Proposals::open_cameras()
{
    sweep();
    QStringList cameras;
    for (const auto &entry : std::as_const(_entries))
        if (is_open(entry)) cameras.append(entry.camera);
    return cameras;
}

QVariantList Proposals::pending() const
{
    QVariantList list;
    for (const auto &id : _order) {
        const auto found = _entries.constFind(id);
        if (found == _entries.constEnd() || found->status != "pending") continue;
        QVariantMap item;
        item.insert(QStringLiteral("id"), found->id);
        item.insert(QStringLiteral("camera"), found->camera);
        item.insert(QStringLiteral("action"), found->action);
        item.insert(QStringLiteral("digest"), found->digest);
        item.insert(QStringLiteral("revision"), found->revision);
        item.insert(QStringLiteral("status"), found->status);
        item.insert(QStringLiteral("expires_in_ms"), qMax<qint64>(0, _expiry_ms - (_clock.elapsed() - found->created_ms)));
        list.append(item);
    }
    return list;
}
