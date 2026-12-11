// The bare-skill helpers moved to ../legacy-skills.mjs so the standalone installer can ship them
// without the retired native Claude mod. This path keeps the mod installer and its tests working.
export * from '../legacy-skills.mjs';
