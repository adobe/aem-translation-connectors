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
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir, mkdtemp, readdir, readFile, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildConnector, integrityOf } from '../src/build/index.js';

const BIN = fileURLToPath(new URL('../bin/build-connector.js', import.meta.url));

const SOURCE = `const API = 'https://api.example.com';
export default {
  async languages() { return { pairs: 'any' }; },
  async submit({ targets }) { return { state: {}, jobs: [{ id: 'j', targets }] }; },
  async status({ state }) { return { state, items: [] }; },
  async fetch({ state }) { return { state, items: [], api: API }; },
};
`;

const MANIFEST = {
  id: 'tmp',
  name: 'Tmp',
  egressHosts: ['api.example.com'],
  auth: { profile: 'bearer-static', credentials: [{ name: 'token', required: true }] },
  capabilities: {
    cancel: false, maxBatchItems: 1, maxBatchBytes: 1000, formats: ['html'],
  },
};

async function makeConnector(dir, {
  manifest = MANIFEST, source = SOURCE, options, submitOptions,
} = {}) {
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'connector.json'), JSON.stringify(manifest));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'tmp', version: '2.3.4' }));
  if (source !== null) {
    await writeFile(join(dir, 'src', 'connector.js'), source);
  }
  if (options) {
    await writeFile(join(dir, 'src', 'options.js'), options);
  }
  if (submitOptions) {
    await writeFile(join(dir, 'src', 'submit-options.js'), submitOptions);
  }
}

describe('integrityOf', () => {
  it('returns a sha384 SRI value', () => {
    const expected = `sha384-${createHash('sha384').update('abc').digest('base64')}`;
    assert.strictEqual(integrityOf('abc'), expected);
  });
});

describe('buildConnector', () => {
  let dir;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'connector-build-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  it('writes the bundle and a built manifest with version and integrity', async () => {
    await makeConnector(dir);
    const { manifest, bundle } = await buildConnector({ dir });
    const code = await readFile(bundle);
    assert.strictEqual(manifest.version, '2.3.4');
    assert.strictEqual(manifest.integrity, integrityOf(code));
    assert.deepStrictEqual(Object.keys(manifest).slice(0, 5), ['id', 'version', 'name', 'sdkContractVersion', 'integrity']);
    const written = JSON.parse(await readFile(join(dir, 'dist', 'connector.json'), 'utf-8'));
    assert.deepStrictEqual(written, manifest);
    assert.strictEqual(manifest.capabilities.kinds, undefined);
  });

  it('builds the same bundle from any working directory', async () => {
    await makeConnector(dir);
    const cwd = process.cwd();
    const integrities = [];
    try {
      process.chdir(dir);
      integrities.push((await buildConnector({ dir: '.' })).manifest.integrity);
      process.chdir(tmpdir());
      integrities.push((await buildConnector({ dir })).manifest.integrity);
    } finally {
      process.chdir(cwd);
    }
    integrities.push((await buildConnector({ dir })).manifest.integrity);
    assert.strictEqual(new Set(integrities).size, 1);
    assert.match(await readFile(join(dir, 'dist', 'connector.js'), 'utf-8'), /^\/\/ src\/connector\.js$/m);
  });

  it('inlines imports into one module', async () => {
    await makeConnector(dir, { source: "import { API } from './api.js';\nexport default { API };\n" });
    await writeFile(join(dir, 'src', 'api.js'), "export const API = 'x';\n");
    const { bundle } = await buildConnector({ dir });
    assert.doesNotMatch(await readFile(bundle, 'utf-8'), /\bimport\b/);
  });

  it('refuses version, sdkContractVersion, or integrity in the source manifest', async () => {
    await makeConnector(dir, {
      manifest: {
        ...MANIFEST, version: '1.0.0', sdkContractVersion: 1, integrity: 'x',
      },
    });
    await assert.rejects(buildConnector({ dir }), (e) => {
      assert.match(e.message, /remove version; the build sets it/);
      assert.match(e.message, /remove sdkContractVersion; the build sets it/);
      assert.match(e.message, /remove integrity; the build sets it/);
      return true;
    });
  });

  it('refuses an invalid manifest', async () => {
    await makeConnector(dir, { manifest: { ...MANIFEST, egressHosts: [] } });
    await assert.rejects(buildConnector({ dir }), /connector.json: \/egressHosts must NOT have fewer than 1 items/);
  });

  it('refuses a bundle that uses banned globals', async () => {
    await makeConnector(dir, { source: 'export default { go: () => setTimeout(() => {}, 1) };\n' });
    await assert.rejects(buildConnector({ dir }), /bundle uses banned features:\nline \d+: use of setTimeout/);
  });

  it('refuses a version that is not semver', async () => {
    await makeConnector(dir);
    await writeFile(join(dir, 'package.json'), JSON.stringify({ version: 'next' }));
    await assert.rejects(buildConnector({ dir }), /built manifest: \/version must match pattern/);
  });

  it('fails when the source entry is missing', async () => {
    await makeConnector(dir, { source: null });
    await assert.rejects(buildConnector({ dir }), /Could not resolve/);
  });

  it('defaults options to an object schema without src/options.js', async () => {
    await makeConnector(dir);
    const { manifest } = await buildConnector({ dir });
    assert.deepStrictEqual(manifest.options, { type: 'object' });
    assert.strictEqual('submitOptions' in manifest, false);
  });

  it('writes the default exports of src/options.js and src/submit-options.js', async () => {
    await makeConnector(dir, {
      options: "export default { type: 'object', required: ['project'] };\n",
      submitOptions: "export default { type: 'object', properties: { campaign: { type: 'string' } } };\n",
    });
    const { manifest, bundle } = await buildConnector({ dir });
    assert.deepStrictEqual(manifest.options, { type: 'object', required: ['project'] });
    assert.deepStrictEqual(manifest.submitOptions.properties, { campaign: { type: 'string' } });
    assert.doesNotMatch(await readFile(bundle, 'utf-8'), /campaign/);
    assert.deepStrictEqual(await readdir(join(dir, 'dist')), ['connector.js', 'connector.json']);
  });

  it('loads two schema files with the same bundled code', async () => {
    const shared = "export { default } from './shared.js';\n";
    await makeConnector(dir, { options: shared, submitOptions: shared });
    await writeFile(join(dir, 'src', 'shared.js'), "export default { type: 'object', title: 'shared' };\n");
    const { manifest } = await buildConnector({ dir });
    assert.strictEqual(manifest.options.title, 'shared');
    assert.strictEqual(manifest.submitOptions.title, 'shared');
  });

  it('runs concurrent builds of one connector', async () => {
    await makeConnector(dir, { options: "export default { type: 'object', title: 'same' };\n" });
    const builds = await Promise.all(Array.from({ length: 20 }, () => buildConnector({ dir })));
    builds.forEach(({ manifest }) => assert.strictEqual(manifest.options.title, 'same'));
  });

  it('bundles local imports of a schema file', async () => {
    await makeConnector(dir, {
      options: "import { project } from './fields.js';\nexport default { type: 'object', properties: { project } };\n",
    });
    await writeFile(join(dir, 'src', 'fields.js'), "export const project = { type: 'string' };\n");
    const { manifest } = await buildConnector({ dir });
    assert.deepStrictEqual(manifest.options.properties, { project: { type: 'string' } });
  });

  it('reads the current schema on each build in one process', async () => {
    await makeConnector(dir, {
      options: "import { title } from './title.js';\nexport default { type: 'object', title };\n",
    });
    await writeFile(join(dir, 'src', 'title.js'), "export const title = 'first';\n");
    assert.strictEqual((await buildConnector({ dir })).manifest.options.title, 'first');
    await writeFile(join(dir, 'src', 'title.js'), "export const title = 'second';\n");
    assert.strictEqual((await buildConnector({ dir })).manifest.options.title, 'second');
  });

  it('refuses schemas in connector.json and named exports in schema files', async () => {
    await makeConnector(dir, {
      manifest: { ...MANIFEST, options: { type: 'object' }, submitOptions: { type: 'object' } },
      options: 'export const options = {};\n',
    });
    await assert.rejects(buildConnector({ dir }), (e) => {
      assert.match(e.message, /src\/options.js: unknown export options; export the schema as the default export/);
      assert.match(e.message, /src\/options.js: export the schema as the default export/);
      assert.match(e.message, /connector.json: move options to src\/options.js/);
      assert.match(e.message, /connector.json: move submitOptions to src\/submit-options.js/);
      return true;
    });
  });

  it('refuses schemas that are not plain JSON', async () => {
    await makeConnector(dir, {
      options: "export default { type: 'object', properties: new Map([['project', { type: 'string' }]]) };\n",
      submitOptions: "export default { type: 'object', default: { due: new Date(0), x: undefined } };\n",
    });
    await assert.rejects(buildConnector({ dir }), (e) => {
      assert.match(e.message, /src\/options.js: the default export must be plain JSON/);
      assert.match(e.message, /src\/submit-options.js: the default export must be plain JSON/);
      return true;
    });
  });

  it('names the schema file when a schema is not valid', async () => {
    await makeConnector(dir, { submitOptions: "export default { type: 'nope' };\n" });
    await assert.rejects(buildConnector({ dir }), /src\/submit-options.js: \/submitOptions is not a valid JSON Schema/);
  });
});

describe('aem-connector-build', () => {
  const run = promisify(execFile);
  let dir;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'connector-cli-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  it('builds the connector in the given folder', async () => {
    await makeConnector(dir);
    const { stdout } = await run(process.execPath, [BIN, dir]);
    assert.match(stdout, /^built tmp@2\.3\.4 → .*connector\.js \(sha384-/);
  });

  it('exits with 1 and the reason on failure', async () => {
    await makeConnector(dir, { manifest: { ...MANIFEST, egressHosts: [] } });
    await assert.rejects(run(process.execPath, [BIN], { cwd: dir }), (e) => {
      assert.strictEqual(e.code, 1);
      assert.match(e.stderr, /egressHosts must NOT have fewer than 1 items/);
      return true;
    });
  });
});
