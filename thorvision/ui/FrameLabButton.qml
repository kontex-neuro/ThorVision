import QtQuick
import QtQuick.Controls.Fusion

import App.Theme 0.1

// Button for the FrameLab panel: Tab focus, Space/Enter/Return activate, visible focus ring.
Button {
    id: button

    property bool primary: false

    focusPolicy: Qt.StrongFocus
    activeFocusOnTab: true
    hoverEnabled: true
    leftPadding: 12
    rightPadding: 12
    topPadding: 6
    bottomPadding: 6
    opacity: enabled ? 1.0 : 0.45

    Accessible.name: text

    Keys.onReturnPressed: button.clicked()
    Keys.onEnterPressed: button.clicked()

    background: Rectangle {
        implicitHeight: 28
        implicitWidth: 80
        radius: 2
        color: button.primary ? Colour.framelab_button_primary : Colour.framelab_button
        border.color: button.visualFocus ? Colour.framelab_focus : Colour.framelab_button_border
        border.width: button.visualFocus ? 2 : 1
        opacity: button.pressed ? 0.6 : (button.hovered ? 0.85 : 1.0)
    }

    contentItem: Text {
        text: button.text
        font: AppFont.framelab_button
        color: Colour.text
        horizontalAlignment: Text.AlignHCenter
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }
}
