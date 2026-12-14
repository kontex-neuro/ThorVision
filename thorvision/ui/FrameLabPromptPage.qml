import QtQuick
import QtQuick.Controls.Fusion
import QtQuick.Layouts

import App.Theme 0.1

// "Describe your task": a prompt helper for the scientist's agent. Starters and saved
// templates prefill an editable request; "Copy for the Agent" copies it, with the camera and
// any analysis area saved for it, to the clipboard. There is no send button and no chat: the
// user pastes the text into their agent's own chat (PRODUCT.md, Operating Context).
// Wording follows control-ui/cameras.js, prompt-templates.js and prompt-binding.js.
Item {
    id: page

    // Camera the request is for (stable_id); "" when none is chosen.
    property string camera_id: ""
    // Text the draft had when it was last opened or saved; differs from the draft when edited.
    property string draft_baseline: ""
    // {id, name, text} of the template the draft came from, or null.
    property var source_template: null
    property string status_text: ""
    property string error_text: ""
    property bool copied: false
    // Form under the text: "" | "save" | "rename" | "delete" | "replace".
    property string form: ""
    // Waiting for "Replace this draft?": {text, template}.
    property var replace_with: null
    // Template that "rename" or "delete" works on: {id, name, text}.
    property var form_template: null

    readonly property string draft: prompt_text.text
    readonly property bool has_draft: draft.trim().length > 0
    readonly property var templates: FrameLabStore.templates
    readonly property var cameras: {
        const list = [];
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id !== "")
                list.push({
                    id: item.stable_id,
                    name: item.name
                });
        }
        return list;
    }
    property var camera_area: ({})
    readonly property bool area_set: !!camera_area && camera_area.kind !== undefined
    readonly property var chosen_template: templates_box.currentIndex >= 0 && templates_box.currentIndex < templates.length ? templates[templates_box.currentIndex] : null

    // Called when the tools window opens on this page.
    function page_opened() {
        const selected = CameraModel.rowCount > 0 && CameraModel.selected_camera_index >= 0 ? CameraModel.get(CameraModel.selected_camera_index).camera_item : null;
        if (selected && selected.stable_id !== "")
            camera_id = selected.stable_id;
        else if (camera_id !== "" && index_of(camera_id) < 0)
            camera_id = "";
        camera_box.currentIndex = index_of(camera_id);
        refresh_area();
        prompt_text.forceActiveFocus(Qt.OtherFocusReason);
    }

    onCamera_idChanged: {
        refresh_area();
        copied = false;
    }

    Connections {
        target: FrameLabStore
        function onRegion_changed(camera) {
            if (camera === page.camera_id)
                page.refresh_area();
        }
    }

    function refresh_area() {
        camera_area = camera_id !== "" ? FrameLabStore.region(camera_id) : ({});
    }

    function index_of(id) {
        for (let i = 0; i < cameras.length; ++i) {
            if (cameras[i].id === id)
                return i;
        }
        return -1;
    }

    function name_of(id) {
        const i = index_of(id);
        return i >= 0 ? cameras[i].name : "";
    }

    // prompt-binding.js promptCameraLabels: the name, or the exact id when two cameras share it.
    function request_label(id) {
        const clean = text => String(text).replace(/[\r\n\u2028\u2029]+/g, " ");
        const name = clean(name_of(id) || id);
        let twins = false;
        for (let i = 0; i < cameras.length; ++i) {
            if (cameras[i].id !== id && clean(cameras[i].name || cameras[i].id) === name)
                twins = true;
        }
        if (!twins)
            return name;
        const quoted = JSON.stringify(id).replace(/[\u007f-\u009f\u2028\u2029‪-‮⁦-⁩]/g, c => "\\u" + ("0000" + c.charCodeAt(0).toString(16)).slice(-4));
        return "camera " + quoted + " (" + name + ")";
    }

    // prompt-binding.js bindPrompt (without the inline placeholder, which Desktop never writes).
    // These words go to the agent, so they are the bridge's own, unchanged.
    function bound_prompt(text, id) {
        const header = "Use " + request_label(id) + " to prepare and test this FrameLab analysis.\n\n";
        const area = FrameLabStore.region(id);
        if (!area || area.kind === undefined)
            return header + text;
        const marker = "\n\nSaved camera region (normalized to the uncropped source image, top-left origin)\n";
        const binding = JSON.stringify({
            camera: id,
            region: area
        }).replace(/⟧/g, "\\u27e7");
        return header + text + marker + binding;
    }

    function copy_prompt() {
        if (camera_id === "" || !has_draft)
            return;
        clipboard.text = bound_prompt(draft, camera_id);
        clipboard.selectAll();
        clipboard.copy();
        clipboard.text = "";
        copied = true;
        status_text = "";
        copied_timer.restart();
    }

    // Opens `text` (from a starter or a template) as the draft; asks first when the current
    // draft has unsaved changes (cameras.js openDraft).
    function open_text(text, template) {
        if (has_draft && draft !== draft_baseline && draft !== text) {
            replace_with = {
                text: text,
                template: template
            };
            show_form("replace", null);
            return;
        }
        apply_text(text, template);
    }

    function apply_text(text, template) {
        draft_baseline = text;
        prompt_text.text = text;
        source_template = template ? template : null;
        replace_with = null;
        form = "";
        error_text = "";
        status_text = "";
        copied = false;
        prompt_text.forceActiveFocus(Qt.OtherFocusReason);
    }

    function show_form(kind, template) {
        form = kind;
        form_template = template;
        error_text = "";
        name_field.text = kind === "rename" && template ? template.name : "";
        if (kind === "save" || kind === "rename")
            name_field.forceActiveFocus(Qt.OtherFocusReason);
    }

    function close_form() {
        form = "";
        form_template = null;
        replace_with = null;
        error_text = "";
    }

    function find_template(id) {
        for (let i = 0; i < templates.length; ++i) {
            if (templates[i].id === id)
                return templates[i];
        }
        return null;
    }

    function submit_name() {
        const name = name_field.text.trim();
        if (name.length === 0) {
            error_text = qsTr("Enter a template name.");
            name_field.forceActiveFocus(Qt.OtherFocusReason);
            return;
        }
        if (form === "save") {
            const id = FrameLabStore.save_template(name, draft);
            if (id === "") {
                error_text = qsTr("This name is already used by another template or is longer than 60 characters, or 100 templates are saved already.");
                return;
            }
            source_template = find_template(id);
            draft_baseline = draft;
            status_text = qsTr("Saved “%1”.").arg(source_template ? source_template.name : name);
            close_form();
        } else if (form === "rename" && form_template) {
            if (!FrameLabStore.rename_template(form_template.id, name)) {
                error_text = qsTr("This name is already used by another template or is longer than 60 characters.");
                return;
            }
            const renamed = find_template(form_template.id);
            if (source_template && source_template.id === form_template.id)
                source_template = renamed;
            status_text = qsTr("Saved “%1”.").arg(renamed ? renamed.name : name);
            close_form();
        }
    }

    function update_source() {
        if (!source_template)
            return;
        if (!FrameLabStore.update_template(source_template.id, draft)) {
            error_text = qsTr("The template could not be saved. It may have been deleted, or the text is longer than 16000 characters.");
            return;
        }
        source_template = find_template(source_template.id);
        draft_baseline = draft;
        error_text = "";
        status_text = qsTr("Saved “%1”.").arg(source_template ? source_template.name : "");
    }

    function delete_confirmed() {
        const template = form_template;
        close_form();
        if (!template)
            return;
        FrameLabStore.delete_template(template.id);
        templates_box.currentIndex = -1;
        if (source_template && source_template.id === template.id)
            source_template = null;
        status_text = qsTr("Template deleted.");
    }

    // Clipboard access from QML: an invisible text editor copies its selection.
    TextEdit {
        id: clipboard
        visible: false
        textFormat: TextEdit.PlainText
    }

    Timer {
        id: copied_timer
        interval: 4000
        onTriggered: page.copied = false
    }

    FrameLabStarters {
        id: starters
    }

    Flickable {
        id: flick
        anchors.fill: parent
        clip: true
        contentWidth: width
        contentHeight: column.implicitHeight + 8
        boundsBehavior: Flickable.StopAtBounds

        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: column
            width: flick.width - 16
            spacing: 10

            Text {
                text: qsTr("Describe the analysis you want in plain words, then copy it into your agent’s chat. Your agent builds it and tests it on the camera.")
                font: AppFont.framelab_text
                color: Colour.text
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }

            // Camera
            RowLayout {
                spacing: 10
                Layout.fillWidth: true

                Text {
                    text: qsTr("Camera for this prompt")
                    font: AppFont.framelab_label
                    color: Colour.framelab_subtle_text
                    Layout.preferredWidth: 160
                }

                ComboBox {
                    id: camera_box
                    model: page.cameras
                    textRole: "name"
                    activeFocusOnTab: true
                    displayText: currentIndex >= 0 ? currentText : (page.cameras.length > 0 ? qsTr("Choose a camera") : qsTr("No cameras available"))
                    Accessible.name: qsTr("Camera for this prompt")
                    Layout.fillWidth: true
                    onActivated: index => {
                        page.camera_id = index >= 0 && index < page.cameras.length ? page.cameras[index].id : "";
                    }
                }
            }

            Text {
                visible: page.camera_id !== ""
                text: page.area_set ? qsTr("An area of interest is saved for this camera. It is included in the copied text.") : qsTr("No area of interest is saved for this camera.")
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }

            // Starters
            Text {
                text: qsTr("Starters")
                font: AppFont.framelab_label
                color: Colour.framelab_subtle_text
                Layout.fillWidth: true
            }

            Flow {
                spacing: 8
                Layout.fillWidth: true

                Repeater {
                    model: starters.list

                    delegate: FrameLabButton {
                        required property var modelData
                        text: modelData.label
                        enabled: page.form === ""
                        onClicked: page.open_text(modelData.prompt, null)
                    }
                }

                FrameLabButton {
                    text: qsTr("New analysis")
                    enabled: page.form === ""
                    onClicked: page.open_text("", null)
                }
            }

            // Saved templates
            RowLayout {
                spacing: 10
                Layout.fillWidth: true

                Text {
                    text: qsTr("My templates")
                    font: AppFont.framelab_label
                    color: Colour.framelab_subtle_text
                    Layout.preferredWidth: 160
                }

                ComboBox {
                    id: templates_box
                    model: page.templates
                    textRole: "name"
                    currentIndex: -1
                    enabled: page.templates.length > 0 && page.form === ""
                    activeFocusOnTab: true
                    displayText: currentIndex >= 0 ? currentText : (page.templates.length > 0 ? qsTr("Choose a template") : qsTr("No saved templates"))
                    Accessible.name: qsTr("My templates")
                    Layout.fillWidth: true
                    onActivated: index => {
                        if (index >= 0 && index < page.templates.length)
                            page.open_text(page.templates[index].text, page.templates[index]);
                    }
                }

                FrameLabButton {
                    text: qsTr("Rename…")
                    enabled: page.chosen_template !== null && page.form === ""
                    onClicked: page.show_form("rename", page.chosen_template)
                }

                FrameLabButton {
                    text: qsTr("Delete…")
                    enabled: page.chosen_template !== null && page.form === ""
                    onClicked: page.show_form("delete", page.chosen_template)
                }
            }

            // The request
            Text {
                text: qsTr("Analysis prompt")
                font: AppFont.framelab_label
                color: Colour.framelab_subtle_text
                Layout.fillWidth: true
            }

            ScrollView {
                Layout.fillWidth: true
                Layout.preferredHeight: 150

                TextArea {
                    id: prompt_text
                    wrapMode: TextArea.Wrap
                    selectByMouse: true
                    activeFocusOnTab: true
                    placeholderText: qsTr("Describe what to track, count or measure, and what data you need.")
                    font: AppFont.framelab_text
                    Accessible.name: qsTr("Analysis prompt")
                    // Tab moves to the next control instead of typing a tab.
                    Keys.onTabPressed: event => {
                        nextItemInFocusChain(true).forceActiveFocus(Qt.TabFocusReason);
                        event.accepted = true;
                    }
                    Keys.onBacktabPressed: event => {
                        nextItemInFocusChain(false).forceActiveFocus(Qt.BacktabFocusReason);
                        event.accepted = true;
                    }
                    onTextChanged: page.copied = false
                }
            }

            Text {
                visible: page.source_template !== null
                text: page.source_template ? qsTr("From template · %1").arg(page.source_template.name) + (page.draft !== page.source_template.text ? qsTr(" · edited") : "") : ""
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                Layout.fillWidth: true
            }

            Flow {
                spacing: 8
                Layout.fillWidth: true

                FrameLabButton {
                    id: copy_button
                    primary: true
                    text: page.copied ? qsTr("Copied. Paste it into your agent’s chat.") : (page.camera_id !== "" ? qsTr("Copy for the Agent · %1").arg(page.request_label(page.camera_id)) : qsTr("Copy for the Agent"))
                    enabled: page.camera_id !== "" && page.has_draft
                    onClicked: page.copy_prompt()
                }

                FrameLabButton {
                    visible: page.source_template !== null
                    text: page.source_template ? qsTr("Update “%1”").arg(page.source_template.name) : ""
                    enabled: page.source_template !== null && page.has_draft && page.draft !== page.source_template.text && page.form === ""
                    onClicked: page.update_source()
                }

                FrameLabButton {
                    text: qsTr("Save as template…")
                    enabled: page.has_draft && page.form === ""
                    onClicked: page.show_form("save", null)
                }
            }

            Text {
                visible: page.camera_id === ""
                text: qsTr("Choose the camera the Agent should use to test this draft.")
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }

            // Template name (save / rename)
            ColumnLayout {
                visible: page.form === "save" || page.form === "rename"
                spacing: 6
                Layout.fillWidth: true

                Text {
                    text: page.form === "rename" ? qsTr("Rename template") : qsTr("Save as new template")
                    font: AppFont.framelab_title
                    color: Colour.text
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                RowLayout {
                    spacing: 8
                    Layout.fillWidth: true

                    TextField {
                        id: name_field
                        maximumLength: 60
                        selectByMouse: true
                        activeFocusOnTab: true
                        placeholderText: qsTr("Template name")
                        Accessible.name: qsTr("Template name")
                        Layout.fillWidth: true
                        Keys.onReturnPressed: page.submit_name()
                        Keys.onEnterPressed: page.submit_name()
                        Keys.onEscapePressed: page.close_form()
                    }

                    FrameLabButton {
                        primary: true
                        text: page.form === "rename" ? qsTr("Rename template") : qsTr("Save template")
                        Keys.onEscapePressed: page.close_form()
                        onClicked: page.submit_name()
                    }

                    FrameLabButton {
                        text: qsTr("Cancel")
                        Keys.onEscapePressed: page.close_form()
                        onClicked: page.close_form()
                    }
                }
            }

            FrameLabConfirmCard {
                visible: page.form === "delete"
                title: page.form_template ? qsTr("Delete “%1”?").arg(page.form_template.name) : ""
                message: qsTr("The template is removed from Desktop. Your current draft stays as it is.")
                confirm_text: qsTr("Delete template")
                Layout.fillWidth: true
                Layout.preferredHeight: implicitHeight
                onConfirmed: page.delete_confirmed()
                onCancelled: page.close_form()
            }

            FrameLabConfirmCard {
                visible: page.form === "replace"
                title: qsTr("Replace this draft?")
                message: qsTr("The current draft has unsaved changes.")
                confirm_text: qsTr("Replace draft")
                Layout.fillWidth: true
                Layout.preferredHeight: implicitHeight
                onConfirmed: {
                    const next = page.replace_with;
                    if (next)
                        page.apply_text(next.text, next.template);
                    else
                        page.close_form();
                }
                onCancelled: page.close_form()
            }

            Text {
                visible: page.error_text !== ""
                text: page.error_text
                font: AppFont.framelab_text
                color: Colour.framelab_error
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
                Accessible.role: Accessible.AlertMessage
                Accessible.name: text
            }

            Text {
                visible: page.status_text !== ""
                text: page.status_text
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                wrapMode: Text.WordWrap
                Layout.fillWidth: true
            }
        }
    }
}
