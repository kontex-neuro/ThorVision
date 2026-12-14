import QtQuick
import QtQuick.Controls.Fusion
import QtQuick.Layouts

import App.Theme 0.1

// "Saved analyses": every analysis saved on the device, with its version, whether it passed a
// test, and the cameras it is on. Deleting is reviewed: "Delete selected…" asks the device
// what it would remove (FrameLab.plan_cleanup), the answer is shown in plain words, and only
// "Delete" runs it (FrameLab.execute_cleanup). Wording follows control-ui/cameras.js
// ("Analysis Profiles"). No digests are shown; device error text is shown in full.
Item {
    id: page

    // digest -> true for ticked analyses.
    property var ticked: ({})
    // "" (choosing), "planning" (asking the device), "review" (plan shown), "deleting".
    property string phase: ""
    property string result_text: ""
    property bool result_error: false

    readonly property bool locked: FrameLab.busy || !FrameLab.connected || phase !== ""
    readonly property var rows: build_rows(FrameLab.packages, FrameLab.state)
    readonly property var chosen: chosen_digests(rows, ticked)
    readonly property var review: phase === "review" ? build_review(FrameLab.cleanup_plan) : null

    // Called when the tools window opens on this page.
    function page_opened() {
        if (FrameLab.connected && !FrameLab.busy)
            FrameLab.refresh_packages();
    }

    function camera_name(id) {
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id === id)
                return item.name;
        }
        return qsTr("the disconnected camera");
    }

    function name_of(digest) {
        for (let i = 0; i < rows.length; ++i) {
            if (rows[i].digest === digest)
                return rows[i].name + (rows[i].version !== "" ? " · " + qsTr("version %1").arg(rows[i].version) : "");
        }
        return qsTr("Analysis");
    }

    // [{digest, name, version, ready, users: [{name, running}]}]
    function build_rows(packages, state) {
        const cameras = state && state.cameras ? state.cameras : ({});
        const ids = Object.keys(cameras);
        const list = [];
        for (let i = 0; packages && i < packages.length; ++i) {
            const item = packages[i];
            if (!item || !item.digest)
                continue;
            const manifest = item.manifest ? item.manifest : ({});
            const users = [];
            for (let j = 0; j < ids.length; ++j) {
                const entry = cameras[ids[j]];
                if (entry && entry.active && entry.active.digest === item.digest)
                    users.push({
                        name: camera_name(ids[j]),
                        running: !!(entry.run && entry.run.state === "running")
                    });
            }
            list.push({
                digest: item.digest,
                name: manifest.name ? String(manifest.name) : qsTr("Analysis"),
                version: manifest.version ? String(manifest.version) : "",
                ready: item.ready === true,
                users: users
            });
        }
        return list;
    }

    function chosen_digests(list, marks) {
        const out = [];
        for (let i = 0; i < list.length; ++i) {
            if (marks[list[i].digest] === true && list[i].users.length === 0)
                out.push(list[i].digest);
        }
        return out;
    }

    function toggle(digest) {
        const next = Object.assign({}, ticked);
        if (next[digest] === true)
            delete next[digest];
        else
            next[digest] = true;
        ticked = next;
    }

    function cameras_words(users) {
        if (users.length === 0)
            return qsTr("Not running");
        return users.map(u => u.name + (u.running ? qsTr(" · Running") : qsTr(" · Assigned"))).join(" / ");
    }

    // The device's cleanup plan in plain words (cameras.js removeProfile):
    // {title, removed: [names], kept: [lines], notes: [lines], can_delete}.
    function build_review(plan) {
        if (!plan || !plan.id)
            return null;
        const selected = plan.packages ? plan.packages : [];
        const blocked = plan.blocked ? plan.blocked : [];
        const blocked_digests = blocked.map(row => row && row.digest ? row.digest : "");
        const removed = [];
        for (let i = 0; i < selected.length; ++i) {
            if (blocked_digests.indexOf(selected[i]) < 0)
                removed.push(name_of(selected[i]));
        }
        const kept = [];
        for (let j = 0; j < blocked.length; ++j) {
            const row = blocked[j] ? blocked[j] : ({});
            const users = [];
            for (let k = 0; k < rows.length; ++k) {
                if (rows[k].digest === row.digest)
                    rows[k].users.forEach(u => users.push(u.name));
            }
            const reasons = (row.reasons ? row.reasons : []).map(reason => {
                if (reason === "previous")
                    return qsTr("This version is retained for rollback.");
                if (reason === "active")
                    return qsTr("This version is assigned to %1.").arg(users.length > 0 ? users.join(", ") : qsTr("a camera"));
                return String(reason).replace(/_/g, " ");
            });
            if (reasons.length === 0)
                reasons.push(qsTr("The device has protected this version."));
            kept.push(row.digest ? name_of(row.digest) + ": " + reasons.join(" ") : reasons.join(" "));
        }
        const notes = [];
        const references = plan.rollback_references ? plan.rollback_references.length : 0;
        if (blocked.length === 0 && references > 0)
            notes.push(references === 1 ? qsTr("After deletion, 1 camera can no longer roll back to this version.") : qsTr("After deletion, %1 cameras can no longer roll back to this version.").arg(references));
        const bytes = Number(plan.total_bytes);
        if (isFinite(bytes) && bytes > 0)
            notes.push(qsTr("This frees about %1 MB on the device.").arg((bytes / 1048576).toFixed(1)));
        const can_delete = blocked.length === 0 && removed.length > 0;
        if (!can_delete)
            notes.push(qsTr("Nothing is deleted. Untick the analyses that are kept and choose “Delete selected…” again."));
        return {
            title: can_delete ? (removed.length === 1 ? qsTr("Delete %1?").arg(removed[0]) : qsTr("Delete %1 saved analyses?").arg(removed.length)) : qsTr("These analyses are kept"),
            removed: removed,
            kept: kept,
            notes: notes,
            can_delete: can_delete
        };
    }

    function ask_plan() {
        if (locked || chosen.length === 0)
            return;
        result_text = "";
        result_error = false;
        phase = "planning";
        FrameLab.plan_cleanup(chosen);
        // plan_cleanup does nothing when the device is not connected or busy.
        if (!FrameLab.busy && phase === "planning")
            phase = "";
    }

    function confirm_delete() {
        if (phase !== "review" || !review || !review.can_delete || FrameLab.busy)
            return;
        phase = "deleting";
        FrameLab.execute_cleanup();
        if (!FrameLab.busy && phase === "deleting")
            phase = "";
    }

    Connections {
        target: FrameLab
        // `busy` changes with `message`; a finished request ends the current step.
        function onMessage_changed() {
            if (FrameLab.busy)
                return;
            if (page.phase === "planning") {
                if (FrameLab.cleanup_plan && FrameLab.cleanup_plan.id) {
                    page.phase = "review";
                } else {
                    page.phase = "";
                    page.result_error = true;
                    page.result_text = FrameLab.message;
                }
            } else if (page.phase === "deleting") {
                page.phase = "";
                page.ticked = ({});
                // ExtensionClient::execute_cleanup: "Cleanup finished. …" on success, otherwise
                // the device's refusal, shown in full.
                const done = FrameLab.message.indexOf("Cleanup finished") === 0;
                page.result_error = !done;
                page.result_text = done ? qsTr("The selected analyses were deleted.") : FrameLab.message;
            }
        }
        function onConnection_changed() {
            if (!FrameLab.connected) {
                page.phase = "";
                page.ticked = ({});
            }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 10

        Text {
            text: FrameLab.busy ? qsTr("The device is busy. This list can be changed when it is done.") : qsTr("Analyses saved on the device. Tick the ones you no longer need and choose “Delete selected…”. Nothing is deleted until you confirm.")
            font: AppFont.framelab_text
            color: Colour.text
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }

        Text {
            visible: page.rows.length === 0
            text: qsTr("No saved analyses are available.")
            font: AppFont.framelab_text
            color: Colour.framelab_subtle_text
            Layout.fillWidth: true
        }

        ListView {
            id: list
            visible: page.rows.length > 0
            clip: true
            spacing: 4
            model: page.rows
            boundsBehavior: Flickable.StopAtBounds
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 80

            ScrollBar.vertical: ScrollBar {}

            delegate: Rectangle {
                id: row

                required property var modelData
                readonly property bool on_camera: modelData.users.length > 0

                width: ListView.view ? ListView.view.width - 12 : 0
                height: row_column.implicitHeight + 12
                radius: 2
                color: Colour.framelab_card
                border.color: Colour.framelab_card_border
                border.width: 1

                RowLayout {
                    id: row_column
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.leftMargin: 8
                    anchors.rightMargin: 8
                    spacing: 10

                    CheckBox {
                        id: tick
                        checked: page.ticked[row.modelData.digest] === true && !row.on_camera
                        enabled: !row.on_camera && !page.locked
                        activeFocusOnTab: true
                        Accessible.name: qsTr("Select %1").arg(row.modelData.name)
                        Keys.onReturnPressed: tick.toggle_row()
                        Keys.onEnterPressed: tick.toggle_row()
                        onClicked: tick.toggle_row()

                        function toggle_row() {
                            page.toggle(row.modelData.digest);
                            tick.checked = Qt.binding(() => page.ticked[row.modelData.digest] === true && !row.on_camera);
                        }
                    }

                    ColumnLayout {
                        spacing: 2
                        Layout.fillWidth: true

                        Text {
                            text: row.modelData.name + (row.modelData.version !== "" ? "  ·  " + qsTr("version %1").arg(row.modelData.version) : "")
                            font: AppFont.framelab_button
                            color: Colour.text
                            elide: Text.ElideRight
                            Layout.fillWidth: true
                        }

                        Text {
                            text: (row.modelData.ready ? qsTr("Ready") : qsTr("Needs a test")) + "  ·  " + page.cameras_words(row.modelData.users)
                            font: AppFont.framelab_small
                            color: row.modelData.ready ? Colour.framelab_ok : Colour.framelab_subtle_text
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        Text {
                            visible: row.on_camera
                            text: qsTr("Stop it on %1 first").arg(row.modelData.users.map(u => u.name).join(", "))
                            font: AppFont.framelab_small
                            color: Colour.framelab_caution
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }
                    }
                }
            }
        }

        RowLayout {
            spacing: 8
            Layout.fillWidth: true

            FrameLabButton {
                text: qsTr("Delete selected…")
                enabled: !page.locked && page.chosen.length > 0
                onClicked: page.ask_plan()
            }

            Text {
                text: page.phase === "planning" ? qsTr("Asking the device what would be deleted…") : page.phase === "deleting" ? qsTr("Deleting…") : ""
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                Layout.fillWidth: true
            }
        }

        // The device's plan, in plain words.
        Rectangle {
            visible: page.review !== null
            color: Colour.framelab_card
            border.color: Colour.framelab_ready
            border.width: 1
            radius: 2
            Layout.fillWidth: true
            Layout.preferredHeight: review_column.implicitHeight + 24

            Keys.onEscapePressed: page.phase = ""

            ColumnLayout {
                id: review_column
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: 12
                spacing: 6

                Text {
                    text: page.review ? page.review.title : ""
                    font: AppFont.framelab_title
                    color: Colour.text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                Text {
                    visible: page.review !== null && page.review.removed.length > 0
                    text: page.review ? qsTr("Will be removed from the device: %1.").arg(page.review.removed.join(", ")) + " " + qsTr("Deleted analyses cannot be run again.") : ""
                    font: AppFont.framelab_text
                    color: Colour.text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                }

                Repeater {
                    model: page.review ? page.review.kept : []

                    delegate: Text {
                        required property var modelData
                        text: qsTr("Kept: %1").arg(modelData)
                        font: AppFont.framelab_text
                        color: Colour.text
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }
                }

                Repeater {
                    model: page.review ? page.review.notes : []

                    delegate: Text {
                        required property var modelData
                        text: modelData
                        font: AppFont.framelab_small
                        color: Colour.framelab_subtle_text
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }
                }

                RowLayout {
                    spacing: 8
                    Layout.fillWidth: true

                    FrameLabButton {
                        visible: page.review !== null && page.review.can_delete
                        primary: true
                        text: qsTr("Delete")
                        enabled: !FrameLab.busy
                        Layout.fillWidth: true
                        Keys.onEscapePressed: page.phase = ""
                        onClicked: page.confirm_delete()
                    }

                    FrameLabButton {
                        id: review_cancel
                        text: qsTr("Cancel")
                        Layout.fillWidth: true
                        Keys.onEscapePressed: page.phase = ""
                        onClicked: page.phase = ""
                    }
                }
            }

            // Focus starts on Cancel, so Enter never deletes by accident.
            onVisibleChanged: {
                if (visible)
                    review_cancel.forceActiveFocus(Qt.OtherFocusReason);
            }
        }

        // Result: the device's own words when something failed.
        FrameLabProblemCard {
            visible: page.result_text !== "" && page.result_error
            title: qsTr("That didn’t go through")
            message: page.result_text
            request: ""
            Layout.fillWidth: true
            Layout.preferredHeight: implicitHeight
        }

        Text {
            visible: page.result_text !== "" && !page.result_error
            text: page.result_text
            font: AppFont.framelab_text
            color: Colour.framelab_ok
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
        }
    }
}
