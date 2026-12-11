/* The library holds reusable workspace text. Opening a template takes a revisioned copy
   into the existing draft. Only explicit Save/Update/Rename/Delete commits an edit. */
'use strict';
const FrameLabTemplates = (() => {
  function create({ api, openDraft, markSaved }) {
    const $ = id => document.getElementById(id), dialog = $('template-dialog'), draft = $('prompt-text');
    let library = [], examples = [], source, mode = 'manage', selected, busy = false, request = 0;
    const status = message => { $('template-status').textContent = message; };
    const find = id => library.find(t => t.id === id);
    const option = (label, value) => new Option(label, value);
    function group(label, options) {
      const node = document.createElement('optgroup'); node.label = label; node.append(...options); return node;
    }
    function rebuild() {
      const picker = $('template-picker');
      picker.replaceChildren(option('Choose a starter or template', ''), option('New analysis', 'new'),
        ...(examples.length ? [group('Starters', examples.map(([label], i) => option(label, 'starter-' + i)))] : []),
        ...(library.length ? [group('My templates', library.map(t => option(t.name, t.id)))] : []));
      picker.value = find(source?.id)?.id || '';
      const manage = $('template-manage-picker'), was = manage.value;
      manage.replaceChildren(...(library.length ? library.map(t => option(t.name, t.id)) : [option('No saved templates', '')]));
      manage.value = find(was)?.id ?? library[0]?.id ?? '';
      manage.disabled = !library.length;
      $('template-rename').disabled = $('template-delete').disabled = !library.length;
    }
    async function load() {
      const serial = ++request;
      const result = await api('prompt-templates');
      if (serial !== request) return;
      library = Array.isArray(result.templates) ? result.templates : [];
      rebuild(); renderDraft();
    }
    function renderDraft() {
      const dirty = source && draft.value !== source.text;
      const latest = source && find(source.id);
      $('template-source').textContent = source ? 'From template · ' + source.name + (dirty ? ' · edited' : '') +
        (!latest || latest.revision !== source.revision ? ' · saved version changed' : '') : '';
      $('template-update').hidden = !source;
      $('template-update').textContent = source ? 'Update “' + source.name + '”' : 'Update template';
      $('template-update').disabled = !dirty || !draft.value.trim() || !latest || latest.revision !== source.revision;
      $('template-save-as').disabled = !draft.value.trim();
    }
    function choose(template) {
      if (template) openDraft(template.text, undefined, template);
    }
    $('template-picker').onchange = () => {
      const value = $('template-picker').value;
      if (value === 'new') openDraft('');
      else if (value.startsWith('starter-')) {
        const starter = examples[Number(value.slice(8))]; if (starter) openDraft(starter[1]);
      } else choose(find(value));
    };
    const actionNames = { manage: 'Manage templates', create: 'Save as new template', rename: 'Rename template', update: 'Update template', delete: 'Delete template' };
    function form(action, template) {
      mode = action; selected = template;
      const named = mode === 'create' || mode === 'rename';
      $('template-title').textContent = actionNames[mode];
      $('template-library').hidden = mode !== 'manage'; $('template-name-field').hidden = !named;
      $('template-name').value = mode === 'rename' ? template.name : '';
      $('template-detail').textContent = mode === 'delete' ? 'Delete “' + template.name + '” from this workspace? Saved analysis versions keep their submitted prompts.'
        : mode === 'update' ? 'Replace the text saved in “' + template.name + '” with this draft?' : '';
      $('template-error').textContent = '';
      $('template-submit').hidden = mode === 'manage'; $('template-submit').disabled = false;
      $('template-submit').className = mode === 'delete' ? 'danger' : 'primary';
      $('template-submit').textContent = mode === 'create' ? 'Save template' : actionNames[mode];
      $('template-cancel').textContent = mode === 'manage' ? 'Close' : 'Cancel';
      if (!dialog.open) dialog.showModal();
      (named ? $('template-name') : mode === 'manage' ? $('template-manage-picker') : $('template-cancel')).focus();
    }
    async function manage() {
      form('manage'); $('template-rename').disabled = $('template-delete').disabled = true;
      try { await load(); }
      catch (e) { $('template-error').textContent = e.message || 'Unable to load templates.'; }
    }
    $('template-manage').onclick = manage;
    $('template-save-as').onclick = () => form('create');
    $('template-update').onclick = () => { if (source) form('update', source); };
    $('template-rename').onclick = () => { const t = find($('template-manage-picker').value); if (t) form('rename', t); };
    $('template-delete').onclick = () => { const t = find($('template-manage-picker').value); if (t) form('delete', t); };
    $('template-cancel').onclick = () => { if (!busy) dialog.close(); };
    dialog.oncancel = e => { if (busy) e.preventDefault(); };
    $('template-name').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } };
    async function submit() {
      if (busy || mode === 'manage') return;
      const name = $('template-name').value.trim();
      if ((mode === 'create' || mode === 'rename') && !name) { $('template-error').textContent = 'Enter a template name.'; $('template-name').focus(); return; }
      const originalText = draft.value;
      const reference = selected && { id: selected.id, revision: selected.revision };
      const action = mode;
      const payload = action === 'delete' ? reference : action === 'create' ? { name, text: originalText }
        : { ...reference, name: action === 'rename' ? name : selected.name, text: action === 'rename' ? selected.text : originalText };
      let stale = false;
      busy = true; $('template-submit').disabled = $('template-cancel').disabled = true;
      try {
        const result = await api('prompt-templates/' + (action === 'rename' ? 'update' : action), payload);
        request++; // An older list request must not hide the completed write.
        if (action === 'delete') {
          library = library.filter(t => t.id !== selected.id);
          if (source?.id === selected.id) source = undefined;
          status('Template deleted.');
        } else {
          const saved = result.template;
          library = [...library.filter(t => t.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
          if (action !== 'rename' || source?.id === saved.id && source.revision === selected.revision) source = saved;
          if (action === 'create' || action === 'update') markSaved(originalText);
          status('Saved “' + saved.name + '”.');
        }
        $('template-save-menu').open = false; rebuild(); renderDraft(); dialog.close();
      } catch (e) {
        $('template-error').textContent = e.message || 'Unable to save this change.';
        if (e.status === 409) {
          try { await load(); stale = !!selected && find(selected.id)?.revision !== selected.revision; }
          catch { /* Keep the original conflict visible. */ }
        }
      } finally { busy = false; $('template-submit').disabled = stale; $('template-cancel').disabled = false; }
    }
    $('template-submit').onclick = submit;
    return {
      load, manage, renderDraft,
      restorePicker() { $('template-picker').value = source?.id ?? ''; },
      setSource(template) { source = template; $('template-picker').value = template?.id ?? ''; status(''); renderDraft(); },
      setExamples(value) { examples = value; rebuild(); },
    };
  }
  return { create };
})();
