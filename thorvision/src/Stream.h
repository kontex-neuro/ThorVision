#pragma once

#include <QCoreApplication>
#include <QQuickItem>
#include <QThread>
#include <gst/gstclock.h>
#include <deque>
#include <mutex>

#include "xdaqmetadata/safe_queue.h"
#include "xdaqvc/xvc.h"

// TODO: Move to libxvc
class Stream : public QObject
{
    Q_OBJECT

public:
    enum class Codec { MJPEG, H265 };

    Stream(QQuickItem *video_item, int index, int port, QObject *parent = nullptr);
    ~Stream();

    Stream(const Stream &) = delete;
    Stream &operator=(const Stream &) = delete;
    Stream(Stream &&) = delete;
    Stream &operator=(Stream &&) = delete;

    bool init_pipeline(std::string_view pipeline_desc);
    void reset();
    // Sets the pipeline to PLAYING on the render thread. Called by the start queue in Stream.cc.
    void play();

    // The most recent camera frame as the device sent it (MJPEG streams only), at the camera's
    // own resolution. Empty for H.265 streams and before the first frame.
    QByteArray latest_jpeg();
    void keep_jpeg(GstBuffer *buffer);
    bool start(std::string_view codec);
    bool stop();
    void set_port(int port) { _port = port; }

    bool streaming() const noexcept { return _streaming.load(); }
    void set_streaming(bool now) noexcept
    {
        if (_streaming == now) return;
        _streaming = now;
        emit status_changed(_streaming);
    }

    GstPipeline *_pipeline;
    SafeQueue _safe_queue;

    std::deque<GstBuffer *> _pre_record_buffer;
    std::mutex _pre_record_mutex;
    std::mutex _latest_jpeg_mutex;
    GstBuffer *_latest_jpeg = nullptr;
    size_t _last_keyframe_index{0};

    std::atomic<bool> _recording;

    // TODO: Move to libxvc
    bool start_h265_recording(const xvc::RecordConfig &config);
    bool stop_h265_recording();

signals:
    void metadata_received(const XDAQFrameData &metadata);
    void status_changed(bool streaming);
    void recording_fragment_closed(const QString &path);

private:
    QPointer<QQuickItem> _video_item;

    int _index;
    int _port;

    std::atomic<bool> _streaming;
};
