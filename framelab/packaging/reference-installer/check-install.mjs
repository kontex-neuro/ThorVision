import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installationReceipt, projectReceipts, readRecord } from './standalone-scope.mjs';

const usage = 'Use --workspace ABSOLUTE_PROJECT_FOLDER, or --scope user --agent codex|claude, with optional --check-desktop to check that ThorVision Desktop is reachable.';
let temporary;
try {
  const flags = {};
  for (let i = 2; i < process.argv.length; i++) {
    const key = process.argv[i];
    // --check-device is the earlier name of --check-desktop.
    if (key === '--check-desktop' || key === '--check-device') flags.checkDesktop = true;
    else if (['--workspace','--scope','--agent','--home'].includes(key) && process.argv[i+1] && !process.argv[i+1].startsWith('--'))
      flags[key.slice(2)] = process.argv[++i];
    else throw new Error(usage);
  }
  const user = flags.scope === 'user';
  if (flags.scope && !['user','project'].includes(flags.scope)) throw new Error(usage);
  if (user ? flags.workspace || !['codex','claude'].includes(flags.agent) : !flags.workspace || !isAbsolute(flags.workspace))
    throw new Error(usage);
  const path = installationReceipt(resolve(flags.home || homedir()),flags.agent,flags.workspace);
  if (flags.agent && !['codex','claude','gemini','opencode'].includes(flags.agent)) throw new Error(usage);
  const receipt = flags.workspace && flags.agent ? projectReceipts(flags.workspace,flags.agent)[0] : existsSync(path) ? readRecord(path) : undefined;
  if (!receipt) throw new Error('No completed installation receipt was found for this scope.');
  if (receipt.schema !== 'thorvision.framelab-installation/1') throw new Error('Unsupported installation receipt.');
  const workspace = flags.workspace || (temporary = mkdtempSync(join(tmpdir(),'framelab-check-')));
  const result = spawnSync(process.execPath,[join(receipt.runtime,'bin','thorvision-framelab.mjs'),'doctor','--workspace',workspace,
    '--json',...(flags.checkDesktop ? [] : ['--offline'])],{stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { if (temporary) rmSync(temporary,{recursive:true,force:true}); }
