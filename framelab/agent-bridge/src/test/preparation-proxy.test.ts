import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeProxyChunk, validateProxyTarget } from '../preparation-proxy.js';

describe('preparation proxy boundaries', () => {
  it('permits only repository HTTPS connections, never private or arbitrary destinations', () => {
    assert.deepEqual(validateProxyTarget('1', 'PyPI.org', 443), { id: '1', host: 'pypi.org', port: 443 });
    for (const host of ['127.0.0.1', 'localhost', 'pypi.org.attacker.example', 'example.com', 'user@pypi.org'])
      assert.throws(() => validateProxyTarget('1', host, 443));
    for (const port of [80, 22, '443', undefined]) assert.throws(() => validateProxyTarget('1', 'pypi.org', port));
    assert.throws(() => validateProxyTarget('../connection', 'pypi.org', 443));
  });

  it('round-trips bounded binary data and rejects oversized/noncanonical data', () => {
    const bytes = Buffer.alloc(48 * 1024, 0xa5);
    assert.deepEqual(decodeProxyChunk(bytes.toString('base64')), bytes);
    for (const value of [Buffer.alloc(48 * 1024 + 1).toString('base64'), 'a', 'a===', '%%%=', null, {}, 'YQ==\n'])
      assert.throws(() => decodeProxyChunk(value));
  });
});
