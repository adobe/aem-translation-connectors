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
  mkdir, mkdtemp, rm, writeFile,
} from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startDevGateway } from '../../src/dev/server.js';

const ORIGIN = 'https://da.live';
const API = 'https://api.example.com/v1/jobs';

function source(marker) {
  return `const MARKER = '${marker}';
export default {
  async languages() { return { pairs: 'any', marker: MARKER }; },
  async submit({ targets }) { return { state: {}, jobs: [{ id: 'j', targets }] }; },
  async status({ state }) { return { state, items: [] }; },
  async fetch({ state }) { return { state, items: [] }; },
};
`;
}

const MANIFEST = {
  id: 'tmp',
  name: 'Tmp',
  egressHosts: ['api.example.com'],
  auth: { profile: 'bearer-static', credentials: [{ name: 'token', required: true }] },
  capabilities: {
    cancel: false, maxBatchItems: 1, maxBatchBytes: 1000, formats: ['html'],
  },
};

async function until(check, end = Date.now() + 5000) {
  if (await check()) {
    return;
  }
  if (Date.now() > end) {
    assert.fail('timed out');
  }
  await sleep(20);
  await until(check, end);
}

function statusWithHost(host, url) {
  return new Promise((resolve, reject) => {
    const target = new URL('/connector/connector.json', url);
    request(target, { headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject).end();
  });
}

describe('dev gateway server', () => {
  let dir;
  let gateway;
  let logs;
  let calls;

  async function start(routes = {}) {
    logs = [];
    calls = [];
    gateway = await startDevGateway({
      dir,
      port: 0,
      debounceMs: 10,
      log: (line) => logs.push(line),
      fetch: async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init.headers) });
        return routes[`${init.method} ${url}`]();
      },
    });
    return gateway;
  }

  function get(path, origin = ORIGIN) {
    return fetch(`${gateway.url}${path}`, { headers: origin ? { origin } : {} });
  }

  function post(body, origin = ORIGIN) {
    return fetch(`${gateway.url}/egress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  async function text(path) {
    return (await get(path)).text();
  }

  async function change(file, content, check) {
    await until(async () => {
      await writeFile(join(dir, file), content);
      await sleep(50);
      return check();
    });
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'connector-dev-'));
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'connector.json'), JSON.stringify(MANIFEST));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'tmp', version: '2.3.4' }));
    await writeFile(join(dir, 'src', 'connector.js'), source('one'));
  });

  afterEach(async () => {
    await gateway?.close();
    gateway = undefined;
    await rm(dir, { recursive: true });
  });

  it('builds the connector and binds 127.0.0.1', async () => {
    await start();
    assert.match(gateway.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.strictEqual(gateway.manifest().id, 'tmp');
    assert.strictEqual(gateway.manifest().version, '2.3.4');
  });

  it('fails to start when the first build fails', async () => {
    await writeFile(join(dir, 'connector.json'), '{}');
    await assert.rejects(start(), /connector.json/);
  });

  it('serves the built manifest and bundle with CORS', async () => {
    await start();
    const json = await get('/connector/connector.json');
    assert.strictEqual(json.status, 200);
    assert.strictEqual(json.headers.get('access-control-allow-origin'), ORIGIN);
    assert.strictEqual(json.headers.get('cache-control'), 'no-store');
    assert.match(json.headers.get('content-type'), /^application\/json/);
    const manifest = await json.json();
    assert.strictEqual(manifest.integrity, gateway.manifest().integrity);
    const js = await get('/connector/connector.js');
    assert.match(js.headers.get('content-type'), /^text\/javascript/);
    assert.match(await js.text(), /one/);
  });

  it('rebuilds when src or connector.json changes', async () => {
    await start();
    await change('src/connector.js', source('two'), async () => /two/.test(await text('/connector/connector.js')));
    const renamed = JSON.stringify({ ...MANIFEST, name: 'Renamed' });
    await change('connector.json', renamed, async () => JSON.parse(await text('/connector/connector.json')).name === 'Renamed');
  });

  it('keeps the last good build when a rebuild fails', async () => {
    await start();
    await change('src/connector.js', 'export default {', () => logs.some((line) => line.startsWith('build failed')));
    assert.match(await text('/connector/connector.js'), /one/);
    await change('src/connector.js', source('three'), async () => /three/.test(await text('/connector/connector.js')));
  });

  it('answers preflights and allows the private network', async () => {
    await start();
    const res = await fetch(`${gateway.url}/egress`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-private-network': 'true',
      },
    });
    assert.strictEqual(res.status, 204);
    assert.strictEqual(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.match(res.headers.get('access-control-allow-methods'), /POST/);
    assert.match(res.headers.get('access-control-allow-headers'), /content-type/i);
    assert.strictEqual(res.headers.get('access-control-allow-private-network'), 'true');
  });

  it('rejects other origins with 403', async () => {
    await start();
    const evil = 'https://evil.com';
    const responses = await Promise.all([
      get('/connector/connector.js', evil),
      post({}, evil),
      fetch(`${gateway.url}/egress`, { method: 'OPTIONS', headers: { origin: evil } }),
    ]);
    await Promise.all(responses.map(async (res) => {
      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.headers.get('access-control-allow-origin'), null);
      assert.strictEqual((await res.json()).error, 'origin-denied');
    }));
  });

  it('forwards egress and returns the vendor response', async () => {
    await start({ [`GET ${API}`]: () => new Response('{"ok":1}', { headers: { 'content-type': 'application/json' } }) });
    const res = await post({
      connector: { id: 'tmp', version: '2.3.4' },
      scope: { org: 'o', site: 's', locations: [] },
      request: { url: API, method: 'GET' },
      credentials: { token: 't-1' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('access-control-allow-origin'), ORIGIN);
    assert.deepStrictEqual(await res.json(), {
      status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":1}',
    });
    assert.strictEqual(calls[0].headers.get('authorization'), 'Bearer t-1');
  });

  it('returns gateway errors as { error, message }', async () => {
    await start();
    const denied = await post({
      connector: { id: 'other', version: '1.0.0' },
      request: { url: API },
    });
    assert.strictEqual(denied.status, 403);
    assert.strictEqual((await denied.json()).error, 'connector-not-allowed');
    const broken = await post('not json');
    assert.strictEqual(broken.status, 400);
    assert.strictEqual((await broken.json()).error, 'invalid-request');
  });

  it('answers unknown routes with 404', async () => {
    await start();
    assert.strictEqual((await get('/nope')).status, 404);
    assert.strictEqual((await get('/egress')).status, 404);
  });

  it('accepts requests without an Origin', async () => {
    await start();
    assert.strictEqual((await get('/connector/connector.json', null)).status, 200);
    const { port } = new URL(gateway.url);
    assert.strictEqual(await statusWithHost(`localhost:${port}`, gateway.url), 200);
  });

  it('rejects a Host that is not the loopback address', async () => {
    await start();
    const { port } = new URL(gateway.url);
    assert.strictEqual(await statusWithHost(`attacker.example:${port}`, gateway.url), 403);
    assert.strictEqual(await statusWithHost('127.0.0.1:1', gateway.url), 403);
  });

  it('stops watching when the port is taken', async () => {
    const first = await start();
    const { port } = new URL(first.url);
    const second = [];
    await assert.rejects(startDevGateway({
      dir, port: Number(port), debounceMs: 10, log: (line) => second.push(line),
    }), /EADDRINUSE/);
    await change('src/connector.js', source('four'), () => logs.some((line) => line.startsWith('rebuilt')));
    await sleep(100);
    assert.deepStrictEqual(second, []);
  });
});
