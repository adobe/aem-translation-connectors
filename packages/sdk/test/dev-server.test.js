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
import { execFile, spawn } from 'node:child_process';
import {
  mkdir, mkdtemp, readFile, rm, writeFile,
} from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { listConnectors, startDevServer } from '../src/dev/server.js';

const BIN = fileURLToPath(new URL('../bin/connector-dev.js', import.meta.url));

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

function manifest(id) {
  return {
    id,
    name: id,
    egressHosts: ['api.example.com'],
    auth: { profile: 'bearer-static', credentials: [{ name: 'token', required: true }] },
    capabilities: {
      cancel: false, maxBatchItems: 1, maxBatchBytes: 1000, formats: ['html'],
    },
  };
}

async function makeConnector(root, id, version = '1.2.3') {
  const dir = join(root, 'connectors', id);
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'connector.json'), JSON.stringify(manifest(id)));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: id, version }));
  await writeFile(join(dir, 'src', 'connector.js'), source('one'));
  return dir;
}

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

function rawGet(url, path) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    request({ hostname, port, path }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject).end();
  });
}

describe('listConnectors', () => {
  let root;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'connector-dev-'));
    await makeConnector(root, 'beta');
    await makeConnector(root, 'alpha');
    await mkdir(join(root, 'connectors', 'empty'));
    await writeFile(join(root, 'connectors', 'notes.txt'), '');
  });

  afterEach(async () => {
    await rm(root, { recursive: true });
  });

  it('lists every folder with a connector.json, sorted', async () => {
    assert.deepStrictEqual([...(await listConnectors(root)).keys()], ['alpha', 'beta']);
  });

  it('keeps only the requested ids', async () => {
    const dirs = await listConnectors(root, ['beta', 'beta']);
    assert.deepStrictEqual([...dirs], [['beta', join(root, 'connectors', 'beta')]]);
  });

  it('rejects an unknown id', async () => {
    await assert.rejects(listConnectors(root, ['beta', 'empty']), /unknown connector: empty; found alpha, beta/);
  });
});

describe('startDevServer', () => {
  let root;
  let server;
  let logs;

  async function start(ids) {
    logs = [];
    server = await startDevServer({
      root, ids, port: 0, debounceMs: 10, log: (line) => logs.push(line),
    });
    return server;
  }

  async function text(path) {
    return (await fetch(`${server.url}${path}`)).text();
  }

  async function change(file, content, check) {
    await until(async () => {
      await writeFile(join(root, 'connectors', 'alpha', file), content);
      await sleep(50);
      return check();
    });
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'connector-dev-'));
    await makeConnector(root, 'alpha');
    await makeConnector(root, 'beta', '4.5.6');
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await rm(root, { recursive: true });
  });

  it('builds every connector, binds 127.0.0.1, and returns the da-msm config', async () => {
    await start();
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.deepStrictEqual(server.config(), {
      alpha: { version: '1.2.3', url: `${server.url}/alpha/` },
      beta: { version: '4.5.6', url: `${server.url}/beta/` },
    });
    const built = JSON.parse(await readFile(join(root, 'connectors', 'alpha', 'dist', 'connector.json'), 'utf-8'));
    assert.ok(logs.includes(`built alpha@1.2.3 (${built.integrity})`));
  });

  it('builds and serves only the requested ids', async () => {
    await start(['beta']);
    assert.deepStrictEqual(Object.keys(server.config()), ['beta']);
    assert.strictEqual(logs.some((line) => line.includes('alpha')), false);
    assert.strictEqual((await fetch(`${server.url}/alpha/connector.json`)).status, 404);
    assert.strictEqual((await fetch(`${server.url}/beta/connector.json`)).status, 200);
  });

  it('serves the built files with CORS and no caching', async () => {
    await start();
    const json = await fetch(`${server.url}/alpha/connector.json`);
    assert.strictEqual(json.status, 200);
    assert.strictEqual(json.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(json.headers.get('cache-control'), 'no-store');
    assert.strictEqual(json.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.strictEqual((await json.json()).version, '1.2.3');
    const js = await fetch(`${server.url}/alpha/connector.js`);
    assert.strictEqual(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(await js.text(), /one/);
    const head = await fetch(`${server.url}/alpha/connector.js`, { method: 'HEAD' });
    assert.strictEqual(head.status, 200);
    assert.strictEqual(await head.text(), '');
  });

  it('answers preflights and allows the private network when asked', async () => {
    await start();
    const plain = await fetch(`${server.url}/alpha/connector.js`, { method: 'OPTIONS' });
    assert.strictEqual(plain.status, 204);
    assert.strictEqual(plain.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(plain.headers.get('access-control-allow-private-network'), null);
    const allowed = await fetch(`${server.url}/alpha/connector.js`, {
      method: 'OPTIONS',
      headers: { 'access-control-request-private-network': 'true' },
    });
    assert.strictEqual(allowed.headers.get('access-control-allow-private-network'), 'true');
  });

  it('returns 404 outside the built files', async () => {
    await start();
    const dist = join(root, 'connectors', 'alpha', 'dist');
    await writeFile(join(dist, 'extra.js'), '');
    await writeFile(join(dist, '.hidden.js'), '');
    const paths = [
      '/', '/alpha', '/alpha/', '/gamma/connector.js', '/alpha/extra.js', '/alpha/.hidden.js',
      '/alpha/connector.js/x.js', '/alpha//connector.js', '/alpha/%63onnector.js',
      '/alpha/%2e%2e%2fpackage.json', '/alpha/..%5cpackage.json', '/toString/connector.js', '/alpha/constructor',
    ];
    await Promise.all(paths.map(async (path) => {
      const res = await fetch(`${server.url}${path}`);
      assert.strictEqual(res.status, 404, path);
      assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
    }));
    const post = await fetch(`${server.url}/alpha/connector.js`, { method: 'POST' });
    assert.strictEqual(post.status, 404);
    assert.strictEqual(await rawGet(server.url, '/alpha/../../package.json'), 404);
    assert.strictEqual(await rawGet(server.url, '/alpha/../beta/../../connector.json'), 404);
    assert.strictEqual(await rawGet(server.url, 'http://[bad/alpha/connector.js'), 404);
    assert.strictEqual(await rawGet(server.url, '/alpha/connector.js?v=1'), 200);
  });

  it('serves the build from memory, not from dist', async () => {
    await start();
    await writeFile(join(root, 'connectors', 'alpha', 'dist', 'connector.js'), 'tampered');
    assert.match(await text('/alpha/connector.js'), /one/);
  });

  it('rebuilds when src or connector.json changes', async () => {
    await start();
    await change('src/connector.js', source('two'), async () => /two/.test(await text('/alpha/connector.js')));
    const renamed = JSON.stringify({ ...manifest('alpha'), name: 'Renamed' });
    await change('connector.json', renamed, async () => JSON.parse(await text('/alpha/connector.json')).name === 'Renamed');
  });

  it('keeps the last good build when a rebuild fails', async () => {
    await start();
    await change('src/connector.js', 'export default {', () => logs.some((line) => line.startsWith('build of alpha failed')));
    assert.match(await text('/alpha/connector.js'), /one/);
    assert.strictEqual(server.config().alpha.version, '1.2.3');
    await change('src/connector.js', source('three'), async () => /three/.test(await text('/alpha/connector.js')));
  });

  it('starts when a first build fails and leaves the connector out of the config', async () => {
    await writeFile(join(root, 'connectors', 'beta', 'connector.json'), '{}');
    await start();
    assert.deepStrictEqual(Object.keys(server.config()), ['alpha']);
    assert.ok(logs.some((line) => line.startsWith('build of beta failed')));
  });

  it('logs a folder it cannot watch', async () => {
    await rm(join(root, 'connectors', 'beta', 'src'), { recursive: true });
    await start();
    await until(() => logs.some((line) => line.startsWith('cannot watch')));
  });

  it('rejects when the port is in use', async () => {
    await start();
    const { port } = new URL(server.url);
    await assert.rejects(startDevServer({
      root, port: Number(port), log: () => {},
    }), /EADDRINUSE/);
  });
});

describe('connector-dev bin', () => {
  let root;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'connector-dev-'));
    await makeConnector(root, 'alpha');
    await makeConnector(root, 'beta');
  });

  afterEach(async () => {
    await rm(root, { recursive: true });
  });

  it('prints a connectors.dev.json for the requested ids', async () => {
    const child = spawn(process.execPath, [BIN, '--root', root, '--port', '0', 'alpha'], { cwd: tmpdir() });
    const exited = new Promise((resolve) => {
      child.once('exit', resolve);
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    try {
      await until(() => /\n}\n$/.test(out));
    } finally {
      child.kill();
    }
    assert.strictEqual(await exited, 0);
    const [, url] = out.match(/serving connectors at (http:\/\/127\.0\.0\.1:\d+)\/<id>\//);
    const json = out.slice(out.indexOf('connectors.dev.json for da-msm:\n') + 32);
    assert.deepStrictEqual(JSON.parse(json), { alpha: { version: '1.2.3', url: `${url}/alpha/` } });
  });

  it('fails on a bad port or an unknown id', async () => {
    const run = (args) => promisify(execFile)(process.execPath, [BIN, ...args], { cwd: root });
    await assert.rejects(run(['--port', 'abc']), (e) => e.code === 1 && /--port must be a port number, got abc/.test(e.stderr));
    await assert.rejects(run(['--port', '0', 'gamma']), (e) => e.code === 1 && /unknown connector: gamma/.test(e.stderr));
  });
});
