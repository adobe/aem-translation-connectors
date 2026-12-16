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

import { readFile, watch } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { buildConnector } from '../build/index.js';
import {
  createEgress, DevGatewayError, isAllowedOrigin, MAX_BODY, readLimited,
} from './gateway.js';

const HOST = '127.0.0.1';
const MAX_ENVELOPE = MAX_BODY * 2;

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(res, status, headers, value) {
  send(res, status, { ...headers, 'content-type': 'application/json' }, JSON.stringify(value));
}

async function readEnvelope(req) {
  const bytes = await readLimited(req, MAX_ENVELOPE, 'request');
  try {
    return JSON.parse(bytes.toString('utf-8'));
  } catch {
    throw new DevGatewayError(400, 'invalid-request', 'body is not valid JSON');
  }
}

/**
 * Starts a local dev gateway for one connector folder. It builds the connector, serves the
 * build at `/connector/`, rebuilds on changes to `src/` and `connector.json`, and answers
 * `POST /egress`. It binds 127.0.0.1 only.
 * @param {object} opts
 * @param {string} opts.dir The connector folder.
 * @param {number} [opts.port] 0 picks a free port.
 * @param {(line: string) => void} opts.log
 * @param {typeof fetch} [opts.fetch]
 * @param {number} [opts.debounceMs]
 * @returns {Promise<{ url: string, manifest: () => object, close: () => Promise<void> }>}
 */
export async function startDevGateway({
  dir, port = 8787, log, fetch = globalThis.fetch, debounceMs = 100,
}) {
  let current;
  let hosts = [];

  async function build() {
    const { manifest, bundle } = await buildConnector({ dir });
    const [json, js] = await Promise.all([
      readFile(join(dirname(bundle), 'connector.json')),
      readFile(bundle),
    ]);
    current = { manifest, json, js };
  }

  await build();

  let building = Promise.resolve();
  let queued = false;
  let timer;

  function rebuild() {
    if (queued) {
      return;
    }
    queued = true;
    building = building.then(async () => {
      queued = false;
      try {
        await build();
        log(`rebuilt ${current.manifest.id}@${current.manifest.version}`);
      } catch (e) {
        log(`build failed, still serving the last good build:\n${e.message}`);
      }
    });
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(rebuild, debounceMs);
  }

  const watching = new AbortController();

  async function watchPath(path, options, filter) {
    try {
      for await (const { filename } of watch(path, { ...options, signal: watching.signal })) {
        if (filter(filename)) {
          schedule();
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        log(`cannot watch ${path}: ${e.message}`);
      }
    }
  }

  const egress = createEgress({ fetch, getManifest: () => current.manifest, log });

  const files = {
    '/connector/connector.json': () => ['application/json', current.json],
    '/connector/connector.js': () => ['text/javascript', current.js],
  };

  async function handle(req, res) {
    if (!hosts.includes(req.headers.host)) {
      sendJson(res, 403, {}, { error: 'host-denied', message: 'the Host header is not the dev gateway address' });
      return;
    }
    const { origin } = req.headers;
    if (origin !== undefined && !isAllowedOrigin(origin)) {
      sendJson(res, 403, {}, { error: 'origin-denied', message: `origin ${origin} is not allowed` });
      return;
    }
    const cors = origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
    if (req.method === 'OPTIONS') {
      send(res, 204, {
        ...cors,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type',
        'access-control-max-age': '600',
        ...(req.headers['access-control-request-private-network'] === 'true'
          ? { 'access-control-allow-private-network': 'true' } : {}),
      });
      return;
    }
    const { pathname } = new URL(req.url, `http://${HOST}`);
    if (req.method === 'GET' && Object.hasOwn(files, pathname)) {
      const [type, body] = files[pathname]();
      send(res, 200, { ...cors, 'content-type': type, 'cache-control': 'no-store' }, body);
      return;
    }
    if (req.method === 'POST' && pathname === '/egress') {
      try {
        const result = await egress(await readEnvelope(req));
        sendJson(res, 200, { ...cors, 'cache-control': 'no-store' }, result);
      } catch (e) {
        if (!(e instanceof DevGatewayError)) {
          throw e;
        }
        sendJson(res, e.status, cors, { error: e.code, message: e.message });
      }
      return;
    }
    sendJson(res, 404, cors, { error: 'not-found', message: `${req.method} ${pathname} is not a dev gateway route` });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`internal error: ${e.message}`);
      if (!res.headersSent) {
        sendJson(res, 500, {}, { error: 'internal-error', message: 'internal error' });
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });

  hosts = [`${HOST}:${server.address().port}`, `localhost:${server.address().port}`];
  watchPath(join(dir, 'src'), { recursive: true }, () => true);
  watchPath(dir, {}, (filename) => filename === 'connector.json');

  return {
    url: `http://${HOST}:${server.address().port}`,
    manifest: () => current.manifest,
    close: async () => {
      watching.abort();
      clearTimeout(timer);
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await building;
    },
  };
}
