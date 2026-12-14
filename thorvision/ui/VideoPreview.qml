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

        Loader {
            id: video_loader
            objectName: "loader"
            anchors.fill: parent
            anchors.margins: video_container.border.width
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
