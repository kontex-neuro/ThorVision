#pragma once

#include <QList>
#include <QObject>
#include <QPointer>
#include <QSharedPointer>

#include "GatewayServer.h"

class CameraModel;
class QImage;
class QQuickItem;
class QQuickItemGrabResult;
class QQuickWindow;

// FrameSource over Desktop's own camera tiles (GET /desktop/v1/cameras/{id}/frame).
//
// Answers the camera's frame at the camera's own resolution, independent of the window and tile
// size. MJPEG streams answer the latest JPEG exactly as the device sent it. H.265 streams render
// the camera's video item (objectName "framelab_video_" + stable_id, set in VideoPreview.qml)
// at the stream resolution and answer a JPEG of quality 85. A camera that is not streaming, or a
// failed grab, answers empty bytes.
class QuickFrameSource : public QObject, public FrameSource
{
    Q_OBJECT

public:
    QuickFrameSource(CameraModel &cameras, QQuickWindow *window, QObject *parent = nullptr);

    void grab(const QString &camera, std::function<void(QByteArray jpeg)> done) override;

    static constexpr int jpeg_quality = 85;

private:
    CameraModel &_cameras;
    QPointer<QQuickWindow> _window;
    // Grabs in flight; kept alive until they answer (or 5 s at most).
    QList<QSharedPointer<QQuickItemGrabResult>> _grabs;

    void drop(QQuickItemGrabResult *grab);
    static QQuickItem *find_item(QQuickItem *root, const QString &name);
    static QByteArray encode(const QImage &image);
};
