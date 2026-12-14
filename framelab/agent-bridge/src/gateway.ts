// The only way this bridge reaches a device: the ThorVision Desktop gateway on loopback.
//
// Desktop writes ~/.thorvision/framelab-gateway.json ({url, ws_url, token, pid, started}) while a
// FrameLab device is connected. The file is read again for every call because Desktop may restart
// with a new port and token. No other module reads that file or builds a gateway URL.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DESKTOP_NOT_RUNNING = 'ThorVision Desktop is not running';
const NOT_RUNNING_TEXT = `${DESKTOP_NOT_RUNNING}. Start ThorVision Desktop and connect the device there, then try again.`;
export const DEVICE_URL_REJECTED = 'FrameLab no longer takes a device address. Start ThorVision Desktop and connect the device there; '
  + 'the FrameLab tools reach the device through ThorVision Desktop.';

/** Every failure of a gateway call: `code` is the gateway's error code (spec 3.4) or one of
 * `desktop_not_running` / `desktop_unreachable` for failures before an answer arrived. `detail`
 * is the plain text for the agent; for `device_error` it is the device's own message, unchanged. */
export class GatewayError extends Error {
  readonly detail: string;
  constructor(readonly status: number, message: string, readonly code = 'device_error') {
    super(message);
    this.detail = message;
  }
}

export function desktopNotRunning(): GatewayError {
  return new GatewayError(0, NOT_RUNNING_TEXT, 'desktop_not_running');
}

export interface Discovery { url: string; wsUrl: string; token: string; pid: number }

/** Discovery file location; THORVISION_GATEWAY_FILE overrides it (tests). */
export function discoveryPath(): string {
  return process.env.THORVISION_GATEWAY_FILE || join(homedir(), '.thorvision', 'framelab-gateway.json');
}

/** Accepts only `<scheme>://127.0.0.1:<port>` (an optional trailing slash), nothing else. */
export function loopbackOrigin(value: unknown, scheme: 'http' | 'ws'): string {
  const match = typeof value === 'string' ? new RegExp(`^${scheme}://127\\.0\\.0\\.1:(\\d{1,5})/?$`).exec(value) : null;
  const port = match ? Number(match[1]) : 0;
  if (!match || port < 1 || port > 65535) throw new Error(`gateway ${scheme === 'http' ? 'url' : 'ws_url'} must be ${scheme}://127.0.0.1:<port>`);
  return `${scheme}://127.0.0.1:${port}`;
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Missing, unreadable or invalid file, or a dead pid: Desktop is not running. */
export function readDiscovery(path = discoveryPath(), alive: (pid: number) => boolean = processAlive): Discovery {
  let value: any;
  try { value = JSON.parse(readFileSync(path, 'utf8')); } catch { throw desktopNotRunning(); }
  try {
    if (!value || typeof value !== 'object' || typeof value.token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(value.token)
        || !Number.isSafeInteger(value.pid) || value.pid <= 0) throw new Error('invalid discovery file');
    const discovery = { url: loopbackOrigin(value.url, 'http'), wsUrl: loopbackOrigin(value.ws_url, 'ws'), token: value.token, pid: value.pid };
    if (!alive(discovery.pid)) throw new Error('Desktop process ended');
    return discovery;
  } catch { throw desktopNotRunning(); }
}

// Spec 3.2: the complete route table. The bridge refuses to send anything else.
const CAMERA = '[^/?#]+';
const ROUTES: [string, RegExp][] = [
  ['GET', /^\/framelab\/v1\/(capabilities|state|packages)$/],
  ['GET', /^\/framelab\/v1\/jobs\/[A-Za-z0-9._-]+$/],
  ['GET', /^\/(cameras|version|digital-io)$/],
  ['POST', /^\/framelab\/v1\/packages$/],
  ['POST', /^\/framelab\/v1\/packages\/[0-9a-f]{64}\/(prepare|test)$/],
  ['PUT', /^\/digital-io\/outputs$/],
  ['PUT', new RegExp(`^/framelab/v1/cameras/${CAMERA}/extension$`)],
  ['DELETE', new RegExp(`^/framelab/v1/cameras/${CAMERA}/extension\\?revision=\\d+$`)],
  ['POST', /^\/framelab\/v1\/cleanup\/(plan|execute)$/],
  ['GET', /^\/desktop\/v1\/status$/],
  ['GET', new RegExp(`^/desktop/v1/cameras/${CAMERA}/(region|frame)$`)],
  ['GET', /^\/desktop\/v1\/proposals\/[0-9a-f]{32}$/],
  ['POST', /^\/desktop\/v1\/focus$/],
];
const WS_ROUTES = [new RegExp(`^/framelab/v1/cameras/${CAMERA}/preview$`), /^\/framelab\/v1\/jobs\/[A-Za-z0-9._-]+\/proxy$/];

export function allowedRoute(method: string, path: string): boolean {
  return ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

export interface GatewayResponse { status: number; contentType: string; body: Buffer }
export interface RequestOptions {
  body?: Buffer | string;
  /** Defaults to application/json for strings and application/octet-stream for bytes. */
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export type ProposalStatus = 'done' | 'declined' | 'expired' | 'stale' | 'failed' | 'unknown';
export interface ProposalOutcome { proposal: string; status: ProposalStatus; detail: string; message: string }

const PROPOSAL_WORDS: Record<ProposalStatus, string> = {
  done: 'Done: the user confirmed the change in ThorVision Desktop and the device carried it out.',
  declined: 'Declined by the user in ThorVision Desktop. Nothing was changed.',
  expired: 'Expired: nobody confirmed the change in ThorVision Desktop within 5 minutes. Nothing was changed.',
  stale: 'Not applied (stale): the state changed before the user confirmed it. Nothing was changed.',
  failed: 'Failed after the user confirmed it in ThorVision Desktop.',
  unknown: 'The outcome is unknown: ThorVision Desktop did not report a final status in time. Check ThorVision Desktop.',
};

export function proposalMessage(status: ProposalStatus, detail: string): string {
  const words = PROPOSAL_WORDS[status];
  if (status === 'failed') return detail ? `Failed after the user confirmed it in ThorVision Desktop: ${detail}` : words;
  return detail && status !== 'done' ? `${words} ${detail}` : words;
}

export interface GatewayOptions {
  /** Discovery file; defaults to discoveryPath() on every call. */
  discoveryFile?: string;
  alive?: (pid: number) => boolean;
  /** Proposal polling interval and limit (5 minutes + 10 s). */
  pollMs?: number;
  proposalLimitMs?: number;
}

export class Gateway {
  constructor(private readonly options: GatewayOptions = {}) {}

  discovery(): Discovery {
    return readDiscovery(this.options.discoveryFile ?? discoveryPath(), this.options.alive);
  }

  /** One authenticated HTTP request. A 401 re-reads the discovery file and retries once (the gateway
   * refuses an unauthenticated request before anything reaches the device, so this is never a
   * repeated device write). Connection refused or a second 401 means Desktop is not running. */
  async request(method: string, path: string, options: RequestOptions = {}): Promise<GatewayResponse> {
    if (!allowedRoute(method, path)) throw new GatewayError(404, `${method} ${path} is not a ThorVision Desktop gateway route.`, 'unsupported_operation');
    let first: Discovery | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const discovery = this.discovery();
      if (attempt === 1 && first && discovery.token === first.token && discovery.url === first.url) throw desktopNotRunning();
      first = discovery;
      const response = await this.send(discovery, method, path, options);
      if (response.status === 401) continue;
      return response;
    }
    throw desktopNotRunning();
  }

  private async send(discovery: Discovery, method: string, path: string, options: RequestOptions): Promise<GatewayResponse> {
    const { body } = options;
    const contentType = body === undefined || body === '' ? undefined
      : options.contentType ?? (typeof body === 'string' ? 'application/json' : 'application/octet-stream');
    let response: Response;
    try {
      // fetch sends no Origin header; the gateway refuses requests that carry one.
      response = await fetch(discovery.url + path, {
        method,
        body: body === undefined || body === '' ? undefined : typeof body === 'string' ? body : new Uint8Array(body),
        headers: { ...options.headers, authorization: `Bearer ${discovery.token}`, ...(contentType ? { 'content-type': contentType } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
      });
    } catch (error) {
      if (refused(error)) throw desktopNotRunning();
      const write = method !== 'GET';
      throw new GatewayError(0, write
        ? `ThorVision Desktop did not answer (${reason(error)}); the outcome of this change is uncertain. Do not resend automatically.`
        : `ThorVision Desktop did not answer: ${reason(error)}`, 'desktop_unreachable');
    }
    let bytes: Buffer;
    try { bytes = Buffer.from(await response.arrayBuffer()); }
    catch (error) { throw new GatewayError(0, `ThorVision Desktop answer was cut off: ${reason(error)}`, 'desktop_unreachable'); }
    return { status: response.status, contentType: response.headers.get('content-type') ?? '', body: bytes };
  }

  /** JSON request; any non-2xx answer becomes a GatewayError with the gateway's code and detail. */
  async json(method: string, path: string, options: RequestOptions = {}): Promise<any> {
    const response = await this.request(method, path, options);
    const value = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) throw errorOf(response.status, value);
    return value;
  }

  /** Bytes of a 2xx answer (frames); errors as json(). */
  async bytes(method: string, path: string, options: RequestOptions = {}): Promise<GatewayResponse> {
    const response = await this.request(method, path, options);
    if (response.status < 200 || response.status >= 300) throw errorOf(response.status, parseJson(response.body));
    return response;
  }

  /** Opens an authenticated WebSocket on ws_url. `query` adds route parameters (the job proxy token). */
  openWebSocket(path: string, query: Record<string, string> = {}): WebSocket {
    if (!WS_ROUTES.some(pattern => pattern.test(path))) throw new GatewayError(404, `${path} is not a gateway WebSocket route.`, 'unsupported_operation');
    const discovery = this.discovery();
    const search = new URLSearchParams({ ...query, access_token: discovery.token });
    return new WebSocket(`${discovery.wsUrl}${path}?${search}`);
  }

  /** Sends a change that needs the user's confirmation in Desktop and waits for the final status. */
  async propose(method: string, path: string, options: RequestOptions = {}, signal?: AbortSignal): Promise<ProposalOutcome> {
    const answer = await this.json(method, path, options);
    if (typeof answer?.proposal !== 'string' || !/^[0-9a-f]{32}$/.test(answer.proposal))
      throw new GatewayError(502, 'ThorVision Desktop did not return a proposal for this change.', 'invalid_response');
    return this.awaitProposal(answer.proposal, signal);
  }

  /** Polls GET /desktop/v1/proposals/{id} about once a second until it leaves pending/confirmed. */
  async awaitProposal(id: string, signal?: AbortSignal): Promise<ProposalOutcome> {
    const deadline = Date.now() + (this.options.proposalLimitMs ?? 310000);
    for (;;) {
      signal?.throwIfAborted();
      const value = await this.json('GET', `/desktop/v1/proposals/${id}`);
      const status = String(value?.status ?? '');
      const detail = typeof value?.detail === 'string' ? value.detail : '';
      if (status !== 'pending' && status !== 'confirmed') {
        const known = (['done', 'declined', 'expired', 'stale', 'failed'] as string[]).includes(status) ? status as ProposalStatus : 'unknown';
        const text = known === 'unknown' && status ? `${detail} (status ${status})`.trim() : detail;
        return { proposal: id, status: known, detail: text, message: proposalMessage(known, text) };
      }
      if (Date.now() >= deadline) return { proposal: id, status: 'unknown', detail: '', message: proposalMessage('unknown', '') };
      await new Promise(resolve => setTimeout(resolve, this.options.pollMs ?? 1000));
    }
  }
}

function parseJson(body: Buffer): any {
  const text = body.toString('utf8');
  try { return text ? JSON.parse(text) : null; } catch { return { error: 'invalid_response', detail: text.slice(0, 500) }; }
}

function errorOf(status: number, value: any): GatewayError {
  const code = typeof value?.error === 'string' && value.error ? value.error : 'device_error';
  const detail = typeof value?.detail === 'string' && value.detail ? value.detail
    : typeof value?.error === 'string' && code === 'device_error' ? value.error : `HTTP ${status}`;
  return new GatewayError(status, detail, code);
}

function reason(error: unknown): string {
  const cause = (error as { cause?: { message?: string } })?.cause?.message;
  return cause || (error instanceof Error ? error.message : String(error));
}

function refused(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } })?.cause?.code;
  return code === 'ECONNREFUSED';
}
