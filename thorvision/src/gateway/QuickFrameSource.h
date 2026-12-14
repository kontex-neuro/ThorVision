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
// Finds the camera's video item in the QML scene by objectName ("framelab_video_" + stable_id,
// set in VideoPreview.qml), grabs it with QQuickItem::grabToImage and answers a JPEG
// (quality 85, longest side at most 1280 px). No item, a camera that is not streaming, or a
// failed grab answers empty bytes.
class QuickFrameSource : public QObject, public FrameSource
{
    Q_OBJECT

public:
    QuickFrameSource(CameraModel &cameras, QQuickWindow *window, QObject *parent = nullptr);

    void grab(const QString &camera, std::function<void(QByteArray jpeg)> done) override;

    static constexpr int max_side = 1280;
    static constexpr int jpeg_quality = 85;

private:
    CameraModel &_cameras;
    QPointer<QQuickWindow> _window;
    // Grabs in flight; kept alive until they answer (or 5 s at most).
    QList<QSharedPointer<QQuickItemGrabResult>> _grabs;

    bool streaming(const QString &camera) const;
    void drop(QQuickItemGrabResult *grab);
    static QQuickItem *find_item(QQuickItem *root, const QString &name);
    static QByteArray encode(const QImage &image);
};
