// Update only the installer-owned FrameLab MCP block in a Codex user configuration.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

export const BEGIN = '# BEGIN THORVISION FRAMELAB MCP (managed)';
export const END = '# END THORVISION FRAMELAB MCP (managed)';
const LEGACY_BEGIN = '# BEGIN THORVISION MCP (managed)';
const LEGACY_END = '# END THORVISION MCP (managed)';
const sha256 = text => createHash('sha256').update(text).digest('hex');
const comparable = path => {
  const value = resolve(path);
  return process.platform === 'win32' ? value.toLowerCase() : value;
};
export const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && comparable(a) === comparable(b);

// Split into lines that keep their terminators and mark lines that start inside a
// multiline TOML string, so markers or headers inside strings are never interpreted.
export function scanToml(text) {
  const lines = text.split(/(?<=\n)/);
  let open = null;
  return lines.map(line => {
    const inString = open !== null;
    let index = 0;
    while (index < line.length) {
      if (open) {
        const close = line.indexOf(open, index);
        if (close < 0) { index = line.length; break; }
        if (open === '"""') {
          let slashes = 0;
          for (let n = close - 1; n >= 0 && line[n] === '\\'; n--) slashes++;
          if (slashes % 2) { index = close + 1; continue; }
        }
        index = close + 3;
        while (line[index] === open[0]) index++;
        open = null;
        continue;
      }
      const rest = line.slice(index);
      if (rest.startsWith('"""') || rest.startsWith("'''")) { open = rest.slice(0, 3); index += 3; continue; }
      const char = line[index];
      if (char === '#') break;
      if (char === '"' || char === "'") {
        index++;
        while (index < line.length && line[index] !== char && line[index] !== '\n') index += char === '"' && line[index] === '\\' ? 2 : 1;
        index++;
        continue;
      }
      index++;
    }
    return { text: line, inString };
  });
}

function eolOf(lines, fallback = '\n') {
  const crlf = lines.filter(line => line.text.endsWith('\r\n')).length;
  const lf = lines.filter(line => line.text.endsWith('\n') && !line.text.endsWith('\r\n')).length;
  return crlf || lf ? (crlf > lf ? '\r\n' : '\n') : fallback;
}

function managedBlocks(lines) {
  const found = [];
  for (const [begin, end] of [[BEGIN, END], [LEGACY_BEGIN, LEGACY_END]]) {
    const starts = [], ends = [];
    lines.forEach((line, index) => {
      if (line.inString) return;
      if (line.text.trim() === begin) starts.push(index);
      if (line.text.trim() === end) ends.push(index);
    });
    if (!starts.length && !ends.length) continue;
    if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0])
      throw new Error('Incomplete or duplicate FrameLab managed block in the Codex user configuration; review it first. No configuration was changed.');
    found.push({ start: starts[0], end: ends[0] });
  }
  if (found.length > 1) throw new Error('Both legacy and current FrameLab managed blocks exist in the Codex user configuration; review it first.');
  return found[0];
}

// Parse the exact shape the runtime writes; anything else is treated as user-edited.
export function parseManagedEntry(blockLines) {
  const body = blockLines.slice(1, -1).map(line => line.text.trim()).filter(Boolean);
  const [header, command, args, timeout, ...extra] = body;
  if (extra.length || !/^\[mcp_servers\.(?:framelab|thorvision)\]$/.test(header || '') || timeout !== 'tool_timeout_sec = 900') return null;
  try {
    const parsed = {
      command: JSON.parse(command.match(/^command = (".*")$/)[1]),
      args: JSON.parse(args.match(/^args = (\[.*\])$/)[1]),
    };
    return typeof parsed.command === 'string' && Array.isArray(parsed.args) && parsed.args.every(item => typeof item === 'string') ? parsed : null;
  } catch { return null; }
}

function unmanagedConflicts(lines) {
  const outside = lines.filter(line => !line.inString).map(line => line.text).join('');
  const key = `(?:mcp_servers|"mcp_servers"|'mcp_servers')`;
  if (new RegExp(`^\\s*${key}\\s*[.=]`, 'm').test(outside)
      || new RegExp(`^\\s*\\[\\s*${key}\\s*\\]`, 'm').test(outside)
      || new RegExp(`^\\s*\\[\\s*${key}\\s*\\.\\s*(?:framelab|thorvision|"framelab"|"thorvision"|'framelab'|'thorvision')\\s*(?:\\.|\\])`, 'm').test(outside))
    throw new Error('Unmanaged or ambiguous FrameLab MCP settings exist in the Codex user configuration; review and merge them manually. No configuration was changed.');
}

export function blockText({ command, args }, eol = '\n') {
  return [BEGIN, '[mcp_servers.framelab]', `command = ${JSON.stringify(command)}`, `args = ${JSON.stringify(args)}`, 'tool_timeout_sec = 900', END].join(eol) + eol;
}

function sameRegistration(current, expected) {
  if (!current || !isAbsolute(current.command) || !samePath(current.command, expected.command) || current.args.length !== expected.args.length) return false;
  return expected.args.every((value, index) => {
    const isPath = index === 0 || expected.args[index - 1] === '--workspace';
    return isPath ? isAbsolute(current.args[index]) && samePath(current.args[index], value) : current.args[index] === value;
  });
}

// Plan, without writing, the user-level registration for this workspace.
export function planUserRegistration({ path, entry, priorEntries, recordedSha256, legacyDigests = [] }) {
  const original = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = scanToml(original);
  const block = managedBlocks(lines);
  const outsideLines = block ? [...lines.slice(0, block.start), ...lines.slice(block.end + 1)] : lines;
  unmanagedConflicts(outsideLines);
  if (block) {
    const blockLines = lines.slice(block.start, block.end + 1);
    const existingText = blockLines.map(line => line.text).join('');
    const parsed = parseManagedEntry(blockLines);
    const oldSha = sha256(existingText.replace(/\r\n/g, '\n').replace(/\n?$/, '\n'));
    const matches = candidate => sameRegistration(parsed, candidate);
    if (!matches(entry) && (recordedSha256 ? recordedSha256 !== oldSha
      : !(legacyDigests.includes(oldSha) || priorEntries.some(matches))))
      throw new Error('The existing FrameLab user registration differs from this workspace installation. User configuration was preserved.');
  }
  const eol = eolOf(lines);
  const replacement = blockText(entry, eol);
  let text;
  if (block) {
    const after = lines.slice(block.end + 1).map(line => line.text).join('');
    const before = lines.slice(0, block.start).map(line => line.text).join('');
    text = before + replacement + after;
  } else {
    text = original + (original && !original.endsWith('\n') ? eol : '') + (original ? eol : '') + replacement;
  }
  return { path, original, text, entry, entrySha256: sha256(blockText(entry, '\n')) };
}

// Read the runtime-written project block so the user block launches the same command.
export function managedRegistration(path) {
  if (!existsSync(path)) return null;
  const lines = scanToml(readFileSync(path, 'utf8'));
  const block = managedBlocks(lines);
  if (!block) return null;
  const blockLines = lines.slice(block.start, block.end + 1);
  const entry = parseManagedEntry(blockLines);
  const text = blockLines.map(line => line.text).join('').replace(/\r\n/g,'\n').replace(/\n?$/, '\n');
  return entry && {entry,entrySha256:sha256(text)};
}

export function projectEntry(path) {
  return managedRegistration(path)?.entry || null;
}

// Keep a backup and detect configuration edits made while the runtime was installing.
export function writeConfig({ path, original, text }) {
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (current === text) return;
  if (current !== original) throw new Error('A FrameLab configuration changed during setup: ' + path + '. Retry to merge the FrameLab registration.');
  mkdirSync(dirname(path), { recursive: true });
  const id = randomUUID();
  const staging = path + '.framelab-' + id + '.tmp';
  try {
    writeFileSync(staging, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (existsSync(path)) copyFileSync(path, path + '.before-framelab-' + id + '.bak');
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}
