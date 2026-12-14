// A small stand-in for the ThorVision Desktop gateway (spec 3): token, Host and Origin checks,
// the route table, the human proposal flow, Desktop frames/areas/focus, and the two WebSocket
// relays on a second port. It records every request so tests can count what reached it.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceClient } from '../device.js';
import { Gateway } from '../gateway.js';

// A test that forgets to choose a gateway must never reach a real ThorVision Desktop on this PC.
process.env.THORVISION_GATEWAY_FILE ||= join(tmpdir(), `framelab-no-gateway-${process.pid}.json`);

export interface Recorded { method: string; path: string; authorized: boolean; body: Buffer; headers: IncomingMessage['headers'] }
export type ProposalStatus = 'pending' | 'confirmed' | 'done' | 'declined' | 'expired' | 'stale' | 'failed';
interface Proposal { id: string; method: string; path: string; body: string; polls: number; final: ProposalStatus; detail: string }
type Handler = (request: Recorded, reply: (status: number, body: unknown, type?: string) => void) => boolean | void;

const ROUTES: [string, RegExp][] = [
  ['GET', /^\/framelab\/v1\/(capabilities|state|packages)$/],
  ['GET', /^\/framelab\/v1\/jobs\/[A-Za-z0-9._-]+$/],
  ['GET', /^\/(cameras|version|digital-io)$/],
  ['POST', /^\/framelab\/v1\/packages$/],
  ['POST', /^\/framelab\/v1\/packages\/[0-9a-f]{64}\/(prepare|test)$/],
  ['PUT', /^\/digital-io\/outputs$/],
  ['PUT', /^\/framelab\/v1\/cameras\/[^/]+\/extension$/],
  ['DELETE', /^\/framelab\/v1\/cameras\/[^/]+\/extension$/],
  ['POST', /^\/framelab\/v1\/cleanup\/(plan|execute)$/],
  ['GET', /^\/desktop\/v1\/status$/],
  ['GET', /^\/desktop\/v1\/cameras\/[^/]+\/(region|frame)$/],
  ['GET', /^\/desktop\/v1\/proposals\/[0-9a-f]{32}$/],
  ['POST', /^\/desktop\/v1\/focus$/],
];

/** Not a decodable image: SOI, a SOF0 marker for 640x480 and EOI, enough for size parsing. */
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03,
  0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);

export function tvp1(header: unknown, jpeg = JPEG): Buffer {
  const json = Buffer.from(JSON.stringify(header));
  const size = Buffer.alloc(4); size.writeUInt32LE(json.length);
  return Buffer.concat([Buffer.from('TVP1'), size, json, jpeg]);
}

function frame(payload: Buffer, opcode: number): Buffer {
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x80 | opcode, length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
    : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(length)); return b; })()]);
  return Buffer.concat([head, payload]);
}

export class FakeGateway {
  token = randomBytes(32).toString('hex');
  readonly requests: Recorded[] = [];
  readonly upgrades: { path: string; query: URLSearchParams; authorized: boolean }[] = [];
  readonly proposals = new Map<string, Proposal>();
  readonly directory = mkdtempSync(join(tmpdir(), 'framelab-gateway-'));
  readonly file = join(this.directory, 'framelab-gateway.json');
  /** Device-side data served for forwarded routes. */
  cameras: unknown[] = [{ stable_id: 'cam', name: 'Overhead' }];
  state: any = { cameras: { cam: { revision: 3, active: null, previous: null } } };
  capabilities: unknown = { sdk: '0.1.0', protocol: 1, python: '3.13.5', machine: 'aarch64' };
  packages: unknown = { packages: [] };
  digitalIO: unknown = null;
  regions = new Map<string, unknown>();
  frames = new Map<string, Buffer | null>([['cam', JPEG]]);
  desktop: Record<string, unknown> = { desktop: '9.9.9', connected: true, device: 'device-host' };
  /** Status after `pendingPolls` polls of a new proposal; the test may change it. */
  proposalOutcome: { status: ProposalStatus; detail: string; pendingPolls: number } = { status: 'done', detail: '', pendingPolls: 2 };
  preview: Buffer | null = null;
  /** Tried before the built-in routes; return true when answered. */
  handler?: Handler;
  /** Called when a request carries a wrong token (for example to simulate a Desktop restart). */
  onUnauthorized?: () => void;
  private http!: Server;
  private ws!: Server;
  private readonly sockets = new Set<Socket>();
  port = 0;
  wsPort = 0;

  async start(): Promise<this> {
    this.http = createServer((request, response) => { void this.handle(request, response); });
    this.ws = createServer((_, response) => { response.writeHead(404); response.end(); });
    this.ws.on('upgrade', (request, socket) => this.upgrade(request, socket as Socket));
    for (const server of [this.http, this.ws]) server.on('connection', socket => {
      this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>(resolve => this.http.listen(0, '127.0.0.1', resolve));
    await new Promise<void>(resolve => this.ws.listen(0, '127.0.0.1', resolve));
    this.port = (this.http.address() as { port: number }).port;
    this.wsPort = (this.ws.address() as { port: number }).port;
    this.writeDiscovery();
    return this;
  }

  writeDiscovery(overrides: Record<string, unknown> = {}): void {
    writeFileSync(this.file, JSON.stringify({ url: `http://127.0.0.1:${this.port}`, ws_url: `ws://127.0.0.1:${this.wsPort}`,
      token: this.token, pid: process.pid, started: new Date().toISOString(), ...overrides }));
  }

  /** Desktop restarted: a new token, written to the discovery file. */
  rotateToken(): void {
    this.token = randomBytes(32).toString('hex');
    this.writeDiscovery();
  }

  client(options: { pollMs?: number; proposalLimitMs?: number } = {}): DeviceClient {
    return new DeviceClient(new Gateway({ discoveryFile: this.file, pollMs: options.pollMs ?? 5, proposalLimitMs: options.proposalLimitMs }));
  }

  /** Requests that passed the token check, as "METHOD /path". */
  calls(): string[] {
    return this.requests.filter(request => request.authorized).map(request => `${request.method} ${request.path}`);
  }

  reset(): void {
    this.requests.length = 0;
    this.upgrades.length = 0;
    this.handler = undefined;
    this.onUnauthorized = undefined;
    this.proposalOutcome = { status: 'done', detail: '', pendingPolls: 2 };
    this.preview = null;
    this.cameras = [{ stable_id: 'cam', name: 'Overhead' }];
    this.state = { cameras: { cam: { revision: 3, active: null, previous: null } } };
    this.digitalIO = null;
    this.regions.clear();
    this.frames = new Map([['cam', JPEG]]);
    this.desktop = { desktop: '9.9.9', connected: true, device: 'device-host' };
    this.writeDiscovery();
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await Promise.all([this.http, this.ws].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    rmSync(this.directory, { recursive: true, force: true });
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const authorized = request.headers.authorization === `Bearer ${this.token}`;
    const record: Recorded = { method: request.method ?? '', path: request.url ?? '', authorized, body: Buffer.concat(chunks), headers: request.headers };
    this.requests.push(record);
    const reply = (status: number, body: unknown, type = 'application/json') => {
      response.writeHead(status, { 'content-type': type });
      response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    const error = (status: number, code: string, detail: string) => reply(status, { error: code, detail });
    if (!authorized) { this.onUnauthorized?.(); return error(401, 'unauthorized', 'Missing or wrong gateway token.'); }
    if (request.headers.origin !== undefined) return error(401, 'unauthorized', 'Requests from web pages are refused.');
    if (request.headers.host !== `127.0.0.1:${this.port}`) return error(401, 'unauthorized', 'Wrong Host header.');
    const method = record.method, path = url.pathname;
    if (path === '/jpeg' || path === '/h265') return error(404, 'unsupported_operation', 'Desktop owns the camera streams; agents cannot open them.');
    if (!ROUTES.some(([m, pattern]) => m === method && pattern.test(path))) return error(404, 'unsupported_operation', 'Not a gateway route.');
    if (url.search && !(method === 'DELETE' && /^\?revision=\d+$/.test(url.search)))
      return error(400, 'invalid_request', 'Query parameters are not accepted on this route.');
    if (this.handler?.(record, reply)) return;
    const camera = /^\/(?:desktop|framelab)\/v1\/cameras\/([^/]+)\//.exec(path);
    const id = camera ? decodeURIComponent(camera[1]) : '';
    const known = () => this.cameras.some((item: any) => item?.stable_id === id);
    if (method === 'GET' && path === '/desktop/v1/status') return reply(200, this.desktop);
    if (method === 'POST' && path === '/desktop/v1/focus') {
      const body = record.body.length ? JSON.parse(record.body.toString()) : {};
      if (body.camera && !this.cameras.some((item: any) => item?.stable_id === body.camera))
        return error(404, 'unknown_camera', `Camera "${body.camera}" is not in the current camera list.`);
      return reply(200, { ok: true });
    }
    if (camera && !known()) return error(404, 'unknown_camera', `Camera "${id}" is not in the current camera list.`);
    if (method === 'GET' && path.endsWith('/region')) return reply(200, { camera: id, region: this.regions.get(id) ?? null });
    if (method === 'GET' && path.endsWith('/frame')) {
      const jpeg = this.frames.get(id);
      return jpeg ? reply(200, jpeg, 'image/jpeg') : error(503, 'frame_unavailable', 'Desktop has no current frame from this camera.');
    }
    const proposal = /^\/desktop\/v1\/proposals\/([0-9a-f]{32})$/.exec(path);
    if (proposal) {
      const entry = this.proposals.get(proposal[1]);
      if (!entry) return error(404, 'unsupported_operation', 'Unknown proposal.');
      entry.polls++;
      const finished = entry.polls > this.proposalOutcome.pendingPolls;
      const status = finished ? entry.final : entry.polls > 1 ? 'confirmed' : 'pending';
      return reply(200, { proposal: entry.id, status, detail: finished ? entry.detail : '' });
    }
    if ((method === 'PUT' || method === 'DELETE') && path.endsWith('/extension') || method === 'POST' && path.endsWith('/cleanup/execute')) {
      const entry: Proposal = { id: randomBytes(16).toString('hex'), method, path: record.path, body: record.body.toString(), polls: 0,
        final: this.proposalOutcome.status, detail: this.proposalOutcome.detail };
      this.proposals.set(entry.id, entry);
      return reply(202, { proposal: entry.id, status: 'pending' });
    }
    if (method === 'GET' && path === '/cameras') return reply(200, this.cameras);
    if (method === 'GET' && path === '/version') return reply(200, { version: 'fake' });
    if (method === 'GET' && path === '/framelab/v1/capabilities') return reply(200, this.capabilities);
    if (method === 'GET' && path === '/framelab/v1/state') return reply(200, this.state);
    if (method === 'GET' && path === '/framelab/v1/packages') return reply(200, this.packages);
    if (method === 'GET' && path === '/digital-io' && this.digitalIO) return reply(200, this.digitalIO);
    return error(404, 'device_error', `no fake answer for ${method} ${path}`);
  }

  private upgrade(request: IncomingMessage, socket: Socket) {
    const url = new URL(request.url ?? '/', 'ws://127.0.0.1');
    const authorized = url.searchParams.get('access_token') === this.token && request.headers.origin === undefined
      && request.headers.host === `127.0.0.1:${this.wsPort}`;
    this.upgrades.push({ path: url.pathname, query: url.searchParams, authorized });
    if (!authorized) { socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return; }
    const key = String(request.headers['sec-websocket-key']);
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (data: Buffer) => {
      // A client close frame (opcode 8) is answered and the connection ends; other messages are ignored.
      if ((data[0] & 0x0f) === 8) socket.end(frame(Buffer.alloc(0), 8));
    });
    socket.on('error', () => {});
    if (/\/preview$/.test(url.pathname) && this.preview) socket.write(frame(this.preview, 2));
  }
}

/** Starts a fake gateway; the caller closes it. */
export async function startGateway(): Promise<FakeGateway> {
  const gateway = await new FakeGateway().start();
  assert.ok(gateway.port && gateway.wsPort);
  return gateway;
}

/** Records every fetch URL in this process so tests can assert nothing left loopback. */
export function watchFetch(): { urls: string[]; restore: () => void } {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return original(input, init);
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

/** A gateway client whose discovery file points at a plain device-shaped test server (no token check). */
export function clientForServer(port: number, wsPort = port): { device: DeviceClient; cleanup: () => void } {
  const directory = mkdtempSync(join(tmpdir(), 'framelab-gateway-'));
  const file = join(directory, 'framelab-gateway.json');
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, ws_url: `ws://127.0.0.1:${wsPort}`, token: 'test-token', pid: process.pid }));
  return { device: new DeviceClient(new Gateway({ discoveryFile: file, pollMs: 5 })), cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
