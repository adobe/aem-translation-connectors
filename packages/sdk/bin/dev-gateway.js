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
import { parseArgs } from 'node:util';
import { startDevGateway } from '../src/dev/server.js';

const write = (line) => process.stdout.write(`${line}\n`);

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string', default: '8787' } },
  });
  const gateway = await startDevGateway({
    dir: positionals[0] ?? process.cwd(),
    port: Number(values.port),
    log: write,
  });
  const { id, version } = gateway.manifest();
  write(`dev gateway for ${id}@${version}`);
  write(`connector: ${gateway.url}/connector/`);
  write(`egress:    ${gateway.url}/egress`);
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exitCode = 1;
}
