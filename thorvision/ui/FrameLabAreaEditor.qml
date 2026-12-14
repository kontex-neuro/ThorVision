import QtQuick

import App.Theme 0.1

// FrameLab analysis area over one camera's video tile.
//
// Not editing: the saved area is drawn as a thin outline. Editing (AppSettings.area_edit_camera
// is this camera): the draft from AppSettings is drawn with handles and can be drawn, moved
// and resized with the mouse or the keyboard. Drawing rules and limits follow
// framelab/agent-bridge/control-ui/regions.js: whole source pixels, the shape always stays
// inside the picture, a press strictly inside the shape moves it, anywhere else draws a new one.
//
// The video is aspect-fit inside the tile, so every coordinate is relative to the displayed
// picture rectangle (pic_*), not to this item.
Item {
    id: editor

    // Camera stable_id and its source frame size [width, height] in pixels ([] when unknown).
    property string camera: ""
    property var source_size: []
    // FrameLabStore.region(camera); {} when none is saved.
    property var saved: ({})

    readonly property bool editing: camera !== "" && AppSettings.area_edit_camera === camera
    readonly property bool has_saved: !!saved && saved.kind !== undefined

    // Source size: while editing the one editing started with, else the camera's current
    // format, else the saved area's own source.
    readonly property var used_source: {
        if (editing && AppSettings.area_source.length === 2)
            return AppSettings.area_source;
        if (source_size && source_size.length === 2)
            return source_size;
        return has_saved && saved.source && saved.source.length === 2 ? saved.source : [0, 0];
    }
    readonly property real src_w: used_source[0]
    readonly property real src_h: used_source[1]
    // Displayed picture rectangle and item pixels per source pixel.
    readonly property real zoom: src_w > 0 && src_h > 0 ? Math.min(width / src_w, height / src_h) : 0
    readonly property real pic_w: src_w * zoom
    readonly property real pic_h: src_h * zoom
    readonly property real pic_x: (width - pic_w) / 2
    readonly property real pic_y: (height - pic_h) / 2

    // Shape shown while editing: the gesture in progress, else the draft.
    property var pending: null
    readonly property var shown: pending ? pending : AppSettings.area_draft

    // Current gesture: {mode: "draw" | "move" | "resize", anchor: [x, y], tool, from: [x, y], shape}.
    property var gesture: null

    // Zoom of the view this editor sits in; handles keep their size on screen.
    property real view_scale: 1
    readonly property real handle_size: 8 / view_scale

    activeFocusOnTab: editing
    Accessible.role: Accessible.Graphic
    Accessible.name: qsTr("Area of interest editor")
    Accessible.description: qsTr("Arrow keys move the area. Hold Ctrl to move ten pixels. Shift with an arrow key changes its size. Press Enter to place an area when there is none.")

    onEditingChanged: {
        pending = null;
        gesture = null;
        if (editing)
            forceActiveFocus(Qt.OtherFocusReason);
    }

    // ---------------------------------------------------------------- geometry (source pixels)

    function clamp(value, low, high) {
        return Math.min(high, Math.max(low, value));
    }

    function box(kind, left, top, w, h) {
        return { kind: kind, left: left, top: top, w: w, h: h };
    }

    function round_shape(cx, cy, r) {
        return { kind: "circle", cx: cx, cy: cy, r: r };
    }

    // regions.js circleAround: grows from the center to the pointer, limited to stay inside.
    function circle_around(center, edge) {
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        const r = Math.min(Math.round(Math.hypot(edge[0] - center[0], edge[1] - center[1])), center[0], W - center[0], center[1], H - center[1]);
        return r > 0 ? round_shape(center[0], center[1], r) : null;
    }

    // regions.js shapeBetween.
    function shape_between(start, end, tool) {
        if (tool === "circle")
            return circle_around(start, end);
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        const sx = start[0];
        const sy = start[1];
        const dx = end[0] - sx;
        const dy = end[1] - sy;
        if (tool === "rectangle") {
            if (!dx || !dy)
                return null;
            return box("rectangle", Math.min(sx, end[0]), Math.min(sy, end[1]), Math.abs(dx), Math.abs(dy));
        }
        const leftward = dx < 0 || (dx === 0 && sx === W);
        const upward = dy < 0 || (dy === 0 && sy === H);
        const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), leftward ? sx : W - sx, upward ? sy : H - sy);
        return side > 0 ? box("square", leftward ? sx - side : sx, upward ? sy - side : sy, side, side) : null;
    }

    // regions.js contains: strictly inside, so a press on the outline starts a new drawing.
    function inside_shape(shape, p) {
        if (!shape)
            return false;
        if (shape.kind === "circle") {
            const dx = p[0] - shape.cx;
            const dy = p[1] - shape.cy;
            return dx * dx + dy * dy < shape.r * shape.r;
        }
        return p[0] > shape.left && p[0] < shape.left + shape.w && p[1] > shape.top && p[1] < shape.top + shape.h;
    }

    // regions.js moved: translate by whole pixels, stopping at the picture edge.
    function moved(shape, dx, dy) {
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        if (shape.kind === "circle")
            return round_shape(clamp(shape.cx + dx, shape.r, W - shape.r), clamp(shape.cy + dy, shape.r, H - shape.r), shape.r);
        return box(shape.kind, clamp(shape.left + dx, 0, W - shape.w), clamp(shape.top + dy, 0, H - shape.h), shape.w, shape.h);
    }

    // Keyboard resize: Right/Down grow, Left/Up shrink (a circle grows with Right/Up); at least
    // one pixel, never outside the picture.
    function resized(shape, dx, dy) {
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        if (shape.kind === "circle") {
            const grow = dx > 0 || dy < 0 ? Math.abs(dx + dy) : -Math.abs(dx + dy);
            const limit = Math.min(shape.cx, W - shape.cx, shape.cy, H - shape.cy);
            return round_shape(shape.cx, shape.cy, clamp(shape.r + grow, 1, limit));
        }
        if (shape.kind === "square") {
            const step = dx !== 0 ? dx : dy;
            const side = clamp(shape.w + step, 1, Math.min(W - shape.left, H - shape.top));
            return box("square", shape.left, shape.top, side, side);
        }
        return box("rectangle", shape.left, shape.top, clamp(shape.w + dx, 1, W - shape.left), clamp(shape.h + dy, 1, H - shape.top));
    }

    // A centred shape for the keyboard when there is none yet.
    function initial_shape(tool) {
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        if (tool === "circle") {
            const r = Math.max(1, Math.round(Math.min(W, H) / 4));
            return round_shape(Math.round(W / 2), Math.round(H / 2), r);
        }
        if (tool === "square") {
            const side = Math.max(1, Math.round(Math.min(W, H) / 2));
            return box("square", Math.round((W - side) / 2), Math.round((H - side) / 2), side, side);
        }
        const w = Math.max(1, Math.round(W / 2));
        const h = Math.max(1, Math.round(H / 2));
        return box("rectangle", Math.round((W - w) / 2), Math.round((H - h) / 2), w, h);
    }

    // Handles in source pixels: {at: [x, y], fixed: [x, y]} (fixed = opposite corner, or the
    // circle's center).
    function handles(shape) {
        if (!shape)
            return [];
        if (shape.kind === "circle") {
            const c = [shape.cx, shape.cy];
            return [{ at: [shape.cx + shape.r, shape.cy], fixed: c }, { at: [shape.cx - shape.r, shape.cy], fixed: c }, { at: [shape.cx, shape.cy + shape.r], fixed: c }, { at: [shape.cx, shape.cy - shape.r], fixed: c }];
        }
        const l = shape.left;
        const t = shape.top;
        const r = shape.left + shape.w;
        const b = shape.top + shape.h;
        return [{ at: [l, t], fixed: [r, b] }, { at: [r, t], fixed: [l, b] }, { at: [r, b], fixed: [l, t] }, { at: [l, b], fixed: [r, t] }];
    }

    // ---------------------------------------------------------------- item <-> source pixels

    function to_source(mx, my) {
        const W = AppSettings.area_source[0];
        const H = AppSettings.area_source[1];
        return [Math.round(clamp((mx - pic_x) / zoom, 0, W)), Math.round(clamp((my - pic_y) / zoom, 0, H))];
    }

    function handle_at(mx, my, shape) {
        const list = handles(shape);
        const reach = handle_size;
        for (let i = 0; i < list.length; ++i) {
            const hx = pic_x + list[i].at[0] * zoom;
            const hy = pic_y + list[i].at[1] * zoom;
            if (Math.abs(mx - hx) <= reach && Math.abs(my - hy) <= reach)
                return list[i];
        }
        return null;
    }

    // ---------------------------------------------------------------- mouse

    function press(mx, my) {
        if (!editing || zoom <= 0 || AppSettings.area_leave_action !== "")
            return;
        AppSettings.area_error = "";
        const p = to_source(mx, my);
        const draft = AppSettings.area_draft;
        const handle = handle_at(mx, my, draft);
        if (handle)
            gesture = { mode: "resize", anchor: handle.fixed, tool: draft.kind, from: p, shape: draft };
        else if (inside_shape(draft, p))
            gesture = { mode: "move", anchor: p, tool: draft.kind, from: p, shape: draft };
        else
            gesture = { mode: "draw", anchor: p, tool: AppSettings.area_tool, from: p, shape: draft };
        follow(p);
    }

    function follow(p) {
        if (!gesture)
            return;
        if (gesture.mode === "move")
            pending = moved(gesture.shape, p[0] - gesture.from[0], p[1] - gesture.from[1]);
        else if (gesture.mode === "resize" && gesture.tool === "circle")
            pending = circle_around(gesture.anchor, p);
        else
            pending = shape_between(gesture.anchor, p, gesture.tool);
    }

    function release() {
        if (!gesture)
            return;
        // A gesture that encloses nothing keeps the shape there was (regions.js finish).
        if (pending)
            AppSettings.area_draft = pending;
        pending = null;
        gesture = null;
    }

    function abandon() {
        pending = null;
        gesture = null;
    }

    // ---------------------------------------------------------------- keyboard

    // Arrows move by one source pixel, Ctrl+arrows by ten (regions.js steps); with Shift they
    // change the size instead.
    Keys.onPressed: event => {
        if (!editing)
            return;
        if (event.key === Qt.Key_Escape) {
            event.accepted = true;
            if (gesture) {
                abandon();
                return;
            }
            AppSettings.area_request_leave("cancel");
            return;
        }
        if (gesture || AppSettings.area_leave_action !== "")
            return;
        let dx = 0;
        let dy = 0;
        if (event.key === Qt.Key_Left)
            dx = -1;
        else if (event.key === Qt.Key_Right)
            dx = 1;
        else if (event.key === Qt.Key_Up)
            dy = -1;
        else if (event.key === Qt.Key_Down)
            dy = 1;
        else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Space) {
            if (!AppSettings.area_draft && AppSettings.area_source.length === 2) {
                AppSettings.area_draft = initial_shape(AppSettings.area_tool);
                AppSettings.area_error = "";
            }
            event.accepted = true;
            return;
        } else {
            return;
        }
        event.accepted = true;
        const draft = AppSettings.area_draft;
        if (!draft)
            return;
        const step = (event.modifiers & Qt.ControlModifier) ? 10 : 1;
        AppSettings.area_error = "";
        if (event.modifiers & Qt.ShiftModifier)
            AppSettings.area_draft = resized(draft, dx * step, dy * step);
        else
            AppSettings.area_draft = moved(draft, dx * step, dy * step);
    }

    // ---------------------------------------------------------------- saved outline

    Canvas {
        id: outline
        anchors.fill: parent
        visible: !editor.editing && editor.has_saved && editor.zoom > 0

        onPaint: {
            const ctx = getContext("2d");
            ctx.reset();
            const g = editor.saved;
            if (!visible || !g || !g.kind)
                return;
            ctx.strokeStyle = String(Colour.framelab_area);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            if (g.kind === "circle") {
                const cx = editor.pic_x + g.center[0] * editor.pic_w;
                const cy = editor.pic_y + g.center[1] * editor.pic_h;
                ctx.arc(cx, cy, g.radiusX * editor.pic_w, 0, 2 * Math.PI, false);
            } else {
                const points = g.points || [];
                for (let i = 0; i < points.length; ++i) {
                    const px = editor.pic_x + points[i][0] * editor.pic_w;
                    const py = editor.pic_y + points[i][1] * editor.pic_h;
                    if (i === 0)
                        ctx.moveTo(px, py);
                    else
                        ctx.lineTo(px, py);
                }
                ctx.closePath();
            }
            ctx.stroke();
        }

        onVisibleChanged: requestPaint()
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()

        Connections {
            target: editor
            function onSavedChanged() {
                outline.requestPaint();
            }
            function onZoomChanged() {
                outline.requestPaint();
            }
        }
    }

    // ---------------------------------------------------------------- editing

    // Frame around the picture while editing; the focus ring when the editor has focus.
    Rectangle {
        visible: editor.editing
        x: editor.pic_x
        y: editor.pic_y
        width: editor.pic_w
        height: editor.pic_h
        color: "transparent"
        border.color: editor.activeFocus ? Colour.framelab_focus : Colour.framelab_card_border
        border.width: editor.activeFocus ? 2 : 1
    }

    // The draft (or the gesture in progress).
    Rectangle {
        id: shape_item
        readonly property var s: editor.shown
        readonly property bool round: !!s && s.kind === "circle"
        visible: editor.editing && !!s
        x: !s ? 0 : editor.pic_x + (round ? s.cx - s.r : s.left) * editor.zoom
        y: !s ? 0 : editor.pic_y + (round ? s.cy - s.r : s.top) * editor.zoom
        width: !s ? 0 : (round ? 2 * s.r : s.w) * editor.zoom
        height: !s ? 0 : (round ? 2 * s.r : s.h) * editor.zoom
        radius: round ? width / 2 : 0
        color: Colour.framelab_area_fill
        border.color: Colour.framelab_area
        border.width: 2
    }

    Repeater {
        model: editor.editing && !editor.pending ? editor.handles(AppSettings.area_draft) : []

        delegate: Rectangle {
            required property var modelData
            x: editor.pic_x + modelData.at[0] * editor.zoom - width / 2
            y: editor.pic_y + modelData.at[1] * editor.zoom - height / 2
            width: editor.handle_size
            height: editor.handle_size
            color: Colour.framelab_area
            border.color: Colour.video
            border.width: 1
        }
    }

    MouseArea {
        anchors.fill: parent
        enabled: editor.editing
        hoverEnabled: editor.editing
        acceptedButtons: Qt.LeftButton
        preventStealing: true
        cursorShape: {
            if (!editor.editing)
                return Qt.ArrowCursor;
            if (editor.gesture)
                return editor.gesture.mode === "move" ? Qt.ClosedHandCursor : Qt.CrossCursor;
            if (editor.handle_at(mouseX, mouseY, AppSettings.area_draft))
                return Qt.SizeAllCursor;
            if (editor.zoom > 0 && editor.inside_shape(AppSettings.area_draft, editor.to_source(mouseX, mouseY)))
                return Qt.OpenHandCursor;
            return Qt.CrossCursor;
        }

        onPressed: mouse => {
            editor.forceActiveFocus(Qt.MouseFocusReason);
            editor.press(mouse.x, mouse.y);
        }
        onPositionChanged: mouse => {
            if (pressed && editor.gesture)
                editor.follow(editor.to_source(mouse.x, mouse.y));
        }
        onReleased: mouse => {
            if (editor.gesture)
                editor.follow(editor.to_source(mouse.x, mouse.y));
            editor.release();
        }
        onCanceled: editor.abandon()
    }
}
