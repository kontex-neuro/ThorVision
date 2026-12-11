import './prompt-binding.js';

const cameraName = (name) => name.includes(': ') ? name.slice(name.lastIndexOf(': ') + 2) : name;
const number = (profile) => '#' + String(profile.number).padStart(2, '0');
const label = (profile) => [number(profile) + ' ' + profile.name, profile.version && 'v' + profile.version].filter(Boolean).join(' · ');

const { promptCameraLabels, regionPromptProblem, bindPrompt, draftFromSubmission } = globalThis.FrameLabPromptBinding;

export function createAnalysisPanel(api, grid, starters) {
  let catalog = { profiles: [], cameras: [] }, error = '', notice = '', working = false, loading = false;
  let expanded = false, draft, details, promptDetails, review;
  let templates, loadingTemplates = false, templateError = '';
  const picks = new Map();
  const find = (digest) => catalog.profiles.find(p => p.digest === digest);
  const cameraState = (camera) => catalog.cameras.find(c => c.id === camera);
  const users = (digest) => catalog.cameras.filter(c => c.digest === digest);
  const locked = () => working || grid.busy || !!catalog.busy || !!error;

  async function refresh(redraw) {
    if (loading) return;
    loading = true;
    try { catalog = await api('profiles'); error = ''; }
    catch (e) { error = e.message; }
    finally { loading = false; redraw(); }
  }
  async function action(ctx, path, body, accept) {
    if (locked()) return;
    working = true; notice = ''; ctx.redraw();
    try { accept(await api(path, body)); await refresh(ctx.redraw); }
    catch (e) { notice = e.message; }
    finally { working = false; ctx.redraw(); }
  }
  function reviewRun(ctx, camera, operation, digest) {
    return action(ctx, 'panel/analysis/review', { action: operation, camera, digest }, result => { review = result; });
  }
  function showReview(ctx) {
    if (!review) return undefined;
    const { card, text, Button, row } = ctx;
    const selected = review;
    const deleting = selected.action === 'cleanup';
    const digest = deleting ? selected.plan.packages[0] : selected.digest;
    const profile = find(digest);
    const where = cameraState(selected.camera);
    const deviceUsers = users(digest).map(camera => cameraName(camera.name));
    const blocked = deleting && selected.plan.blocked.length > 0;
    const title = deleting ? blocked ? 'This profile is protected' : 'Delete ' + (profile ? number(profile) : 'this version') + '?'
      : (selected.action === 'stop' ? 'Stop analysis on ' : 'Run on ') + (where ? cameraName(where.name) : selected.camera) + '?';
    const previous = find(selected.activeDigest);
    const reasons = [];
    if (blocked) {
      for (const reason of new Set(selected.plan.blocked.flatMap(row => row.reasons || []))) {
        if (reason === 'previous') reasons.push('This version is retained for rollback.');
        else if (reason === 'active') reasons.push('This version is assigned to ' + (deviceUsers.join(', ') || 'a camera') + '.');
        else reasons.push(String(reason).replaceAll('_', ' '));
      }
      if (!reasons.length) reasons.push('The device has protected this version.');
    } else if (deleting && selected.plan.rollback_references?.length) {
      const cameras = selected.plan.rollback_references.length;
      reasons.push('After deletion, ' + cameras + (cameras === 1 ? ' camera' : ' cameras') + ' can no longer roll back to this version.');
    } else if (selected.action === 'apply' && selected.activeDigest && selected.activeDigest !== digest) {
      reasons.push('Replaces ' + (previous ? label(previous) : 'the current analysis') + ' on this camera.');
    }
    return card([text(title, { weight: 'semibold' }), text(profile ? label(profile) : (digest || '').slice(0, 12), { wrap: 'wrap' }),
      ...reasons.map(reason => text(reason, { wrap: 'wrap', color: blocked ? 'warning' : 'muted' })),
      row([
        Button({ key: 'profile-cancel-review', label: blocked ? 'Close' : 'Cancel', onPress: () => { review = undefined; ctx.redraw(); } }),
        !blocked && Button({ key: 'profile-confirm-review', disabled: !!locked(), variant: 'primary', danger: deleting,
          label: deleting ? 'Delete profile' : selected.action === 'stop' ? 'Stop analysis' : 'Run analysis',
          onPress: () => action(ctx, 'execute', { id: selected.id }, () => { review = undefined; }) }),
      ])], blocked ? 'warning' : 'suggestion');
  }
  async function openTemplates(ctx) {
    if (loadingTemplates) return;
    loadingTemplates = true; templateError = ''; ctx.redraw();
    try {
      const library = await api('prompt-templates');
      if (!Array.isArray(library.templates)) throw new Error('Template library is unavailable.');
      templates = library.templates;
    } catch (error) { templateError = error.message; }
    finally { loadingTemplates = false; ctx.redraw(); }
  }

  function picker(ctx, collapsed) {
    const { text, row, card, Button, Select, strip } = ctx;
    const heading = 'Ask the Agent to build or edit an analysis';
    if (collapsed && !expanded) return strip([
      Button({ key: 'open-analysis-prompt', label: '▸ Show analysis prompts', variant: 'secondary',
        onPress: () => { expanded = true; ctx.redraw(); } }),
    ], 'panel', { borderStyle: 'single' });
    const selected = grid.camera(grid.status?.analysisCamera);
    const cameraLabels = camera => promptCameraLabels(camera, grid.cameras, grid.slots, cameraName);
    const selectedLabels = selected && cameraLabels(selected);
    const regionProblem = draft && selected ? regionPromptProblem(draft.request, selected) : '';
    const select = grid.cameras.length && !grid.busy && !ctx.selectingAnalysis && Select({
      key: 'panel-analysis-camera', label: 'Camera for this prompt', value: selected?.id || '',
      options: [{ value: '', label: 'Choose a camera' }, ...grid.cameras.map(camera => ({
        value: camera.id, label: cameraLabels(camera).picker,
      }))],
      onSelect: id => id && id !== selected?.id && ctx.selectAnalysisCamera(id),
    });
    return card([
      collapsed ? Button({ key: 'collapse-analysis-prompt', label: '▾ Hide analysis prompts', variant: 'secondary',
        onPress: () => { expanded = false; ctx.redraw(); } }) : text(heading, { weight: 'semibold', wrap: 'wrap' }),
      text('The Agent uses this camera to sample video and test the draft.', { dimColor: true, wrap: 'wrap' }),
      select,
      row([Button({ key: 'new-analysis-prompt', label: 'New analysis', onPress: () => {
        draft = { request: 'Build a FrameLab analysis. Describe what you want to measure here.' };
        ctx.redraw();
      } }), ...starters().map(([name, request]) => Button({ key: 'example-' + name, label: name, wrapLabel: true,
        onPress: () => { draft = { request }; ctx.redraw(); } }))]),
      templates === undefined && Button({ key: 'open-my-templates', label: loadingTemplates ? 'Loading templates…' : 'My templates',
        disabled: loadingTemplates, onPress: () => openTemplates(ctx) }),
      templateError && text(templateError, { wrap: 'wrap', color: 'warning' }),
      templates !== undefined && row([
        templates.length ? Select({ key: 'saved-prompt-template', label: 'My templates',
          value: templates.some(t => t.id === draft?.template) ? draft.template : '',
          options: [{ value: '', label: 'Choose a template' }, ...templates.map(t => ({ value: t.id, label: t.name }))],
          onSelect: id => {
            const template = templates.find(t => t.id === id);
            if (template) { draft = { request: template.text, template: id }; ctx.redraw(); }
          } }) : text('No saved templates.', { dimColor: true, size: 'footnote' }),
        Button({ key: 'refresh-templates', label: 'Refresh', disabled: loadingTemplates, onPress: () => openTemplates(ctx) }),
      ]),
      ctx.manageTemplates?.(),
      draft && text(draft.request, { wrap: 'wrap' }),
      regionProblem && text(regionProblem, { color: 'warning', wrap: 'wrap' }),
      draft && (!selected ? text('Choose the camera the Agent should use to test this draft.', { wrap: 'wrap', color: 'warning' })
        : Button({ key: 'send-draft-to-agent', variant: 'primary', label: 'Use in chat · ' + selectedLabels.action, wrapLabel: true,
          disabled: !!(grid.busy || ctx.selectingAnalysis || regionProblem),
          onPress: () => !regionProblem && ctx.suggest(bindPrompt(draft.request, selected, selectedLabels.request)) })),
    ]);
  }
  function tile(ctx, camera) {
    const { text, strip, row, Button, Select } = ctx;
    const active = cameraState(camera);
    const profile = find(active?.digest);
    const tested = catalog.profiles.filter(p => p.ready);
    const chosen = picks.get(camera);
    const current = tested.some(p => p.digest === chosen) ? chosen : '';
    const state = active?.state === 'running' ? 'Running' : active?.state === 'starting' ? 'Starting'
      : active?.fault || active?.state === 'faulted' ? 'Analysis fault' : 'Selected';
    return strip([
      row([
        text('Analysis on this camera', { weight: 'semibold', size: 'footnote' }),
        text(active?.digest ? state + ' · ' + (profile ? label(profile) : active.digest.slice(0, 12)) : 'No analysis running',
          { wrap: 'wrap', size: 'footnote', color: state === 'Running' ? 'success' : active?.fault ? 'warning' : 'muted' }),
      ]),
      active?.fault && text(active.fault, { wrap: 'wrap', color: 'warning', size: 'footnote' }),
      row([
        !locked() && !!tested.length && Select({ key: 'tested-profile-' + camera, value: current,
          options: [{ value: '', label: 'Choose a tested profile' }, ...tested.map(p => ({ value: p.digest, label: label(p) }))],
          onSelect: value => { picks.set(camera, value); ctx.redraw(); } }),
        !!tested.length && Button({ key: 'review-run-' + camera, label: 'Review & run', variant: 'primary',
          disabled: !!locked() || !current || current === active?.digest,
          onPress: () => current && current !== active?.digest && reviewRun(ctx, camera, 'apply', current) }),
        active?.digest && Button({ key: 'review-stop-' + camera, label: 'Stop', disabled: !!locked(),
          onPress: () => reviewRun(ctx, camera, 'stop') }),
      ]),
    ], 'background');
  }
  function profiles(ctx) {
    const { text, card, row, Button, column, strip } = ctx;
    const entries = catalog.profiles.map(profile => {
      const assigned = users(profile.digest);
      const open = details === profile.digest;
      const showPrompt = promptDetails === profile.digest;
      const original = profile.sourcePrompt;
      return strip([
        row([
          text(number(profile), { weight: 'semibold', tabular: true, size: 'footnote' }),
          text(profile.name, { weight: 'semibold', size: 'footnote', wrap: 'wrap' }),
          profile.version && text('v' + profile.version, { color: 'muted', size: 'footnote' }),
          text(profile.ready ? 'Ready' : 'Needs a test', { color: profile.ready ? 'success' : 'muted', size: 'footnote' }),
          text(assigned.length ? assigned.map(camera => cameraName(camera.name) + (camera.state === 'running'
            ? ' · Running' : ' · Assigned')).join(' / ') : 'Not running', { wrap: 'wrap', color: 'muted', size: 'footnote' }),
          row([
            Button({ key: 'check-profile-' + profile.digest, label: open ? 'Close details' : 'Check',
              onPress: () => { details = open ? undefined : profile.digest; ctx.redraw(); } }),
            Button({ key: 'prompt-profile-' + profile.digest, label: showPrompt ? 'Hide prompt' : 'Prompt',
              onPress: () => { promptDetails = showPrompt ? undefined : profile.digest; ctx.redraw(); } }),
            Button({ key: 'delete-profile-' + profile.digest, label: 'Delete', disabled: !!locked(),
              onPress: () => action(ctx, 'cleanup/review', { digests: [profile.digest] }, result => { review = result; }) }),
          ]),
        ]),
        showPrompt && card(original ? [
          text('Submitted prompt · ' + ({ claude: 'Claude', bridge: 'bridge session', agent_tool: 'agent tool input' }[original.origin] || 'recorded'),
            { weight: 'semibold', size: 'footnote' }),
          text(original.text, { wrap: 'wrap' }),
          Button({ key: 'reuse-profile-prompt-' + profile.digest, label: 'Use as new draft', onPress: () => {
            draft = { request: draftFromSubmission(original.text) }; promptDetails = undefined; ctx.redraw();
          } }),
        ] : [text('No prompt recorded for this version.', { wrap: 'wrap', size: 'footnote' })]),
        open && card([
          profile.description && text(profile.description, { wrap: 'wrap', size: 'footnote' }),
          text(profile.report?.error || (profile.report?.frames
            ? 'Tested using ' + profile.report.frames + ' sample frames.' : 'Package ' + profile.digest), { wrap: 'wrap', size: 'footnote' }),
          profile.editable
            ? Button({ key: 'edit-profile-' + profile.digest, label: 'Edit with the Agent', onPress: () => {
              draft = { request: 'Revise the FrameLab analysis ' + profile.name + (profile.version ? ' v' + profile.version : '') +
                ' (package ' + profile.digest + '). Describe the change here.' };
              details = undefined; ctx.redraw();
            } })
            : text('Open the source project for this version to edit it.', { wrap: 'wrap', color: 'muted', size: 'footnote' }),
        ]),
      ], 'shell');
    });
    return [
      picker(ctx, false),
      text('Saved analyses', { weight: 'semibold' }),
      !catalog.profiles.length && !error && text('No saved analyses are available.', { color: 'muted' }),
      entries.length && column(entries, 'xs'),
      ...catalog.cameras.filter(c => !c.discovered && c.digest).map(camera => card([
        text('Analysis assigned to disconnected camera ' + cameraName(camera.name), { wrap: 'wrap', color: 'warning' }),
        Button({ key: 'profile-stop-disconnected-' + camera.id, label: 'Review stop', disabled: !!locked(),
          onPress: () => reviewRun(ctx, camera.id, 'stop') }),
      ])),
    ];
  }

  function status(ctx) {
    const message = notice || error || (catalog.operation?.state === 'failed' || catalog.busy ? catalog.operation?.message : '');
    return [message && ctx.text(message, { wrap: 'wrap', color: notice || error || !catalog.busy ? 'warning' : 'muted' }), showReview(ctx)];
  }
  return { refresh, picker, tile, profiles, status, cancelReview() { review = undefined; } };
}
