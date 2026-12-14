#include "ProcessedPreviewItem.h"

#include <QPainter>

QPointer<ExtensionClient> ProcessedPreviewItem::s_client;

void ProcessedPreviewItem::set_client(ExtensionClient *client) { s_client = client; }

ProcessedPreviewItem::ProcessedPreviewItem(QQuickItem *parent) : QQuickPaintedItem(parent), _client(s_client)
{
    if (_client) {
        connect(_client, &ExtensionClient::preview_updated, this, [this](const QString &camera) {
            if (camera == _camera) update();
        });
        connect(_client, &ExtensionClient::preview_freshness_changed, this, [this](const QString &camera) {
            if (camera == _camera) emit fresh_changed();
        });
        connect(_client, &ExtensionClient::connection_changed, this, [this] {
            emit fresh_changed();
            update();
        });
    }
}

ProcessedPreviewItem::~ProcessedPreviewItem()
{
    if (_client && !_watched.isEmpty()) _client->watch_preview(_watched, false);
}

bool ProcessedPreviewItem::fresh() const { return _client && !_camera.isEmpty() && _client->preview_fresh(_camera); }

void ProcessedPreviewItem::set_camera(const QString &camera)
{
    if (camera == _camera) return;
    _camera = camera;
    sync_watch();
    emit camera_changed();
    emit fresh_changed();
    update();
}

void ProcessedPreviewItem::sync_watch()
{
    if (!_client) return;
    const QString wanted = isComponentComplete() && isVisible() ? _camera : QString();
    if (wanted == _watched) return;
    if (!_watched.isEmpty()) _client->watch_preview(_watched, false);
    _watched = wanted;
    if (!_watched.isEmpty()) _client->watch_preview(_watched, true);
}

void ProcessedPreviewItem::itemChange(ItemChange change, const ItemChangeData &value)
{
    QQuickPaintedItem::itemChange(change, value);
    if (change == ItemVisibleHasChanged) {
        sync_watch();
        update();
    }
}

void ProcessedPreviewItem::componentComplete()
{
    QQuickPaintedItem::componentComplete();
    sync_watch();
}

void ProcessedPreviewItem::paint(QPainter *painter)
{
    if (!_client || _camera.isEmpty()) return;
    const QImage image = _client->preview(_camera);
    if (image.isNull()) return;
    QRectF target(QPointF(0, 0), QSizeF(image.size()).scaled(size(), Qt::KeepAspectRatio));
    target.moveCenter(boundingRect().center());
    painter->fillRect(boundingRect(), Qt::black);
    painter->setRenderHint(QPainter::SmoothPixmapTransform);
    painter->drawImage(target, image);
}
