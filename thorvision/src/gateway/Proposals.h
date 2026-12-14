#pragma once

#include <QByteArray>
#include <QElapsedTimer>
#include <QHash>
#include <QObject>
#include <QString>
#include <QStringList>
#include <QTimer>
#include <QVariantList>

// Agent changes that wait for a click in Desktop (spec 3.3).
//
// One open (pending or confirmed) proposal per camera; the device-wide cleanup proposal uses an
// empty camera string. confirm() only emits execute(); GatewayServer sends the device call and
// reports the result with finish().
class Proposals : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QVariantList pending READ pending NOTIFY changed)

public:
    // The device request to send once confirmed. `path` is relative to the device host and
    // includes the FrameLab prefix, for example "/framelab/v1/cameras/cam0/extension?revision=3".
    struct Request {
        QString method;
        QString path;
        QByteArray body;
        QByteArray content_type;
        QByteArray idempotency_key;
        int timeout_ms = 10000;
    };

    struct Entry {
        QString id;
        QString camera;
        QString action;  // "run", "stop" or "cleanup"
        QString digest;
        qint64 revision = -1;  // -1: the action carries no revision (cleanup)
        Request request;
        QString status;  // pending, confirmed, done, failed, declined, expired, stale
        QString detail;
        qint64 created_ms = 0;
        qint64 finished_ms = -1;
    };

    explicit Proposals(QObject *parent = nullptr, int expiry_ms = 5 * 60 * 1000, int retention_ms = 10 * 60 * 1000);

    // Returns the new proposal id, or an empty string when the camera already has an open
    // proposal (`busy`).
    QString create(const QString &camera, const QString &action, const QString &digest, qint64 revision,
                   const Request &request);

    Q_INVOKABLE bool confirm(const QString &id);
    Q_INVOKABLE bool decline(const QString &id);
    // For the Desktop panel: {status, detail} of a proposal, empty when it is unknown (or dropped
    // after retention).
    Q_INVOKABLE QVariantMap outcome(const QString &id);

    // Final result of a confirmed proposal: "done", "failed" or "stale".
    void finish(const QString &id, const QString &status, const QString &detail = {});
    // Ends every open proposal as `stale` (for example when the device disconnects).
    void invalidate_all(const QString &detail);

    bool contains(const QString &id);
    Entry entry(const QString &id);
    QString status(const QString &id);
    QStringList open_cameras();
    QVariantList pending() const;

signals:
    void changed();
    void execute(const QString &id);

private:
    QHash<QString, Entry> _entries;
    QStringList _order;  // creation order, oldest first
    QElapsedTimer _clock;
    QTimer _sweep;
    int _expiry_ms;
    int _retention_ms;

    void sweep();
    static bool is_open(const Entry &entry);
    static QString new_id();
};
