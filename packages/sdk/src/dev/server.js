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

import {
  access, readdir, readFile, watch,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { buildConnector } from '../build/index.js';

export const HOST = '127.0.0.1';

export const DEFAULT_PORT = 7431;

const TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

async function isConnector(dir) {
  try {
    await access(join(dir, 'connector.json'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Lists the connector folders under `<root>/connectors`.
 * @param {string} root The repo root.
 * @param {string[]} [ids] Only these ids. An unknown id throws.
 * @returns {Promise<Map<string, string>>} The connector folder for each id.
 */
export async function listConnectors(root, ids = []) {
  const base = join(root, 'connectors');
  const entries = await readdir(base, { withFileTypes: true });
  const checks = await Promise.all(entries
    .filter((entry) => entry.isDirectory())
    .map(async ({ name }) => [name, await isConnector(join(base, name))]));
  const found = checks.filter(([, ok]) => ok).map(([name]) => name).sort();
  const unknown = ids.filter((id) => !found.includes(id));
  if (unknown.length) {
    throw new Error(`unknown connector: ${unknown.join(', ')}; found ${found.join(', ')}`);
  }
  const selected = ids.length ? [...new Set(ids)] : found;
  return new Map(selected.map((id) => [id, join(base, id)]));
}

function filePath(dirs, pathname) {
  const [, id, ...rest] = pathname.split('/');
  if (!dirs.has(id) || !rest.length) {
    return undefined;
  }
  let parts;
  try {
    parts = rest.map(decodeURIComponent);
  } catch {
    return undefined;
  }
  const bad = parts.some((part) => !part || part.startsWith('.') || /[\\/\0]/.test(part));
  if (bad || !Object.hasOwn(TYPES, extname(parts.at(-1)))) {
    return undefined;
  }
  return join(dirs.get(id), 'dist', ...parts);
}

/**
 * Builds connectors, serves each `connectors/<id>/dist` at `http://127.0.0.1:<port>/<id>/`,
 * and rebuilds a connector when its `src/` or `connector.json` changes. A failed build
 * keeps the last good build in `dist/`.
 * @param {object} opts
 * @param {string} opts.root The repo root.
 * @param {string[]} [opts.ids] Only these connector ids.
 * @param {number} [opts.port] 0 picks a free port.
 * @param {(line: string) => void} opts.log
 * @param {number} [opts.debounceMs]
 * @returns {Promise<{ url: string, config: () => object, close: () => Promise<void> }>}
 */
export async function startDevServer({
  root, ids = [], port = DEFAULT_PORT, log, debounceMs = 100,
}) {
  const dirs = await listConnectors(root, ids);
  const built = new Map();
  let url;

  async function build(id) {
    try {
      const { manifest } = await buildConnector({ dir: dirs.get(id) });
      built.set(id, manifest);
      log(`built ${id}@${manifest.version} (${manifest.integrity})`);
    } catch (e) {
      log(`build of ${id} failed, still serving the last good build:\n${e.message}`);
    }
  }

  await Promise.all([...dirs.keys()].map(build));

  const queues = new Map();
  const timers = new Map();

  function rebuild(id) {
    queues.set(id, (queues.get(id) ?? Promise.resolve()).then(() => build(id)));
  }

  function schedule(id) {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => rebuild(id), debounceMs));
  }

  const watching = new AbortController();

  async function watchPath(id, path, options, filter) {
    try {
      for await (const { filename } of watch(path, { ...options, signal: watching.signal })) {
        if (filter(filename)) {
          schedule(id);
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        log(`cannot watch ${path}: ${e.message}`);
      }
    }
  }

  async function handle(req, res) {
    const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...headers,
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        ...(req.headers['access-control-request-private-network'] === 'true'
          ? { 'access-control-allow-private-network': 'true' } : {}),
      });
      res.end();
      return;
    }
    const { pathname } = new URL(req.url, url);
    const path = ['GET', 'HEAD'].includes(req.method) ? filePath(dirs, pathname) : undefined;
    let body;
    try {
      body = path && await readFile(path);
    } catch (e) {
      if (!['ENOENT', 'EISDIR', 'ENOTDIR'].includes(e.code)) {
        throw e;
      }
    }
    if (!body) {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found\n');
      return;
    }
    res.writeHead(200, { ...headers, 'content-type': TYPES[extname(path)] });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`cannot serve ${req.url}: ${e.message}`);
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('internal error\n');
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  url = `http://${HOST}:${server.address().port}`;

  dirs.forEach((dir, id) => {
    watchPath(id, join(dir, 'src'), { recursive: true }, () => true);
    watchPath(id, dir, {}, (filename) => filename === 'connector.json');
  });

  return {
    url,
    config: () => Object.fromEntries([...built]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, { version }]) => [id, { version, url: `${url}/${id}/` }])),
    close: async () => {
      watching.abort();
      timers.forEach((timer) => clearTimeout(timer));
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await Promise.all(queues.values());
    },
  };
}
