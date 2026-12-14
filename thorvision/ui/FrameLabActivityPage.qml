import QtQuick
import QtQuick.Controls.Fusion
import QtQuick.Layouts

import App.Theme 0.1

// "Agent activity": the agent's recent calls through Desktop's agent connection (FrameLabActivity,
// newest first), each in plain words with its outcome. Calls without plain words are shown as
// they are (method and path).
Item {
    id: page

    // Called when the tools window opens on this page.
    function page_opened() {
        calls.currentIndex = -1;
    }

    function camera_name(id) {
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id === id)
                return item.name;
        }
        return qsTr("the disconnected camera");
    }

    function decoded(part) {
        try {
            return decodeURIComponent(part);
        } catch (e) {
            return part;
        }
    }

    // One agent call (method + path, as AgentActivity records it) in plain words.
    function call_words(method, path) {
        const parts = String(path).split("/").filter(s => s.length > 0);
        const n = parts.length;
        const cam = i => camera_name(decoded(parts[i]));
        if (n >= 2 && (parts[0] === "framelab" || parts[0] === "analytics") && parts[1] === "v1") {
            const what = parts[2];
            if (n === 3 && what === "capabilities" && method === "GET")
                return qsTr("Checked what the device can do");
            if (n === 3 && what === "state" && method === "GET")
                return qsTr("Read the camera status");
            if (n === 3 && what === "packages" && method === "GET")
                return qsTr("Read the saved analyses");
            if (n === 3 && what === "packages" && method === "POST")
                return qsTr("Sent a new analysis");
            if (n === 5 && what === "packages" && parts[4] === "prepare" && method === "POST")
                return qsTr("Prepared an analysis for the camera");
            if (n === 5 && what === "packages" && parts[4] === "test" && method === "POST")
                return qsTr("Started a test on the camera");
            if (n === 4 && what === "jobs" && method === "GET")
                return qsTr("Checked on a test");
            if (n === 5 && what === "jobs" && parts[4] === "proxy" && method === "WS")
                return qsTr("Followed a test");
            if (n === 5 && what === "cameras" && parts[4] === "extension" && method === "PUT")
                return qsTr("Asked to run an analysis on %1").arg(cam(3));
            if (n === 5 && what === "cameras" && parts[4] === "extension" && method === "DELETE")
                return qsTr("Asked to stop the analysis on %1").arg(cam(3));
            if (n === 5 && what === "cameras" && parts[4] === "preview" && method === "WS")
                return qsTr("Watched the processed video of %1").arg(cam(3));
            if (n === 4 && what === "cleanup" && parts[3] === "plan" && method === "POST")
                return qsTr("Checked which saved analyses can be deleted");
            if (n === 4 && what === "cleanup" && parts[3] === "execute" && method === "POST")
                return qsTr("Asked to delete saved analyses");
        } else if (n >= 2 && parts[0] === "desktop" && parts[1] === "v1") {
            const what = parts[2];
            if (n === 3 && what === "status" && method === "GET")
                return qsTr("Checked Desktop");
            if (n === 3 && what === "focus" && method === "POST")
                return qsTr("Opened the FrameLab panel");
            if (n === 4 && what === "proposals" && method === "GET")
                return qsTr("Checked a change waiting for your confirmation");
            if (n === 5 && what === "cameras" && parts[4] === "frame" && method === "GET")
                return qsTr("Looked at %1").arg(cam(3));
            if (n === 5 && what === "cameras" && parts[4] === "region" && method === "GET")
                return qsTr("Read the area of interest of %1").arg(cam(3));
        } else if (n === 1 && method === "GET") {
            if (parts[0] === "cameras")
                return qsTr("Listed the cameras");
            if (parts[0] === "version")
                return qsTr("Checked the device version");
            if (parts[0] === "digital-io")
                return qsTr("Read the digital inputs and outputs");
            if (parts[0] === "jpeg" || parts[0] === "h265")
                return qsTr("Watched the camera video");
        } else if (n === 2 && parts[0] === "digital-io" && parts[1] === "outputs" && method === "PUT") {
            return qsTr("Set digital outputs");
        }
        return method + " " + path;
    }

    function outcome_words(outcome, detail) {
        if (outcome === "ok")
            return qsTr("Done");
        if (outcome === "proposed")
            return qsTr("Waiting for your confirmation");
        return detail ? qsTr("Did not go through: %1").arg(detail) : qsTr("Did not go through");
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 8

        Text {
            text: FrameLabGateway.running ? qsTr("Agent connection is on.") : qsTr("Agent connection is off.")
            font: AppFont.framelab_text
            color: Colour.text
            Layout.fillWidth: true
        }

        Text {
            text: FrameLabActivity.count > 0 ? qsTr("Last agent call: %1").arg(Qt.formatDateTime(FrameLabActivity.last_time, "hh:mm:ss")) : qsTr("No agent has connected yet")
            font: AppFont.framelab_text
            color: Colour.text
            Layout.fillWidth: true
        }

        Rectangle {
            color: "transparent"
            border.color: calls.activeFocus ? Colour.framelab_focus : Colour.framelab_card_border
            border.width: calls.activeFocus ? 2 : 1
            radius: 2
            Layout.fillWidth: true
            Layout.fillHeight: true

            ListView {
                id: calls
                anchors.fill: parent
                anchors.margins: 4
                clip: true
                model: FrameLabActivity
                activeFocusOnTab: true
                keyNavigationEnabled: true
                currentIndex: -1
                boundsBehavior: Flickable.StopAtBounds
                Accessible.role: Accessible.List
                Accessible.name: qsTr("Agent activity")

                ScrollBar.vertical: ScrollBar {}

                delegate: Rectangle {
                    id: call

                    required property int index
                    required property var time
                    required property string method
                    required property string path
                    required property string outcome
                    required property string detail

                    readonly property string words: page.call_words(method, path)
                    readonly property string result: page.outcome_words(outcome, detail)

                    width: ListView.view ? ListView.view.width - 12 : 0
                    height: call_row.implicitHeight + 8
                    color: ListView.isCurrentItem && calls.activeFocus ? Colour.framelab_selected : "transparent"
                    Accessible.role: Accessible.ListItem
                    Accessible.name: Qt.formatDateTime(time, "hh:mm:ss") + ", " + words + ", " + result

                    RowLayout {
                        id: call_row
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: 6
                        anchors.rightMargin: 6
                        spacing: 12

                        Text {
                            text: Qt.formatDateTime(call.time, "hh:mm:ss")
                            font: AppFont.framelab_small
                            color: Colour.framelab_subtle_text
                            Layout.preferredWidth: 64
                            Layout.alignment: Qt.AlignTop
                        }

                        Text {
                            text: call.words
                            font: AppFont.framelab_text
                            color: Colour.text
                            wrapMode: Text.WrapAnywhere
                            Layout.fillWidth: true
                            Layout.alignment: Qt.AlignTop
                        }

                        Text {
                            text: call.result
                            font: AppFont.framelab_small
                            color: call.outcome === "ok" ? Colour.framelab_ok : (call.outcome === "proposed" ? Colour.framelab_caution : Colour.framelab_error)
                            wrapMode: Text.WordWrap
                            Layout.preferredWidth: 220
                            Layout.alignment: Qt.AlignTop
                        }
                    }
                }
            }

            Text {
                visible: FrameLabActivity.count === 0
                anchors.centerIn: parent
                text: qsTr("Agent calls appear here.")
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
            }
        }
    }
}
