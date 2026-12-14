#pragma once

#include <QPointer>
#include <QQuickPaintedItem>
#include <QString>

#include "ExtensionClient.h"

// Device-rendered analysis preview for one camera (QML: ProcessedPreviewItem). It paints the
// JPEG the device drew on the exact frame the analysis processed, aspect-fit, never shapes over
// the raw stream. It watches the camera's preview stream only while it is visible.
//
// The ExtensionClient is set once from main.cc with set_client(); QML only sets `camera`.
class ProcessedPreviewItem : public QQuickPaintedItem
{
    Q_OBJECT
    Q_PROPERTY(QString camera READ camera WRITE set_camera NOTIFY camera_changed)
    Q_PROPERTY(bool fresh READ fresh NOTIFY fresh_changed)

public:
    explicit ProcessedPreviewItem(QQuickItem *parent = nullptr);
    ~ProcessedPreviewItem() override;

    static void set_client(ExtensionClient *client);

    QString camera() const { return _camera; }
    void set_camera(const QString &camera);
    bool fresh() const;

    void paint(QPainter *painter) override;

signals:
    void camera_changed();
    void fresh_changed();

protected:
    void itemChange(ItemChange change, const ItemChangeData &value) override;
    void componentComplete() override;

private:
    // Watches `_camera` when the item is visible, stops watching otherwise.
    void sync_watch();

    static QPointer<ExtensionClient> s_client;
    QPointer<ExtensionClient> _client;
    QString _camera;
    QString _watched;  // camera currently watched by this item, empty when none
};
