import assert from 'node:assert/strict';
import { it } from 'node:test';
import { browserCommand, openInBrowser } from '../open-browser.js';

const link = 'http://localhost:51234/#0123456789abcdef';

it('passes the link to each platform opener as a single argument, without a shell', () => {
  assert.deepEqual(browserCommand(link, 'win32'), ['rundll32.exe', ['url.dll,FileProtocolHandler', link]]);
  assert.deepEqual(browserCommand(link, 'darwin'), ['open', [link]]);
  assert.deepEqual(browserCommand(link, 'linux'), ['xdg-open', [link]]);
});

it('opens only this PC’s own FrameLab links', async () => {
  for (const other of ['https://example.com/#x', 'http://192.168.1.5:8000/#x', 'file:///C:/Windows/notepad.exe', 'http://localhost.evil.test/'])
    assert.equal(await openInBrowser(other), false, other);
});
