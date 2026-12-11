import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { submittedPrompt } from './package.js';

// The desktop adapter's MCP runs in a child process. Each opaque session ID names only that
// adapter's current turn; an unrelated bridge or standalone MCP cannot read a "latest prompt".
const turn = z.object({ id: z.uuid(), text: submittedPrompt, baseline: z.string().optional() });
type Turn = z.infer<typeof turn>;

function turnPath(workspace: string, session: string) {
  if (!z.uuid().safeParse(session).success) throw new Error('Invalid bridge session identifier');
  return join(workspace, '.framelab-state', 'authoring', session + '.json');
}

export function startBridgeTurn(workspace: string, session: string, submission: Omit<Turn, 'id'>) {
  const path = turnPath(workspace, session);
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ id: randomUUID(), ...submission }), { mode: 0o600, flag: 'wx' });
}

export function currentBridgeTurn(workspace: string, session?: string): Turn | undefined {
  if (!session) return;
  try { return turn.parse(JSON.parse(readFileSync(turnPath(workspace, session), 'utf8'))); }
  catch { return undefined; }
}

export function recordBridgeEdit(workspace: string, session: string, turnId: string, revision: string) {
  writeFileSync(turnPath(workspace, session) + '.edit', JSON.stringify([turnId, revision]), { mode: 0o600 });
}

export function bridgeEdited(workspace: string, session: string, turnId: string, revision: string): boolean {
  try {
    return readFileSync(turnPath(workspace, session) + '.edit', 'utf8') === JSON.stringify([turnId, revision]);
  } catch { return false; }
}

export function endBridgeTurn(workspace: string, session: string) {
  const file = turnPath(workspace, session);
  rmSync(file, { force: true });
  rmSync(file + '.edit', { force: true });
}
