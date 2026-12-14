#include "AgentActivity.h"

AgentActivity::AgentActivity(QObject *parent) : QAbstractListModel(parent) {}

int AgentActivity::rowCount(const QModelIndex &parent) const
{
    return parent.isValid() ? 0 : static_cast<int>(_rows.size());
}

QVariant AgentActivity::data(const QModelIndex &index, int role) const
{
    if (!index.isValid() || index.row() < 0 || index.row() >= _rows.size()) return {};
    const Row &row = _rows.at(index.row());
    switch (role) {
    case TimeRole:
        return row.time;
    case MethodRole:
        return row.method;
    case PathRole:
    case Qt::DisplayRole:
        return row.path;
    case OutcomeRole:
        return row.outcome;
    case DetailRole:
        return row.detail;
    default:
        return {};
    }
}

QHash<int, QByteArray> AgentActivity::roleNames() const
{
    return {
        {TimeRole, "time"},
        {MethodRole, "method"},
        {PathRole, "path"},
        {OutcomeRole, "outcome"},
        {DetailRole, "detail"},
    };
}

void AgentActivity::record(const QString &method, const QString &path, const QString &outcome, const QString &detail)
{
    Row row;
    row.time = QDateTime::currentDateTime();
    row.method = method;
    row.path = path.section(QLatin1Char('?'), 0, 0);
    row.outcome = outcome;
    row.detail = detail;

    if (_rows.size() >= capacity) {
        const int last = static_cast<int>(_rows.size()) - 1;
        beginRemoveRows(QModelIndex(), capacity - 1, last);
        _rows.erase(_rows.begin() + (capacity - 1), _rows.end());
        endRemoveRows();
    }
    beginInsertRows(QModelIndex(), 0, 0);
    _rows.prepend(row);
    endInsertRows();
    emit count_changed();
}
