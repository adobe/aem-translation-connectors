/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

import assert from 'node:assert';
import {
  createEgress, isAllowedOrigin, isAllowedUrl, parseEnvelope,
} from '../../src/dev/gateway.js';

const MB = 1024 * 1024;
const API = 'https://api.example.com/v1/jobs';
const TOKEN_URL = 'https://auth.example.com/authenticate';

const BEARER = {
  id: 'vendor',
  version: '1.0.0',
  egressHosts: ['api.example.com'],
  auth: { profile: 'bearer-static', credentials: [{ name: 'token', required: true }] },
};

const TOKEN_EXCHANGE = {
  id: 'vendor',
  version: '1.0.0',
  egressHosts: ['api.example.com', 'auth.example.com'],
  auth: {
    profile: 'token-exchange',
    tokenUrl: TOKEN_URL,
    credentials: [{ name: 'user', required: true }, { name: 'secret', required: true }],
    tokenRequest: { body: { userIdentifier: '{{user}}', userSecret: '{{secret}}' } },
    tokenResponse: { accessToken: '/data/accessToken', expiresIn: '/data/expiresIn' },
  },
};

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function token(accessToken, expiresIn = 3600) {
  return json({ data: { accessToken, expiresIn } });
}

function hang(call) {
  return new Promise((resolve, reject) => {
    call.signal.addEventListener('abort', () => reject(call.signal.reason));
  });
}

function envelope(overrides = {}) {
  const { request, ...rest } = overrides;
  return {
    connector: { id: 'vendor', version: '1.0.0' },
    scope: { org: 'org', site: 'site', locations: ['/de'] },
    request: { url: API, method: 'GET', ...request },
    credentials: { token: 'secret-token' },
    ...rest,
  };
}

function setup(routes, manifest = BEARER, now = Date.now) {
  const calls = [];
  const logs = [];
  const fetch = async (url, init) => {
    const call = { ...init, url: String(url), headers: new Headers(init.headers) };
    calls.push(call);
    const handler = routes[`${init.method} ${call.url}`];
    if (!handler) {
      throw new TypeError('fetch failed');
    }
    return handler(call, calls.filter((c) => c.url === call.url).length);
  };
  const egress = createEgress({
    fetch, getManifest: () => manifest, log: (line) => logs.push(line), now,
  });
  return { egress, calls, logs };
}

async function rejects(promise, status, code) {
  await assert.rejects(promise, (e) => {
    assert.strictEqual(e.code, code, e.message);
    assert.strictEqual(e.status, status);
    return true;
  });
}

describe('dev gateway', () => {
  describe('isAllowedUrl', () => {
    const allowed = (url, hosts = ['api.example.com', '*.vendor.com']) => isAllowedUrl(new URL(url), hosts);

    it('allows https to an egress host', () => {
      assert.strictEqual(allowed('https://api.example.com/v1?x=1'), true);
      assert.strictEqual(allowed('https://eu.vendor.com/v1'), true);
    });

    it('denies other hosts, http, ports, and user info', () => {
      [
        'https://other.example.com/',
        'https://vendor.com/',
        'http://api.example.com/',
        'https://api.example.com:8443/',
        'https://u:p@api.example.com/',
      ].forEach((url) => assert.strictEqual(allowed(url), false, url));
    });

    it('denies IP literals, single labels, and reserved names', () => {
      const hosts = ['localhost', '*.localhost', 'intranet', '*.local', '*.internal', '*.test', '127.0.0.1'];
      [
        'https://localhost/',
        'https://a.localhost/',
        'https://intranet/',
        'https://printer.local/',
        'https://db.internal/',
        'https://x.test/',
        'https://127.0.0.1/',
        'https://[::1]/',
      ].forEach((url) => assert.strictEqual(allowed(url, hosts), false, url));
    });
  });

  describe('isAllowedOrigin', () => {
    it('allows da.live, aem.page, aem.live, and localhost', () => {
      [
        'https://da.live',
        'https://main--da-live--adobe.da.live',
        'https://main--site--org.aem.page',
        'https://main--site--org.aem.live',
        'http://localhost:3000',
        'http://localhost',
      ].forEach((origin) => assert.strictEqual(isAllowedOrigin(origin), true, origin));
    });

    it('denies other origins', () => {
      [
        'https://evil.com',
        'http://da.live',
        'https://da.live.evil.com',
        'https://evilda.live',
        'https://aem.page',
        'https://localhost:3000',
        'http://127.0.0.1:3000',
        'null',
      ].forEach((origin) => assert.strictEqual(isAllowedOrigin(origin), false, origin));
    });
  });

  describe('parseEnvelope', () => {
    it('caps the deadline at 30 s', () => {
      assert.strictEqual(parseEnvelope(envelope({ deadlineMs: 60_000 })).deadlineMs, 30_000);
      assert.strictEqual(parseEnvelope(envelope({ deadlineMs: 500 })).deadlineMs, 500);
      assert.strictEqual(parseEnvelope(envelope()).deadlineMs, 30_000);
    });

    it('rounds a fractional deadline up to whole ms', () => {
      assert.strictEqual(parseEnvelope(envelope({ deadlineMs: 0.5 })).deadlineMs, 1);
    });
  });

  describe('egress', () => {
    it('forwards the request with auth and strips headers', async () => {
      const { egress, calls } = setup({
        [`POST ${API}`]: () => json({ ok: true }, 201, { 'set-cookie': 'a=b', 'x-request-id': 'r-1' }),
      });
      const result = await egress(envelope({
        request: {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Host: 'evil.com',
            Authorization: 'Bearer forged',
            Cookie: 'c=d',
            Connection: 'keep-alive',
            'X-Trace': 't-1',
          },
          body: '{"a":1}',
        },
      }));
      assert.deepStrictEqual(result, {
        status: 201,
        headers: { 'content-type': 'application/json', 'x-request-id': 'r-1' },
        body: '{"ok":true}',
      });
      const [call] = calls;
      assert.strictEqual(call.redirect, 'manual');
      assert.strictEqual(String(call.body), '{"a":1}');
      assert.deepStrictEqual(Object.fromEntries(call.headers), {
        authorization: 'Bearer secret-token',
        'content-type': 'application/json',
        'x-trace': 't-1',
      });
    });

    it('decodes a base64 request body', async () => {
      const { egress, calls } = setup({ [`PUT ${API}`]: () => new Response(null, { status: 204 }) });
      const body = Buffer.from([0, 255, 1]).toString('base64');
      const result = await egress(envelope({ request: { method: 'PUT', body, bodyEncoding: 'base64' } }));
      assert.deepStrictEqual(result, { status: 204, headers: {}, body: '' });
      assert.deepStrictEqual([...calls[0].body], [0, 255, 1]);
    });

    it('returns binary bodies as base64 and text bodies as text', async () => {
      const types = ['text/html; charset=utf-8', 'application/xml', 'application/problem+json'];
      const { egress } = setup({
        [`GET ${API}`]: () => new Response(new Uint8Array([0, 255, 1]), {
          headers: { 'content-type': 'application/zip' },
        }),
        ...Object.fromEntries(types.map((type, i) => [
          `GET ${API}/${i}`,
          () => new Response('ü', { headers: { 'content-type': type } }),
        ])),
      });
      const binary = await egress(envelope());
      assert.strictEqual(binary.body, Buffer.from([0, 255, 1]).toString('base64'));
      assert.strictEqual(binary.bodyEncoding, 'base64');
      const texts = await Promise.all(types.map((type, i) => egress(envelope({
        request: { url: `${API}/${i}` },
      }))));
      texts.forEach((text) => {
        assert.strictEqual(text.body, 'ü');
        assert.strictEqual(text.bodyEncoding, undefined);
      });
    });

    it('returns a redirect without following it', async () => {
      const { egress, calls } = setup({
        [`GET ${API}`]: () => new Response(null, { status: 302, headers: { location: 'https://other.com/' } }),
      });
      const result = await egress(envelope());
      assert.strictEqual(result.status, 302);
      assert.strictEqual(result.headers.location, 'https://other.com/');
      assert.strictEqual(calls.length, 1);
    });

    it('rejects invalid envelopes with invalid-request', async () => {
      const cases = [
        null,
        envelope({ connector: {} }),
        envelope({ request: { url: 'not a url' } }),
        envelope({ request: { method: 'TRACE' } }),
        envelope({ request: { headers: { a: 1 } } }),
        envelope({ request: { headers: ['a'] } }),
        envelope({ request: { method: 'POST', body: { a: 1 } } }),
        envelope({ request: { method: 'POST', body: 'x', bodyEncoding: 'hex' } }),
        envelope({ request: { method: 'GET', body: 'x' } }),
        envelope({ credentials: 'secret' }),
        envelope({ credentials: { token: 1 } }),
        envelope({ deadlineMs: -1 }),
      ];
      const { egress, calls } = setup({});
      await Promise.all(cases.map((body) => rejects(egress(body), 400, 'invalid-request')));
      assert.strictEqual(calls.length, 0);
    });

    it('denies a connector that is not the served one', async () => {
      const { egress } = setup({});
      await rejects(egress(envelope({ connector: { id: 'other' } })), 403, 'connector-not-allowed');
    });

    it('denies URLs outside the egress policy', async () => {
      const { egress, calls } = setup({});
      const urls = ['http://api.example.com/v1', 'https://other.example.com/v1'];
      await Promise.all(urls.map((url) => rejects(egress(envelope({ request: { url } })), 403, 'egress-denied')));
      assert.strictEqual(calls.length, 0);
    });

    it('fails with secret-missing when a required credential is missing', async () => {
      const { egress } = setup({});
      await rejects(egress(envelope({ credentials: {} })), 409, 'secret-missing');
      await rejects(egress(envelope({ credentials: undefined })), 409, 'secret-missing');
    });

    it('caps request and response bodies at 10 MB', async () => {
      const big = new Uint8Array(10 * MB + 1);
      const { egress, calls } = setup({
        [`GET ${API}`]: () => new Response(big, { headers: { 'content-type': 'application/octet-stream' } }),
      });
      const body = Buffer.from(big).toString('base64');
      await rejects(egress(envelope({ request: { method: 'POST', body, bodyEncoding: 'base64' } })), 413, 'payload-too-large');
      assert.strictEqual(calls.length, 0);
      await rejects(egress(envelope()), 413, 'payload-too-large');
    });

    it('times out at deadlineMs', async () => {
      const { egress } = setup({ [`GET ${API}`]: hang });
      await rejects(egress(envelope({ deadlineMs: 20 })), 504, 'vendor-timeout');
    });

    it('maps a network failure to vendor-unreachable', async () => {
      const { egress } = setup({});
      await rejects(egress(envelope()), 502, 'vendor-unreachable');
    });

    it('logs calls without credentials or auth headers', async () => {
      const { egress, logs } = setup({
        [`POST ${TOKEN_URL}`]: () => token('access-1'),
        [`GET ${API}`]: () => json({}),
      }, TOKEN_EXCHANGE);
      await egress(envelope({ credentials: { user: 'user-1', secret: 'secret-1' } }));
      await rejects(egress(envelope({ credentials: { user: 'user-1' } })), 409, 'secret-missing');
      assert.match(logs[0], /^egress vendor@1\.0\.0 GET api\.example\.com 200 \d+ms$/);
      assert.match(logs[1], /^egress vendor@1\.0\.0 GET api\.example\.com secret-missing \d+ms$/);
      logs.forEach((line) => assert.doesNotMatch(line, /user-1|secret-1|access-1/));
    });
  });

  describe('static auth profiles', () => {
    async function headersFor(auth, credentials) {
      const { egress, calls } = setup({ [`GET ${API}`]: () => json({}) }, { ...BEARER, auth });
      await egress(envelope({ credentials }));
      return Object.fromEntries(calls[0].headers);
    }

    it('sets the api key header', async () => {
      const auth = { profile: 'api-key-header', header: 'X-Api-Key', credentials: [{ name: 'key' }] };
      assert.deepStrictEqual(await headersFor(auth, { key: 'k-1' }), { 'x-api-key': 'k-1' });
    });

    it('sets a static bearer token', async () => {
      const auth = { profile: 'bearer-static', credentials: [{ name: 'token' }] };
      assert.deepStrictEqual(await headersFor(auth, { token: 't-1' }), { authorization: 'Bearer t-1' });
    });

    it('sets basic auth', async () => {
      const auth = { profile: 'basic', credentials: [{ name: 'user' }, { name: 'password' }] };
      assert.deepStrictEqual(await headersFor(auth, { user: 'u', password: 'p:w' }), {
        authorization: `Basic ${btoa('u:p:w')}`,
      });
    });

    it('fails with secret-missing when an optional profile credential is not set', async () => {
      const auth = { profile: 'bearer-static', credentials: [{ name: 'token' }] };
      await rejects(headersFor(auth, {}), 409, 'secret-missing');
    });

    it('fails with invalid-request for profiles it does not support', async () => {
      const auth = { profile: 'oauth-client-credentials', credentials: [{ name: 'id' }] };
      await assert.rejects(headersFor(auth, { id: 'x' }), (e) => {
        assert.strictEqual(e.code, 'invalid-request');
        assert.match(e.message, /oauth-client-credentials is not supported by the dev gateway/);
        return true;
      });
    });
  });

  describe('token-exchange', () => {
    const CREDENTIALS = { user: 'u-1', secret: 's-1' };

    function exchange(signIn, now) {
      return setup({
        [`POST ${TOKEN_URL}`]: signIn,
        [`GET ${API}`]: (call, n) => (call.headers.get('authorization') === 'Bearer stale'
          ? json({}, 401) : json({ n })),
      }, TOKEN_EXCHANGE, now);
    }

    function bearers(calls) {
      return calls.filter((c) => c.url === API).map((c) => c.headers.get('authorization'));
    }

    it('signs in with the token request and sends a bearer token', async () => {
      const { egress, calls } = exchange(() => token('a-1'));
      await egress(envelope({ credentials: CREDENTIALS }));
      const [signIn] = calls;
      assert.strictEqual(signIn.redirect, 'manual');
      assert.strictEqual(signIn.headers.get('content-type'), 'application/json');
      assert.deepStrictEqual(JSON.parse(signIn.body), { userIdentifier: 'u-1', userSecret: 's-1' });
      assert.deepStrictEqual(bearers(calls), ['Bearer a-1']);
    });

    it('caches the token per connector and credentials until 60 s before expiry', async () => {
      let clock = 1_000_000;
      const { egress, calls } = exchange((call, n) => token(`a-${n}`, 120), () => clock);
      await egress(envelope({ credentials: CREDENTIALS }));
      clock += 59_000;
      await egress(envelope({ credentials: CREDENTIALS }));
      await egress(envelope({ credentials: { ...CREDENTIALS, secret: 's-2' } }));
      clock += 2_000;
      await egress(envelope({ credentials: CREDENTIALS }));
      assert.deepStrictEqual(bearers(calls), ['Bearer a-1', 'Bearer a-1', 'Bearer a-2', 'Bearer a-3']);
    });

    it('does not cache a token without expiresIn', async () => {
      const { egress, calls } = exchange((call, n) => json({ data: { accessToken: `a-${n}` } }));
      await egress(envelope({ credentials: CREDENTIALS }));
      await egress(envelope({ credentials: CREDENTIALS }));
      assert.deepStrictEqual(bearers(calls), ['Bearer a-1', 'Bearer a-2']);
    });

    it('drops cached tokens after a vendor 401', async () => {
      const { egress, calls } = exchange((call, n) => token(n === 1 ? 'stale' : 'a-2'));
      assert.strictEqual((await egress(envelope({ credentials: CREDENTIALS }))).status, 401);
      assert.strictEqual((await egress(envelope({ credentials: CREDENTIALS }))).status, 200);
      assert.deepStrictEqual(bearers(calls), ['Bearer stale', 'Bearer a-2']);
    });

    it('maps sign-in failures to auth-failed', async () => {
      const cases = [
        () => json({ error: 'bad' }, 401),
        () => new Response(null, { status: 302, headers: { location: 'https://evil.com' } }),
        () => new Response('not json'),
        () => json({ data: {} }),
      ];
      await Promise.all(cases.map(async (signIn) => {
        const { egress } = exchange(signIn);
        await rejects(egress(envelope({ credentials: CREDENTIALS })), 502, 'auth-failed');
      }));
    });

    it('denies a token URL outside the egress policy', async () => {
      const { egress, calls } = setup({}, { ...TOKEN_EXCHANGE, egressHosts: ['api.example.com'] });
      await rejects(egress(envelope({ credentials: CREDENTIALS })), 403, 'egress-denied');
      assert.strictEqual(calls.length, 0);
    });

    it('times out a slow sign-in at the deadline', async () => {
      const { egress } = exchange(hang);
      await rejects(egress(envelope({ credentials: CREDENTIALS, deadlineMs: 20 })), 504, 'vendor-timeout');
    });
  });
});
