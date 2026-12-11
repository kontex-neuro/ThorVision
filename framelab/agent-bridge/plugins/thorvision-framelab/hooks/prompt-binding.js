// Shared by the native composer and the browser, including historical draft reuse.
'use strict';
(() => {
  const token = '[region of selected camera]';
  const marker = '\n\nSaved camera region (normalized to the uncropped source image, top-left origin)\n';
  const inline = '⟦FrameLab camera region ';
  // Preview slots can change; the stable ID always travels with an ambiguous camera handoff.
  function promptCameraLabels(camera, cameras, slots, cameraName) {
    const nameOf = c => cameraName(c.name || c.id) || c.id;
    const name = nameOf(camera).replace(/[\r\n\u2028\u2029]+/g, ' ');
    const siblings = cameras.filter(c => c.id !== camera.id && nameOf(c).replace(/[\r\n\u2028\u2029]+/g, ' ') === name);
    const slot = slots.indexOf(camera.id);
    const view = slot < 0 ? name : 'Preview ' + (slot + 1) + ' · ' + name;
    if (!siblings.length) return { action: name, picker: view, request: name };
    // Keep the exact ID JSON-quoted in the request. Escape direction and line controls for display.
    const quote = id => JSON.stringify(id).replace(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const short = id => id.length > 30 ? id.slice(0, 13) + '…' + id.slice(-13) : id;
    const compact = short(camera.id);
    const displayId = siblings.some(c => short(c.id) === compact) ? camera.id : compact;
    const label = view + ' · ID ' + quote(displayId);
    return { action: label, picker: slot < 0 ? label : view,
      request: 'camera ' + quote(camera.id) + ' (' + view + ')' };
  }
  function regionPromptProblem(draft, target) {
    if (!draft.includes(token)) return '';
    return target?.region && !target.regionNeedsReview ? '' : 'Confirm a region for the selected camera or remove the region placeholder.';
  }
  function bindPrompt(draft, target, displayName) {
    const header = 'Use ' + displayName + ' to prepare and test this FrameLab analysis.\n\n';
    const problem = regionPromptProblem(draft, target);
    if (problem) throw new Error(problem);
    const binding = JSON.stringify({ camera: target.id, region: target.region }).replaceAll('⟧', '\\u27e7');
    if (draft.includes(token)) return header + draft.replaceAll(token, () => inline + binding + '⟧');
    if (target.regionNeedsReview) return header + draft + '\n\nThe source aspect ratio has changed. Ask me to review the saved region for camera ' +
      JSON.stringify(target.id) + ' before using it.';
    return header + draft + (target.region ? marker + binding : '');
  }
  function isBinding(text) {
    try {
      const b = JSON.parse(text), r = b?.region;
      const pair = (a, test) => Array.isArray(a) && a.length === 2 && a.every(test);
      const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
      const keys = (value, allowed) => Object.keys(value).length === allowed.length && allowed.every(k => Object.hasOwn(value, k));
      return keys(b, ['camera', 'region']) && typeof b.camera === 'string' && !!b.camera &&
        pair(r?.source, n => Number.isSafeInteger(n) && n > 0) &&
        (r.kind === 'polygon' && keys(r, ['kind', 'source', 'points']) && Array.isArray(r.points) &&
          r.points.length >= 3 && r.points.length <= 64 && r.points.every(p => pair(p, unit)) ||
         r.kind === 'circle' && keys(r, ['kind', 'source', 'center', 'radiusX', 'radiusY']) &&
          pair(r.center, unit) && unit(r.radiusX) && r.radiusX > 0 && unit(r.radiusY) && r.radiusY > 0);
    } catch { return false; }
  }
  function draftFromSubmission(text) {
    const header = /^(\s*)Use [^\r\n]+ to prepare and test this FrameLab analysis\.\r?\n\r?\n/.exec(text);
    let body = text;
    if (header) {
      body = header[1] + text.slice(header[0].length);
      // Only the bridge-labeled section can be removed. A user can append their own instructions after it.
      body = body.replace(/\r?\n\r?\nSaved camera region \(normalized to the uncropped source image, top-left origin\)\r?\n([^\r\n]+)/g,
        (section, binding) => isBinding(binding) ? '' : section);
      body = body.replace(/\r?\n\r?\nThe source aspect ratio has changed\. Ask me to review the saved region for camera "(?:[^"\\]|\\.)*" before using it\.(?=\s|$)/, '');
    }
    return body.replace(/⟦FrameLab camera region ([^\r\n]*?)⟧/g, (original, binding) => isBinding(binding) ? token : original);
  }
  globalThis.FrameLabPromptBinding = Object.freeze({ promptCameraLabels, regionPromptProblem, bindPrompt, draftFromSubmission });
})();
