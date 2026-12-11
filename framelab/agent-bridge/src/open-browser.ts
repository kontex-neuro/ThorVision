import { spawn } from 'node:child_process';

/** The platform's own URL opener. The link is one argument; no shell parses it. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

/** Opens a FrameLab panel link served by this PC in the default browser. Resolves false when it cannot. */
export function openInBrowser(url: string): Promise<boolean> {
  let link: URL;
  try { link = new URL(url); } catch { return Promise.resolve(false); }
  if (link.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(link.hostname)) return Promise.resolve(false);
  const [command, args] = browserCommand(link.href);
  return new Promise(done => {
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => done(false));
      child.once('spawn', () => { child.unref(); done(true); });
    } catch { done(false); }
  });
}
