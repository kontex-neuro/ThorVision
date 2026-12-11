/* Draw in original camera pixels; persist normalized polygons and circles. */
'use strict';
const FrameLabRegions = (() => {
  const byId = id => document.getElementById('region-' + id);
  const clamp = (value, maximum) => Math.min(maximum, Math.max(0, value));
  const sameAspect = (a, b) => !!a && !!b && a[0] * b[1] === a[1] * b[0];

  function pixelBox(x, y, width, height, source) {
    const [w, h] = source, l = x / w, r = (x + width) / w, t = y / h, b = (y + height) / h;
    return { kind: 'polygon', source, points: [[l, t], [r, t], [r, b], [l, b]] };
  }
  // A circle grows from its center to the pointer, limited so that it stays inside the image.
  function circleAround(center, edge, source) {
    const [w, h] = source, [x, y] = center;
    const radius = Math.min(Math.round(Math.hypot(edge[0] - x, edge[1] - y)), x, w - x, y, h - y);
    return radius > 0 ? { kind: 'circle', source, center: [x / w, y / h], radiusX: radius / w, radiusY: radius / h } : null;
  }
  function shapeBetween(start, end, source, tool) {
    if (tool === 'circle') return circleAround(start, end, source);
    const [w, h] = source, [x, y] = start, dx = end[0] - x, dy = end[1] - y;
    if (tool === 'rectangle') {
      if (!dx || !dy) return null;
      return pixelBox(Math.min(x, end[0]), Math.min(y, end[1]), Math.abs(dx), Math.abs(dy), source);
    }
    const left = dx < 0 || dx === 0 && x === w, up = dy < 0 || dy === 0 && y === h;
    const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), left ? x : w - x, up ? y : h - y);
    return side > 0 ? pixelBox(left ? x - side : x, up ? y - side : y, side, side, source) : null;
  }
  // Existing arbitrary polygons must never be mistaken for squares just because their bounding box is square.
  function squareBounds(shape) {
    if (shape?.kind !== 'polygon' || shape.points.length !== 4) return null;
    const [w, h] = shape.source, xs = shape.points.map(p => p[0] * w), ys = shape.points.map(p => p[1] * h);
    const x = Math.min(...xs), y = Math.min(...ys), side = Math.max(...xs) - x;
    if (side <= 0 || Math.abs(Math.max(...ys) - y - side) > 1e-6) return null;
    const bits = (value, low) => Math.abs(value - low) < 1e-6 ? 0 : Math.abs(value - low - side) < 1e-6 ? 1 : -1;
    const corners = xs.map((v, i) => [bits(v, x), bits(ys[i], y)]);
    if (corners.some(([a,b], i) => {
      const [c,d] = corners[(i + 1) % 4];
      return a < 0 || b < 0 || Math.abs(a - c) + Math.abs(b - d) !== 1;
    }) || new Set(corners.map(p => p.join(','))).size !== 4) return null;
    return { x, y, side };
  }
  function refitSquare(shape, source) {
    const bounds = squareBounds(shape);
    if (!bounds) return null;
    const [w, h] = source, [ow, oh] = shape.source;
    const side = Math.max(1, Math.round(bounds.side / Math.min(ow, oh) * Math.min(w, h)));
    const x = clamp(Math.round((bounds.x + bounds.side / 2) / ow * w - side / 2), w - side);
    const y = clamp(Math.round((bounds.y + bounds.side / 2) / oh * h - side / 2), h - side);
    return pixelBox(x, y, side, side, source);
  }

  // Source-pixel geometry. Snapping keeps whole-pixel shapes on whole pixels while they move.
  const snap = value => Math.abs(value - Math.round(value)) < 1e-6 ? Math.round(value) : value;
  function pixels(shape, source) {
    const [w, h] = source;
    if (shape.kind === 'circle') return { center: [snap(shape.center[0] * w), snap(shape.center[1] * h)],
      rx: snap(shape.radiusX * w), ry: snap(shape.radiusY * h) };
    return { points: shape.points.map(([x, y]) => [snap(x * w), snap(y * h)]) };
  }
  // Strictly inside: a press on the outline starts a new drawing instead of moving the area.
  function contains(shape, [x, y], source) {
    if (!shape) return false;
    const g = pixels(shape, source);
    if (shape.kind === 'circle') {
      const dx = (x - g.center[0]) / g.rx, dy = (y - g.center[1]) / g.ry;
      return dx * dx + dy * dy < 1 - 1e-9;
    }
    let inside = false;
    for (let i = 0, j = g.points.length - 1; i < g.points.length; j = i++) {
      const [ax, ay] = g.points[j], [bx, by] = g.points[i];
      if (Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 1e-9 && Math.min(ax, bx) <= x && x <= Math.max(ax, bx) &&
        Math.min(ay, by) <= y && y <= Math.max(ay, by)) return false;
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
    }
    return inside;
  }
  // Translate by whole source pixels, stopping at the image edge. Size and shape never change.
  function moved(shape, dx, dy, source) {
    if (!dx && !dy) return shape;
    const [w, h] = source, g = pixels(shape, source);
    const fit = (delta, low, high, size) => Math.min(Math.max(delta, -low), size - high);
    if (shape.kind === 'circle') {
      const [cx, cy] = g.center;
      const x = cx + fit(dx, cx - g.rx, cx + g.rx, w), y = cy + fit(dy, cy - g.ry, cy + g.ry, h);
      return { ...shape, center: [clamp(x / w, 1), clamp(y / h, 1)] };
    }
    const xs = g.points.map(p => p[0]), ys = g.points.map(p => p[1]);
    const mx = fit(dx, Math.min(...xs), Math.max(...xs), w), my = fit(dy, Math.min(...ys), Math.max(...ys), h);
    return { ...shape, points: g.points.map(([x, y]) => [clamp((x + mx) / w, 1), clamp((y + my) / h, 1)]) };
  }

  function paint(ctx, width, height, shape, unit = 1) {
    if (!shape) return;
    ctx.save(); ctx.beginPath();
    ctx.strokeStyle = '#68eabd'; ctx.fillStyle = 'rgba(32,181,135,.18)'; ctx.lineWidth = 2 * unit;
    if (shape.kind === 'circle') {
      ctx.ellipse(shape.center[0] * width, shape.center[1] * height, shape.radiusX * width, shape.radiusY * height, 0, 0, Math.PI * 2);
    } else {
      shape.points.forEach(([x,y], i) => i ? ctx.lineTo(x * width, y * height) : ctx.moveTo(x * width, y * height));
      ctx.closePath();
    }
    ctx.fill(); ctx.stroke(); ctx.restore();
  }
  function overlay(width, height, region) {
    const canvas = document.createElement('canvas');
    canvas.className = 'region-outline'; canvas.width = width; canvas.height = height;
    canvas.setAttribute('aria-hidden', 'true'); paint(canvas.getContext('2d'), width, height, region);
    return canvas;
  }

  function cropBounds(shape) {
    if (!shape) return null;
    let left, right, top, bottom;
    if (shape.kind === 'circle') {
      if (!Array.isArray(shape.center) || !(shape.radiusX > 0 && shape.radiusY > 0)) return null;
      const [x, y] = shape.center;
      left = x - shape.radiusX; right = x + shape.radiusX;
      top = y - shape.radiusY; bottom = y + shape.radiusY;
    } else if (shape.kind === 'polygon' && Array.isArray(shape.points) && shape.points.length >= 3) {
      const xs = shape.points.map(p => p?.[0]), ys = shape.points.map(p => p?.[1]);
      left = Math.min(...xs); right = Math.max(...xs); top = Math.min(...ys); bottom = Math.max(...ys);
    } else return null;
    if (![left, right, top, bottom].every(Number.isFinite)) return null;
    left = clamp(left, 1); right = clamp(right, 1); top = clamp(top, 1); bottom = clamp(bottom, 1);
    return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null;
  }

  // Only the existing <img> receives new JPEGs. CSS fits the clipping window to the stage,
  // so changing tile size or focus needs neither layout measurements nor another decode.
  function zoomView(img, region, bounds, width, height) {
    const stage = document.createElement('div'), crop = document.createElement('div');
    stage.className = 'area-zoom-stage'; crop.className = 'area-zoom-window';
    const ratio = bounds.width * width / (bounds.height * height);
    crop.style.width = 'min(100cqw, ' + (100 * ratio) + 'cqh)';
    crop.style.height = 'min(100cqh, ' + (100 / ratio) + 'cqw)';
    img.style.width = (100 / bounds.width) + '%'; img.style.height = (100 / bounds.height) + '%';
    img.style.left = (-100 * bounds.left / bounds.width) + '%'; img.style.top = (-100 * bounds.top / bounds.height) + '%';

    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'area-zoom-outline');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('viewBox', [bounds.left, bounds.top, bounds.width, bounds.height].join(' '));
    const outline = document.createElementNS(ns, region.kind === 'circle' ? 'ellipse' : 'polygon');
    if (region.kind === 'circle') {
      const [cx, cy] = region.center;
      for (const [name, value] of Object.entries({ cx, cy, rx: region.radiusX, ry: region.radiusY })) outline.setAttribute(name, value);
    } else outline.setAttribute('points', region.points.map(p => p.join(',')).join(' '));
    outline.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(outline); crop.append(img, svg); stage.append(crop);
    return stage;
  }

  let updateEditor;
  async function open({ name, preview, frame, region, save, focus, unavailable }) {
    const dialog = byId('editor'), canvas = byId('canvas');
    if (dialog.open || !frame) return;
    const ctx = canvas.getContext('2d'), source = frame.source;
    const mismatched = !!region && !sameAspect(region.source, source);
    const initial = mismatched ? refitSquare(region, source) : region ?? null;
    let draft = initial, removed = false, saving = false, discard = false, bitmap, closed = false;
    let anchor, moving, pointer, cursor = source.map(n => Math.round(n / 2)), keyboard = false, reason = unavailable();
    const changed = () => removed || JSON.stringify(draft) !== JSON.stringify(initial);
    let tool = region?.kind === 'circle' ? 'circle' : squareBounds(region) ? 'square' : 'rectangle', gestureTool;
    const pending = () => anchor && shapeBetween(anchor, cursor, source, gestureTool);
    const startGesture = point => { anchor = point; gestureTool = tool; };
    const tools = { rectangle: byId('rectangle'), square: byId('square'), circle: byId('circle') };
    function chooseTool(next) {
      tool = next;
      for (const [name, button] of Object.entries(tools)) button.setAttribute('aria-pressed', String(name === next));
    }
    for (const name of Object.keys(tools)) tools[name].onclick = () => chooseTool(name);
    chooseTool(tool);
    byId('title').textContent = 'Area · ' + name + ' · ' + source.join(' × ');
    byId('still-time').textContent = 'Still frame received on this PC at ' + new Date(frame.shownAt).toLocaleTimeString() + '.';
    byId('discard-question').textContent = 'Discard changes to ' + preview + '’s area?';
    byId('format-warning').hidden = !mismatched;
    byId('format-warning').textContent = initial ? 'The source aspect ratio changed. Check the area before saving it for the new frame.'
      : 'The source aspect ratio changed. Draw an area for this frame.';
    byId('error').textContent = '';
    function draw() {
      const candidate = pending();
      for (const button of Object.values(tools)) button.disabled = saving || discard;
      byId('clear').hidden = !region && !draft;
      byId('clear').disabled = saving || removed || discard;
      byId('availability').textContent = reason;
      byId('discard-bar').hidden = !discard; byId('save-bar').hidden = discard;
      byId('confirm').disabled = saving || !!reason || discard || !bitmap || !!anchor || !!moving ||
        (!removed && (!draft || (!changed() && !mismatched)));
      byId('confirm').className = removed ? 'danger' : 'primary';
      byId('confirm').textContent = saving ? 'Saving…' : removed ? 'Remove area' : 'Save area';
      byId('cancel').disabled = saving;
      const circle = (anchor ? gestureTool : tool) === 'circle';
      byId('hint').textContent = !bitmap ? 'Loading the captured frame…'
        : removed ? 'Save the removal or draw a new area.'
        : anchor && keyboard ? (circle ? 'Move to the edge of the circle and press Enter.' : 'Move to the opposite corner and press Enter.')
        : draft ? (region && !changed() && !mismatched ? 'Current saved area. ' : '') + 'Drag the area to move it, or drag outside it to draw a new one.'
        : circle ? 'Drag from the center outward.' : 'Drag from one corner to the opposite corner.';
      if (!bitmap) return;
      ctx.drawImage(bitmap, 0, 0);
      const unit = canvas.width / (canvas.getBoundingClientRect().width || canvas.width);
      paint(ctx, canvas.width, canvas.height, candidate || draft, unit);
      if (keyboard || anchor) {
        const point = keyboard ? cursor : anchor;
        const x = point[0] / source[0] * canvas.width, y = point[1] / source[1] * canvas.height, s = 8 * unit;
        ctx.strokeStyle = '#fff'; ctx.lineWidth = unit; ctx.beginPath();
        ctx.moveTo(x-s, y); ctx.lineTo(x+s, y); ctx.moveTo(x, y-s); ctx.lineTo(x, y+s); ctx.stroke();
      }
    }
    function at(e) {
      const rect = canvas.getBoundingClientRect();
      return [Math.round(clamp((e.clientX - rect.left) / rect.width, 1) * source[0]),
        Math.round(clamp((e.clientY - rect.top) / rect.height, 1) * source[1])];
    }
    function finish() {
      const selected = pending();
      if (selected) { draft = selected; removed = false; }
      anchor = undefined; pointer = undefined; draw();
    }
    const follow = () => { draft = moved(moving.shape, cursor[0] - moving.from[0], cursor[1] - moving.from[1], source); };
    canvas.onpointerdown = e => {
      if (!bitmap || saving || reason || discard || pointer !== undefined || e.button !== 0) return;
      keyboard = false; cursor = at(e); pointer = e.pointerId;
      if (contains(draft, cursor, source)) moving = { from: cursor, shape: draft }; else startGesture(cursor);
      byId('error').textContent = ''; canvas.setPointerCapture(pointer); draw();
    };
    canvas.onpointermove = e => {
      if (pointer === e.pointerId) { cursor = at(e); if (moving) follow(); draw(); }
      else if (pointer === undefined) canvas.style.cursor = !reason && contains(draft, at(e), source) ? 'move' : 'crosshair';
    };
    canvas.onpointerup = e => {
      if (pointer !== e.pointerId) return;
      cursor = at(e);
      if (!moving) return finish();
      follow(); moving = undefined; pointer = undefined; draw();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = e => {
      if (pointer !== e.pointerId) return;
      if (moving) draft = moving.shape;
      anchor = undefined; moving = undefined; pointer = undefined; draw();
    };
    canvas.onfocus = () => { keyboard = true; draw(); };
    canvas.onblur = () => { keyboard = false; draw(); };
    canvas.onkeydown = e => {
      if (!bitmap || saving || reason || discard || pointer !== undefined) return;
      const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const delta = steps[e.key];
      if (delta) cursor = cursor.map((v, i) => clamp(v + delta[i] * (e.shiftKey ? 10 : 1), source[i]));
      else if (e.key === 'Enter' || e.key === ' ') {
        if (!anchor) startGesture([...cursor]); else if (pending()) finish();
      } else return;
      e.preventDefault(); keyboard = true; draw();
    };
    byId('clear').onclick = () => { draft = null; removed = !!region; anchor = undefined; pointer = undefined; draw(); };
    const cancel = () => {
      if (saving) return;
      if (!changed() && !pending()) { dialog.close(); return; }
      discard = !discard; draw(); byId(discard ? 'keep' : 'cancel').focus();
    };
    byId('cancel').onclick = cancel;
    byId('keep').onclick = () => { discard = false; draw(); canvas.focus(); };
    byId('discard').onclick = () => dialog.close();
    dialog.oncancel = e => { e.preventDefault(); cancel(); };
    updateEditor = () => { const next = unavailable(); if (next !== reason) { reason = next; draw(); } };
    byId('confirm').onclick = async () => {
      updateEditor(); if (saving || byId('confirm').disabled) return;
      saving = true; draw();
      try { await save(removed ? null : draft); dialog.close(); }
      catch (error) { byId('error').textContent = error.message || 'Unable to save the area.'; }
      finally { saving = false; if (dialog.open) draw(); }
    };
    dialog.onclose = () => { closed = true; updateEditor = undefined; bitmap?.close(); bitmap = undefined; canvas.width = canvas.height = 1; focus?.(); };
    canvas.width = frame.width; canvas.height = frame.height;
    dialog.showModal(); canvas.focus({ preventScroll: true }); draw();
    try {
      const decoded = await createImageBitmap(frame.blob);
      if (closed || !dialog.open) { decoded.close(); return; }
      bitmap = decoded; canvas.width = bitmap.width; canvas.height = bitmap.height; draw();
    } catch { if (!closed) byId('error').textContent = 'This preview could not be decoded. Reopen the picker to capture a new frame.'; }
  }
  return { open, overlay, sameAspect, cropBounds, zoomView, updateAvailability: () => updateEditor?.() };
})();
