import QtQuick
import QtQuick.Layouts

import App.Theme 0.1

// One of the four readings: a small label, a glyph for the kind, and the word.
// kind: "ok", "none", "todo", "warn", "bad", "ready" or "busy" (as in control-ui/app.js).
Item {
    id: reading

    property string label: ""
    property string word: ""
    property string kind: "none"

    readonly property color tone: {
        switch (kind) {
        case "ok":
            return Colour.framelab_ok;
        case "warn":
        case "busy":
            return Colour.framelab_caution;
        case "bad":
            return Colour.framelab_error;
        case "ready":
        case "todo":
            return Colour.framelab_ready;
        default:
            return Colour.framelab_none;
        }
    }
    readonly property bool filled: kind === "ok" || kind === "warn" || kind === "bad"

    implicitHeight: column.implicitHeight
    implicitWidth: column.implicitWidth

    Accessible.role: Accessible.StaticText
    Accessible.name: label + ": " + word

    ColumnLayout {
        id: column
        anchors.fill: parent
        spacing: 3

        Text {
            text: reading.label
            font: AppFont.framelab_label
            color: Colour.framelab_subtle_text
            Layout.fillWidth: true
            elide: Text.ElideRight
        }

        RowLayout {
            spacing: 6
            Layout.fillWidth: true

            Rectangle {
                Layout.preferredWidth: 10
                Layout.preferredHeight: 10
                Layout.alignment: Qt.AlignVCenter
                radius: reading.kind === "bad" ? 1 : 5
                color: reading.filled ? reading.tone : "transparent"
                border.color: reading.tone
                border.width: reading.filled ? 0 : 1.5

                Rectangle {
                    anchors.centerIn: parent
                    width: 4
                    height: 4
                    radius: 2
                    color: reading.tone
                    visible: reading.kind === "ready" || reading.kind === "busy"
                }
            }

            Text {
                text: reading.word
                font: AppFont.framelab_text
                color: Colour.text
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }
        }
    }
}
