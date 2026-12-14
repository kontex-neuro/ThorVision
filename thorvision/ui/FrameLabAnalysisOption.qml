import QtQuick
import QtQuick.Controls.Fusion
import QtQuick.Layouts

import App.Theme 0.1

// One entry of "Analysis on this camera". Picking only selects: `checked` follows the panel's
// choice (the button never toggles itself), `clicked` reports the pick.
RadioButton {
    id: option

    property string title: ""
    property string note: ""
    property bool on_camera: false

    // Also places the style's indicator at the left (it is centred when there is no text).
    text: title
    checkable: false
    focusPolicy: Qt.StrongFocus
    activeFocusOnTab: true
    hoverEnabled: true
    opacity: enabled ? 1.0 : 0.5
    topPadding: 6
    bottomPadding: 6
    leftPadding: 8
    rightPadding: 8

    Accessible.name: title + (note.length > 0 ? ". " + note : "")

    Keys.onReturnPressed: option.clicked()
    Keys.onEnterPressed: option.clicked()

    background: Rectangle {
        radius: 2
        color: option.checked ? Colour.framelab_selected : "transparent"
        border.color: option.visualFocus ? Colour.framelab_focus : (option.on_camera ? Colour.framelab_ok : Colour.framelab_card_border)
        border.width: option.visualFocus ? 2 : 1
    }

    contentItem: ColumnLayout {
        spacing: 2

        Text {
            leftPadding: option.indicator.width + option.spacing
            text: option.title
            font: AppFont.framelab_button
            color: Colour.text
            elide: Text.ElideRight
            Layout.fillWidth: true
        }

        Text {
            visible: text.length > 0
            leftPadding: option.indicator.width + option.spacing
            text: option.note
            font: AppFont.framelab_small
            color: option.on_camera ? Colour.framelab_ok : Colour.framelab_subtle_text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }
    }
}
