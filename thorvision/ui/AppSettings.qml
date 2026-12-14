pragma Singleton

import QtQuick

QtObject {
    readonly property string app_name: qsTr("ThorVision 1.4.0")

    readonly property bool xdaq_connected: Server.xdaq_connected
    readonly property int camera_count: CameraModel.rowCount
    readonly property bool camera_detected: xdaq_connected && camera_count > 0

    readonly property string doc: "https://kontex-neuro.github.io/ThorVisionUserManual/"
    readonly property string report_issue: "https://github.com/kontex-neuro/ThorVision/issues"

    property int selected_preview_index: 1
    property bool camera_settings_visible: true
    // FrameLab panel shown (only ever visible while FrameLab is connected).
    property bool framelab_visible: true

    // ------------------------------------------------------------ FrameLab tools window
    // FrameLabToolsDialog opens on this: 0 "Describe your task", 1 "Saved analyses",
    // 2 "Agent activity".
    signal framelab_tools_requested(int page)

    // ------------------------------------------------------------ FrameLab analysis area
    // The one place that holds the area being edited (FrameLabPanel shows the controls,
    // FrameLabAreaEditor in the camera's VideoPreview draws and edits).
    //
    // Shapes are kept in whole source pixels of the camera frame:
    //   {kind: "rectangle" | "square", left, top, w, h} or {kind: "circle", cx, cy, r}.
    // area_geometry() turns one into what FrameLabStore.set_region accepts
    // (DesktopStore::validate_region): fractions of the source frame.

    // stable_id of the camera being edited; empty when nothing is edited.
    property string area_edit_camera: ""
    // Source frame size [width, height] in pixels of the camera being edited.
    property var area_source: []
    // Shape as it was when editing started (null when there was none) and the current draft.
    property var area_initial: null
    property var area_draft: null
    // Shape used for the next drawing: "rectangle", "square" or "circle".
    property string area_tool: "rectangle"
    // Why the saved area could not be loaded into the editor ("" when it could).
    property string area_note: ""
    // Message from FrameLabStore.set_region when saving failed.
    property string area_error: ""
    // What waits for the answer to "Discard changes?": "" (nothing asked), "cancel", "hide"
    // or "select:<stable_id>".
    property string area_leave_action: ""

    readonly property bool area_editing: area_edit_camera !== ""
    readonly property bool area_dirty: area_editing && JSON.stringify(area_draft) !== JSON.stringify(area_initial)

    // "1920x1080 @ 30FPS" (CameraItem.cap) -> [1920, 1080]; [] when unknown.
    function area_source_of(cap) {
        const found = /^\s*(\d+)\s*x\s*(\d+)/.exec(cap ? String(cap) : "");
        if (!found)
            return [];
        const w = parseInt(found[1], 10);
        const h = parseInt(found[2], 10);
        return w >= 1 && h >= 1 && w <= 65535 && h <= 65535 ? [w, h] : [];
    }

    // Shape -> geometry for FrameLabStore.set_region; null when there is no shape.
    function area_geometry(shape, source) {
        if (!shape || !source || source.length !== 2)
            return null;
        const w = source[0];
        const h = source[1];
        if (shape.kind === "circle")
            return {
                kind: "circle",
                source: [w, h],
                center: [shape.cx / w, shape.cy / h],
                radiusX: shape.r / w,
                radiusY: shape.r / h
            };
        const l = shape.left / w;
        const r = (shape.left + shape.w) / w;
        const t = shape.top / h;
        const b = (shape.top + shape.h) / h;
        return {
            kind: "polygon",
            source: [w, h],
            points: [[l, t], [r, t], [r, b], [l, b]]
        };
    }

    // Saved geometry -> shape in pixels of `source`. Returns {shape, note}: shape is null when
    // there is no area, or when the editor cannot change it (note says why).
    function area_shape_of(geometry, source) {
        if (!geometry || !geometry.kind || !source || source.length !== 2)
            return { shape: null, note: "" };
        const w = source[0];
        const h = source[1];
        const saved = geometry.source;
        // regions.js sameAspect
        if (!saved || saved.length !== 2 || saved[0] * h !== saved[1] * w)
            return { shape: null, note: qsTr("The source aspect ratio changed. Draw an area for this frame.") };
        if (geometry.kind === "circle") {
            const cx = Math.round(geometry.center[0] * w);
            const cy = Math.round(geometry.center[1] * h);
            const r = Math.min(Math.round(geometry.radiusX * w), cx, w - cx, cy, h - cy);
            return r > 0 ? { shape: { kind: "circle", cx: cx, cy: cy, r: r }, note: "" } : { shape: null, note: "" };
        }
        // Only a four-corner box can be edited here (regions.js squareBounds, for any box).
        const points = geometry.points || [];
        const other = { shape: null, note: qsTr("The saved area has a shape this editor cannot change. Draw a new area to replace it.") };
        if (points.length !== 4)
            return other;
        const xs = points.map(p => Math.round(p[0] * w));
        const ys = points.map(p => Math.round(p[1] * h));
        const left = Math.min.apply(null, xs);
        const right = Math.max.apply(null, xs);
        const top = Math.min.apply(null, ys);
        const bottom = Math.max.apply(null, ys);
        if (right <= left || bottom <= top)
            return other;
        const corners = [];
        for (let i = 0; i < 4; ++i) {
            if ((xs[i] !== left && xs[i] !== right) || (ys[i] !== top && ys[i] !== bottom))
                return other;
            corners.push(xs[i] + "," + ys[i]);
            // Neighbouring corners share one side: exactly one coordinate changes.
            const j = (i + 1) % 4;
            const sx = Math.round(points[j][0] * w) !== xs[i];
            const sy = Math.round(points[j][1] * h) !== ys[i];
            if (sx === sy)
                return other;
        }
        if (new Set(corners).size !== 4)
            return other;
        const side_w = right - left;
        const side_h = bottom - top;
        return {
            shape: { kind: side_w === side_h ? "square" : "rectangle", left: left, top: top, w: side_w, h: side_h },
            note: ""
        };
    }

    // Starts editing `camera`. `source` is [width, height]; `saved` is FrameLabStore.region().
    function area_start(camera, source, saved) {
        const loaded = area_shape_of(saved, source);
        area_source = source;
        area_initial = loaded.shape;
        area_draft = loaded.shape;
        area_note = loaded.note;
        area_tool = loaded.shape ? loaded.shape.kind : "rectangle";
        area_error = "";
        area_leave_action = "";
        area_edit_camera = camera;
    }

    function area_end() {
        area_edit_camera = "";
        area_leave_action = "";
        area_error = "";
        area_note = "";
        area_draft = null;
        area_initial = null;
        area_source = [];
    }

    // Leaving the editor: ends it at once when nothing changed and returns true; with unsaved
    // changes it asks "Discard changes?" (FrameLabPanel) and returns false.
    function area_request_leave(action) {
        if (!area_editing)
            return true;
        if (!area_dirty) {
            area_end();
            return true;
        }
        area_leave_action = action;
        return false;
    }
}
