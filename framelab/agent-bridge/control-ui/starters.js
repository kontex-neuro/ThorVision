/* Starter requests shared by the camera grid (/) and the authoring page (/single), so the
   wording lives in one place. A starter only prefills text the user copies into their agent's
   chat; nothing here sends, selects a camera or starts anything. */
(() => {
  'use strict';
  const STARTERS = [
    ['Track the animal', 'Track the mouse in the arena. Draw its position and its path over the last few seconds on the video, and save its position for every frame so I can analyse it later.'],
    ['Recognise behaviours', 'Recognise when the mouse is grooming, rearing, walking or resting. Show the current behaviour on the video and log when each behaviour starts and ends.'],
    ['Count zone entries', 'Count how often the mouse enters a zone I describe, for example the left third of the arena. Show the count on the video and log the time of each entry.'],
  ];
  const CHANGE = ['Change the analysis', 'Change the analysis running on the camera so that '];
  // The demo edition offers only its own bundled recipes, never the standard examples.
  const demoStarters = (s) => s?.demo?.options?.map((item) => [item.label, item.prompt]);
  // Clipboard first; embedded hosts often deny it, so fall back to a hidden-textarea copy.
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      try {
        const area = Object.assign(document.createElement('textarea'), { value: text });
        area.style.cssText = 'position:fixed;opacity:0'; document.body.append(area); area.select();
        const done = document.execCommand('copy'); area.remove(); return done;
      } catch { return false; }
    }
  }
  globalThis.FrameLabStarters = Object.freeze({ STARTERS, CHANGE, demoStarters, copyText, ...globalThis.FrameLabPromptBinding });
})();
