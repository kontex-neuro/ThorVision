import QtQuick
import QtQuick.Layouts

import App.Theme 0.1

// Confirmation of one camera change, for changes started in Desktop and for agent proposals.
// Nothing changes on the camera until `confirmed` is handled.
Rectangle {
    id: card

    property string title: ""
    property string message: ""
    property string camera_name: ""
    // true: the agent asked for this change; false: the user did, in this panel.
    property bool from_agent: false
    property string confirm_text: qsTr("Run on camera")
    property bool working: false

    signal confirmed
    signal cancelled

    color: Colour.framelab_card
    border.color: Colour.framelab_ready
    border.width: 1
    radius: 2
    implicitHeight: column.implicitHeight + 24

    // Focus starts on Cancel, so Enter never confirms by accident.
    onVisibleChanged: {
        if (visible)
            cancel_button.forceActiveFocus(Qt.OtherFocusReason);
    }
    Component.onCompleted: {
        if (visible)
            cancel_button.forceActiveFocus(Qt.OtherFocusReason);
    }

    Keys.onEscapePressed: {
        if (!card.working)
            card.cancelled();
    }

    ColumnLayout {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: 12
        spacing: 8

        Text {
            text: card.title
            font: AppFont.framelab_title
            color: Colour.text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
            Accessible.role: Accessible.Heading
            Accessible.name: text
        }

        Text {
            visible: card.message.length > 0
            text: card.message
            font: AppFont.framelab_text
            color: Colour.text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }

        Text {
            text: (card.from_agent ? qsTr("Asked by your agent") : qsTr("Asked by you")) + (card.camera_name.length > 0 ? " · " + qsTr("Camera: %1").arg(card.camera_name) : "")
            font: AppFont.framelab_small
            color: Colour.framelab_subtle_text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }

        RowLayout {
            spacing: 8
            Layout.fillWidth: true

            FrameLabButton {
                id: confirm_button
                primary: true
                text: card.confirm_text
                enabled: !card.working
                Layout.fillWidth: true
                Keys.onEscapePressed: card.cancelled()
                onClicked: card.confirmed()
            }

            FrameLabButton {
                id: cancel_button
                text: qsTr("Cancel")
                enabled: !card.working
                Layout.fillWidth: true
                Keys.onEscapePressed: card.cancelled()
                onClicked: card.cancelled()
            }
        }
    }
}
