#!/usr/bin/env node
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

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_PORT, startDevServer } from '../src/dev/server.js';

const write = (line) => process.stdout.write(`${line}\n`);

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: String(DEFAULT_PORT) },
      root: { type: 'string', default: '.' },
    },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port must be a port number, got ${values.port}`);
  }
  const server = await startDevServer({
    root: resolve(values.root), ids: positionals, port, log: write,
  });
  write(`serving connectors at ${server.url}/<id>/`);
  write('connectors.dev.json for da-msm:');
  write(JSON.stringify(server.config(), null, 2));
  ['SIGINT', 'SIGTERM'].forEach((signal) => process.once(signal, () => server.close()));
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exitCode = 1;
}
