#pragma once

#include <QAbstractListModel>
#include <QDateTime>
#include <QList>
#include <QString>

// Recent agent calls through the gateway, newest first, at most 200 rows.
class AgentActivity : public QAbstractListModel
{
    Q_OBJECT
    Q_PROPERTY(int count READ rowCount NOTIFY count_changed)
    // Time of the newest call; invalid (null in QML) before the first call.
    Q_PROPERTY(QDateTime last_time READ last_time NOTIFY count_changed)

public:
    enum Role { TimeRole = Qt::UserRole + 1, MethodRole, PathRole, OutcomeRole, DetailRole };
    static constexpr int capacity = 200;

    explicit AgentActivity(QObject *parent = nullptr);

    int rowCount(const QModelIndex &parent = QModelIndex()) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;
    QDateTime last_time() const { return _rows.isEmpty() ? QDateTime() : _rows.first().time; }

    // `outcome` is an error code, "ok" or "proposed". Any query is stripped from `path`.
    void record(const QString &method, const QString &path, const QString &outcome, const QString &detail = {});

signals:
    void count_changed();

private:
    struct Row {
        QDateTime time;
        QString method;
        QString path;
        QString outcome;
        QString detail;
    };
    QList<Row> _rows;
};
