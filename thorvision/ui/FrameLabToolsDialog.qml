import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

import App.Theme 0.1

// FrameLab tools window (non-modal): "Describe your task", "Saved analyses" and
// "Agent activity". Opened from the FrameLab panel and View -> FrameLab tools through
// AppSettings.framelab_tools_requested(page); closed with Close or Escape, and when FrameLab
// disconnects.
AlertDialog {
    id: tools

    property int page: 0

    modal: false
    focus: true
    // Escape is handled below, so a page's own Escape (a confirmation's Cancel) comes first.
    closePolicy: Popup.NoAutoClose
    width: parent ? Math.min(960, parent.width - 40) : 960
    height: parent ? Math.min(700, parent.height - 40) : 700
    title_text: qsTr("FrameLab tools")
    icon_source: ""

    function show_page(index) {
        page = Math.max(0, Math.min(2, index));
        if (!visible)
            open();
        const target = page === 0 ? prompt_page : page === 1 ? analyses_page : activity_page;
        target.page_opened();
        if (page !== 0)
            Qt.callLater(() => page_buttons.itemAt(tools.page).forceActiveFocus(Qt.OtherFocusReason));
    }

    Connections {
        target: AppSettings
        function onFramelab_tools_requested(index) {
            tools.show_page(index);
        }
    }

    Connections {
        target: FrameLab
        function onConnection_changed() {
            if (!FrameLab.connected)
                tools.close();
        }
    }

    content_data: Item {
        anchors.fill: parent

        Keys.onEscapePressed: tools.close()

        ColumnLayout {
            anchors.fill: parent
            anchors.leftMargin: 40
            anchors.rightMargin: 40
            anchors.topMargin: 16
            anchors.bottomMargin: 12
            spacing: 12

            RowLayout {
                spacing: 8
                Layout.fillWidth: true

                Repeater {
                    id: page_buttons
                    model: [qsTr("Describe your task"), qsTr("Saved analyses"), qsTr("Agent activity")]

                    delegate: FrameLabButton {
                        required property int index
                        required property string modelData
                        text: modelData
                        primary: tools.page === index
                        Accessible.role: Accessible.PageTab
                        Accessible.checked: tools.page === index
                        onClicked: tools.show_page(index)
                    }
                }

                Item {
                    Layout.fillWidth: true
                }
            }

            StackLayout {
                currentIndex: tools.page
                Layout.fillWidth: true
                Layout.fillHeight: true

                FrameLabPromptPage {
                    id: prompt_page
                }

                FrameLabAnalysesPage {
                    id: analyses_page
                }

                FrameLabActivityPage {
                    id: activity_page
                }
            }
        }
    }

    footer_buttons: [
        FrameLabButton {
            text: qsTr("Close")
            Keys.onEscapePressed: tools.close()
            onClicked: tools.close()
        }
    ]
}
