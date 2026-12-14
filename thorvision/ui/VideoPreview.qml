import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

import App.Theme 0.1 

Item {
    id: preview

    property var selected_camera_index: 0
    property bool info_visible: false

    property var camera: CameraModel.get(selected_camera_index).camera_item
    property string camera_name: camera ? camera.name : ""
    property string quality: camera ? camera.cap : ""
    property string codec: camera ? camera.codec : ""
    property string xdaq_time: camera ? camera.xdaq_timestamp : ""

    // FrameLab: device camera id, whether an analysis runs on it, and which video the tile shows.
    // The raw video is the default; the processed preview is drawn over it when chosen.
    property string stable_id: camera ? camera.stable_id : ""
    readonly property bool analysis_running: {
        if (!FrameLab.connected || preview.stable_id === "")
            return false;
        const cameras = FrameLab.state.cameras;
        const entry = cameras ? cameras[preview.stable_id] : undefined;
        return !!(entry && entry.active && entry.run && entry.run.state === "running");
    }
    property bool show_processed: false

    // View zoom while the area of interest is edited: scroll zooms at the pointer, a right or
    // middle button drag moves the view. The video, the processed video and the area editor
    // share one transform, so the area keeps its place on the picture.
    readonly property bool area_editing: stable_id !== "" && AppSettings.area_edit_camera === stable_id
    property real view_scale: 1
    property real view_dx: 0
    property real view_dy: 0
    readonly property real view_w: video_container.width - 2 * video_container.border.width
    readonly property real view_h: video_container.height - 2 * video_container.border.width

    function view_clamp() {
        view_dx = Math.min(0, Math.max(view_w * (1 - view_scale), view_dx));
        view_dy = Math.min(0, Math.max(view_h * (1 - view_scale), view_dy));
    }

    function view_zoom_at(x, y, factor) {
        const margin = video_container.border.width;
        const next = Math.min(8, Math.max(1, view_scale * factor));
        const px = (x - margin - view_dx) / view_scale;
        const py = (y - margin - view_dy) / view_scale;
        view_scale = next;
        view_dx = x - margin - px * next;
        view_dy = y - margin - py * next;
        view_clamp();
    }

    function view_reset() {
        view_scale = 1;
        view_dx = 0;
        view_dy = 0;
    }

    onArea_editingChanged: view_reset()
    onWidthChanged: view_clamp()
    onHeightChanged: view_clamp()
    readonly property bool processed_shown: show_processed && analysis_running

    // FrameLab analysis area saved for this camera ({} when none).
    property var area_saved: ({})
    function refresh_area() {
        area_saved = stable_id !== "" ? FrameLabStore.region(stable_id) : ({});
    }
    onStable_idChanged: refresh_area()
    Component.onCompleted: refresh_area()

    Connections {
        target: FrameLabStore
        function onRegion_changed(camera) {
            if (camera === preview.stable_id)
                preview.refresh_area();
        }
    }

    Rectangle {
        id: video_container

        anchors.fill: parent
        color: Colour.video
        border.color: (preview.selected_camera_index === CameraModel.selected_camera_index) ? Colour.accent : Colour.video_border
        border.width: 3
        clip: preview.view_scale > 1

        WheelHandler {
            enabled: preview.area_editing
            acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
            onWheel: event => preview.view_zoom_at(point.position.x, point.position.y, event.angleDelta.y > 0 ? 1.25 : 0.8)
        }

        DragHandler {
            id: view_drag
            property real from_dx: 0
            property real from_dy: 0
            enabled: preview.area_editing && preview.view_scale > 1
            target: null
            acceptedButtons: Qt.RightButton | Qt.MiddleButton
            onActiveChanged: {
                from_dx = preview.view_dx;
                from_dy = preview.view_dy;
            }
            onTranslationChanged: {
                if (!active)
                    return;
                preview.view_dx = from_dx + translation.x;
                preview.view_dy = from_dy + translation.y;
                preview.view_clamp();
            }
        }

        Loader {
            id: video_loader
            objectName: "loader"
            anchors.fill: parent
            anchors.margins: video_container.border.width
            transform: [
                Scale { xScale: preview.view_scale; yScale: preview.view_scale },
                Translate { x: preview.view_dx; y: preview.view_dy }
            ]
            source: Qt.platform.os === "windows" ? "D3D11GstVideoItem.qml" : "GLGstVideoItem.qml"
        }

        // The gateway's frame source finds the video item by this name (QuickFrameSource).
        Binding {
            target: video_loader.item
            property: "objectName"
            value: "framelab_video_" + preview.stable_id
            when: video_loader.item !== null && preview.stable_id !== ""
        }

        ProcessedPreviewItem {
            id: processed
            anchors.fill: parent
            anchors.margins: video_container.border.width
            visible: preview.processed_shown
            camera: preview.stable_id
            transform: [
                Scale { xScale: preview.view_scale; yScale: preview.view_scale },
                Translate { x: preview.view_dx; y: preview.view_dy }
            ]

            Rectangle {
                visible: !processed.fresh
                anchors.centerIn: parent
                width: stale_text.implicitWidth + 24
                height: stale_text.implicitHeight + 12
                radius: 2
                color: Colour.framelab_overlay

                Text {
                    id: stale_text
                    anchors.centerIn: parent
                    text: qsTr("Processed video is not updating")
                    font: AppFont.camera_settings_info
                    color: Colour.text
                }
            }
        }

        MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                CameraModel.selected_camera_index = preview.selected_camera_index;
            }
        }

        // FrameLab analysis area: the saved outline, or the editor while it is edited.
        // Above the click-to-select area, which it only blocks while editing.
        FrameLabAreaEditor {
            anchors.fill: parent
            anchors.margins: video_container.border.width
            visible: FrameLab.connected && preview.stable_id !== ""
            camera: preview.stable_id
            source_size: AppSettings.area_source_of(preview.quality)
            saved: preview.area_saved
            view_scale: preview.view_scale
            transform: [
                Scale { xScale: preview.view_scale; yScale: preview.view_scale },
                Translate { x: preview.view_dx; y: preview.view_dy }
            ]
        }

        // Zoom level and a way back, only while zoomed in.
        Rectangle {
            visible: preview.view_scale > 1
            anchors.left: parent.left
            anchors.bottom: parent.bottom
            anchors.margins: 10
            width: view_label.implicitWidth + 16
            height: 22
            radius: 2
            color: Colour.framelab_overlay
            border.color: Colour.text
            border.width: 1

            Text {
                id: view_label
                anchors.centerIn: parent
                text: qsTr("%1× · Reset zoom").arg(preview.view_scale.toFixed(1))
                font: AppFont.camera_settings_info
                color: Colour.text
            }

            MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: preview.view_reset()
            }
        }
    }

    Label {
        id: name

        anchors.left: parent.left
        anchors.topMargin: 15
        anchors.top: parent.top
        anchors.leftMargin: 13

        font: AppFont.camera_settings_name
        color: Colour.text
        text: preview.camera_name
        elide: Text.ElideRight
        maximumLineCount: 1
        width: 270
    }

    // Raw / processed video toggle, only while an analysis runs on this camera.
    Rectangle {
        id: processed_button

        visible: preview.analysis_running
        width: processed_label.implicitWidth + 16
        height: 18
        radius: 9

        color: preview.show_processed || processed_mousearea.containsMouse ? Colour.accent : Colour.spacer
        border.color: processed_button.activeFocus ? Colour.framelab_focus : Colour.text
        border.width: processed_button.activeFocus ? 2 : 1

        anchors.top: parent.top
        anchors.topMargin: 15
        anchors.right: info_button.left
        anchors.rightMargin: 8

        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: preview.show_processed ? qsTr("Show raw video") : qsTr("Show processed video")
        Accessible.checkable: true
        Accessible.checked: preview.show_processed
        Accessible.onPressAction: preview.show_processed = !preview.show_processed

        Keys.onSpacePressed: preview.show_processed = !preview.show_processed
        Keys.onReturnPressed: preview.show_processed = !preview.show_processed
        Keys.onEnterPressed: preview.show_processed = !preview.show_processed

        Label {
            id: processed_label
            text: preview.show_processed ? qsTr("Processed") : qsTr("Raw")
            anchors.centerIn: parent
            color: "white"
            font: AppFont.camera_settings_info
        }

        MouseArea {
            id: processed_mousearea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: preview.show_processed = !preview.show_processed
        }
    }

    Rectangle {
        id: info_button

        width: 18
        height: 18
        radius: 12

        color: preview.info_visible ? Colour.accent : info_button_mousearea.containsMouse ? Colour.accent : Colour.spacer
        border.color: Colour.text
        border.width: 1

        anchors.top: parent.top
        anchors.topMargin: 15
        anchors.right: parent.right
        anchors.rightMargin: 11

        Label {
            text: "i"
            anchors.centerIn: parent
            color: "white"
            font.pixelSize: 12
        }

        MouseArea {
            id: info_button_mousearea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: {
                preview.info_visible = !preview.info_visible;
                forceActiveFocus(Qt.MouseFocusReason);
            }
        }
    }

    Item {
        id: infoPanel
        visible: preview.info_visible

        width: camera_info.width + 16
        height: camera_info.height + 16

        anchors.top: info_button.bottom
        anchors.right: parent.right
        anchors.topMargin: 5
        anchors.rightMargin: 11

        Rectangle {
            anchors.fill: parent
            color: "black"
            radius: 2
            opacity: 0.35
        }

        Item {
            anchors.fill: parent
            anchors.margins: 8

            ColumnLayout {
                id: camera_info

                RowLayout {
                    spacing: 0

                    Label {
                        text: qsTr("Quality - ")
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                    Label {
                        id: quality
                        text: preview.quality
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                }

                RowLayout {
                    spacing: 0

                    Label {
                        text: qsTr("Codec - ")
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                    Label {
                        id: codec
                        text: preview.codec
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                }

                Item {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 10
                }

                RowLayout {
                    spacing: 0

                    Label {
                        text: qsTr("XDAQ Time - ")
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                    Label {
                        id: xdaq_time
                        text: preview.xdaq_time
                        font: AppFont.camera_settings_info
                        color: Colour.text
                    }
                }
            }
        }
    }
}
