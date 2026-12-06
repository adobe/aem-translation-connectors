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

import { createHash } from 'node:crypto';
import {
  access, mkdir, readFile, rm, writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { BUNDLE_FILE, SDK_CONTRACT_VERSION } from '../contract.js';
import { validateManifest } from '../manifest.js';
import { scanSource } from '../testing/static-scan.js';

export const SOURCE_ENTRY = 'src/connector.js';

export const SCHEMA_SOURCES = Object.freeze({
  options: 'src/options.js',
  submitOptions: 'src/submit-options.js',
});

/**
 * @param {Uint8Array|string} bytes
 * @returns {string} A subresource integrity value, `sha384-<base64>`.
 */
export function integrityOf(bytes) {
  return `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf-8'));
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') {
      return false;
    }
    throw e;
  }
}

function toJsonSchema(schema) {
  const standard = schema?.['~standard']?.jsonSchema;
  return standard ? standard.input({ target: 'draft-07' }) : schema;
}

async function importFresh(dir, file) {
  const result = await build({
    entryPoints: [join(dir, file)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    write: false,
    logLevel: 'silent',
  });
  const [output] = result.outputFiles;
  const hash = createHash('sha256').update(output.contents).digest('hex').slice(0, 16);
  const temp = join(dir, 'dist', `.schema-${hash}.mjs`);
  await mkdir(dirname(temp), { recursive: true });
  await writeFile(temp, output.contents);
  try {
    return await import(pathToFileURL(temp).href);
  } finally {
    await rm(temp, { force: true });
  }
}

async function loadSchema(dir, key, file) {
  if (!await exists(join(dir, file))) {
    return { problems: [] };
  }
  const module = await importFresh(dir, file);
  const problems = Object.keys(module)
    .filter((name) => name !== 'default')
    .map((name) => `${file}: unknown export ${name}; export the schema as the default export`);
  if (module.default === undefined) {
    problems.push(`${file}: export the schema as the default export`);
    return { problems };
  }
  return { schema: toJsonSchema(module.default), problems };
}

/**
 * Reads the `options` schema from the default export of `src/options.js`, and the
 * `submitOptions` schema from `src/submit-options.js`. Each is a JSON Schema object, or a
 * schema that implements Standard JSON Schema, such as a zod schema. The files are bundled
 * and imported fresh on each build.
 * @param {string} dir The connector folder.
 * @returns {Promise<{ schemas: object, problems: string[] }>}
 */
async function loadSchemas(dir) {
  const schemas = { options: { type: 'object' } };
  const loaded = await Promise.all(Object.entries(SCHEMA_SOURCES)
    .map(async ([key, file]) => [key, await loadSchema(dir, key, file)]));
  const problems = [];
  loaded.forEach(([key, { schema, problems: found }]) => {
    problems.push(...found);
    if (schema !== undefined) {
      schemas[key] = schema;
    }
  });
  return { schemas, problems };
}

function origin(error) {
  const [, file] = Object.entries(SCHEMA_SOURCES)
    .find(([key]) => error.startsWith(`/${key} `) || error.startsWith(`/${key}/`)) ?? [];
  return file ?? 'connector.json';
}

/**
 * Bundles a connector into one self-contained ES module and writes the built manifest.
 *
 * Reads `connector.json` and `package.json` in `dir`, bundles `src/connector.js`, and
 * writes `dist/connector.js` and `dist/connector.json`. The built manifest gets `version`
 * from `package.json`, `sdkContractVersion` from the SDK, `integrity` from the bundle,
 * `options` from `src/options.js`, and `submitOptions` from `src/submit-options.js`.
 * Without `src/options.js`, `options` is an empty object schema.
 *
 * @param {object} opts
 * @param {string} opts.dir The connector folder.
 * @returns {Promise<{ manifest: object, bundle: string }>} The built manifest and bundle path.
 */
export async function buildConnector({ dir }) {
  const source = await readJson(join(dir, 'connector.json'));
  const { version } = await readJson(join(dir, 'package.json'));
  const { schemas, problems } = await loadSchemas(dir);
  ['version', 'sdkContractVersion', 'integrity']
    .filter((key) => key in source)
    .forEach((key) => problems.push(`connector.json: remove ${key}; the build sets it`));
  Object.entries(SCHEMA_SOURCES)
    .filter(([key]) => key in source)
    .forEach(([key, file]) => problems.push(`connector.json: move ${key} to ${file}`));
  const sourceErrors = validateManifest({
    ...structuredClone(source),
    sdkContractVersion: SDK_CONTRACT_VERSION,
    ...structuredClone(schemas),
  }).errors;
  problems.push(...sourceErrors.map((e) => `${origin(e)}: ${e}`));
  if (problems.length) {
    throw new Error(problems.join('\n'));
  }

  const result = await build({
    entryPoints: [join(dir, SOURCE_ENTRY)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: 'es2022',
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
  });
  const [output] = result.outputFiles;
  const code = output.text;

  const scan = scanSource(code);
  if (scan.length) {
    throw new Error(`bundle uses banned features:\n${scan.join('\n')}`);
  }

  const { id, name, ...rest } = source;
  const manifest = {
    id,
    version,
    name,
    sdkContractVersion: SDK_CONTRACT_VERSION,
    integrity: integrityOf(output.contents),
    ...rest,
    ...schemas,
  };
  const built = validateManifest(structuredClone(manifest), { built: true });
  if (!built.valid) {
    throw new Error(`built manifest: ${built.errors.join('\n')}`);
  }

  const dist = join(dir, 'dist');
  const bundle = join(dist, BUNDLE_FILE);
  await mkdir(dist, { recursive: true });
  await writeFile(bundle, output.contents);
  await writeFile(join(dist, 'connector.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, bundle };
}
