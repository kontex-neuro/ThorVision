import QtQuick
import QtQuick.Layouts

import App.Theme 0.1

// A problem in the device's own words (shown in full, selectable) and a request for the agent
// that is copied to the clipboard.
Rectangle {
    id: card

    property string title: ""
    property string lead: ""
    property string message: ""
    // Ready sentence for the agent; the button is hidden when empty.
    property string request: ""
    property bool error: true

    property bool copied: false

    color: Colour.framelab_card
    border.color: error ? Colour.framelab_error : Colour.framelab_card_border
    border.width: 1
    radius: 2
    implicitHeight: column.implicitHeight + 24

    onRequestChanged: copied = false

    // Clipboard access from QML: an invisible text editor copies its selection.
    TextEdit {
        id: clipboard
        visible: false
    }

    Timer {
        id: copied_timer
        interval: 4000
        onTriggered: card.copied = false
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
            color: card.error ? Colour.framelab_error : Colour.text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
            Accessible.role: Accessible.Heading
            Accessible.name: text
        }

        Text {
            visible: card.lead.length > 0
            text: card.lead
            font: AppFont.framelab_text
            color: Colour.text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }

        // The device's message, unchanged and in full.
        Rectangle {
            visible: card.message.length > 0
            color: Colour.log_background
            border.color: device_text.activeFocus ? Colour.framelab_focus : Colour.framelab_card_border
            border.width: 1
            radius: 2
            Layout.fillWidth: true
            Layout.preferredHeight: device_text.implicitHeight + 12

            TextEdit {
                id: device_text
                anchors.fill: parent
                anchors.margins: 6
                text: card.message
                readOnly: true
                selectByMouse: true
                selectByKeyboard: true
                activeFocusOnTab: true
                wrapMode: TextEdit.Wrap
                textFormat: TextEdit.PlainText
                font: AppFont.framelab_small
                color: Colour.log_text
                selectionColor: Colour.framelab_ready
                Accessible.role: Accessible.StaticText
                Accessible.name: card.message
            }
        }

        FrameLabButton {
            visible: card.request.length > 0
            text: card.copied ? qsTr("Copied. Paste it into your agent’s chat.") : qsTr("Copy request for the agent")
            Layout.fillWidth: true
            onClicked: {
                clipboard.text = card.request;
                clipboard.selectAll();
                clipboard.copy();
                card.copied = true;
                copied_timer.restart();
            }
        }
    }
}
