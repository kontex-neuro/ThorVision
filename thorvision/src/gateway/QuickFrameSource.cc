#include "QuickFrameSource.h"

#include <QBuffer>
#include <QImage>
#include <QQuickItem>
#include <QQuickItemGrabResult>
#include <QQuickWindow>
#include <QTimer>
#include <memory>

#include "../CameraModel.h"

QuickFrameSource::QuickFrameSource(CameraModel &cameras, QQuickWindow *window, QObject *parent)
    : QObject(parent), _cameras(cameras), _window(window)
{
}

bool QuickFrameSource::streaming(const QString &camera) const
{
    for (const CameraItem *item : _cameras.cameras())
        if (item && item->stable_id() == camera) return item->streaming();
    return false;
}

QQuickItem *QuickFrameSource::find_item(QQuickItem *root, const QString &name)
{
    if (!root) return nullptr;
    if (root->objectName() == name) return root;
    const QList<QQuickItem *> children = root->childItems();
    for (QQuickItem *child : children)
        if (QQuickItem *found = find_item(child, name)) return found;
    return nullptr;
}

QByteArray QuickFrameSource::encode(const QImage &image)
{
    if (image.isNull()) return {};
    QImage frame = image;
    if (frame.width() > max_side || frame.height() > max_side)
        frame = frame.scaled(max_side, max_side, Qt::KeepAspectRatio, Qt::SmoothTransformation);
    frame = frame.convertToFormat(QImage::Format_RGB888);
    QByteArray bytes;
    QBuffer buffer(&bytes);
    if (!buffer.open(QIODevice::WriteOnly) || !frame.save(&buffer, "JPG", jpeg_quality)) return {};
    return bytes;
}

void QuickFrameSource::drop(QQuickItemGrabResult *grab)
{
    for (qsizetype i = _grabs.size() - 1; i >= 0; --i)
        if (_grabs[i].data() == grab) _grabs.removeAt(i);
}

void QuickFrameSource::grab(const QString &camera, std::function<void(QByteArray jpeg)> done)
{
    if (!_window || !streaming(camera)) {
        done(QByteArray());
        return;
    }
    QQuickItem *video = find_item(_window->contentItem(), QStringLiteral("framelab_video_") + camera);
    if (!video || !video->isVisible() || video->width() <= 0 || video->height() <= 0) {
        done(QByteArray());
        return;
    }
    const QSharedPointer<QQuickItemGrabResult> result = video->grabToImage();
    if (!result) {
        done(QByteArray());
        return;
    }
    QQuickItemGrabResult *raw = result.data();
    _grabs.append(result);
    auto answer = std::make_shared<std::function<void(QByteArray)>>(std::move(done));
    connect(raw, &QQuickItemGrabResult::ready, this, [this, raw, answer] {
        if (*answer) {
            const auto callback = std::move(*answer);
            *answer = nullptr;
            callback(encode(raw->image()));
        }
        // Not while the grab result is still emitting.
        QTimer::singleShot(0, this, [this, raw] { drop(raw); });
    });
    // A window that does not render (minimised, hidden) never makes the grab ready; the
    // gateway answers frame_unavailable after its own timeout, and the grab is released here.
    QTimer::singleShot(5000, this, [this, raw] { drop(raw); });
}
