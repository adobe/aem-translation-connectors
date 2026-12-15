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
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const probe = path.join(root, 'test', 'fixtures', 'release-probe.js');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

const workspaces = readJson(path.join(root, 'package.json')).workspaces
  .flatMap((pattern) => {
    const parent = pattern.replace(/\/\*$/, '');
    return readdirSync(path.join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });

const expected = {
  'packages/sdk': { releaseType: 'patch' },
  'connectors/smartling': { releaseType: 'minor' },
  'connectors/sample': null,
};

const released = Object.keys(expected).filter((workspace) => expected[workspace]);

const env = {
  PATH: process.env.PATH,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
};

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });

const commitFile = (repo, file, message) => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), message);
  git(repo, 'add', file);
  git(repo, 'commit', '--no-gpg-sign', '-m', message);
};

describe('release configuration', () => {
  let repo;
  const results = {};

  before(function setup() {
    this.timeout(30000);
    repo = mkdtempSync(path.join(tmpdir(), 'aem-translation-connectors-release-'));
    symlinkSync(path.join(root, 'node_modules'), path.join(repo, 'node_modules'));
    for (const file of ['package.json', '.releaserc.cjs']) {
      cpSync(path.join(root, file), path.join(repo, file));
    }
    for (const workspace of workspaces) {
      mkdirSync(path.join(repo, workspace), { recursive: true });
      for (const file of ['package.json', '.releaserc.cjs']) {
        if (existsSync(path.join(root, workspace, file))) {
          cpSync(path.join(root, workspace, file), path.join(repo, workspace, file));
        }
      }
    }
    git(repo, 'init', '--quiet');
    commitFile(repo, 'README.md', 'chore: initial');
    commitFile(repo, 'packages/sdk/src/fix.js', 'fix: sdk change');
    commitFile(repo, 'connectors/smartling/src/feature.js', 'feat: smartling change');
    commitFile(repo, 'connectors/sample/src/breaking.js', 'feat!: sample change');
    commitFile(repo, 'README.md', 'docs: readme');

    for (const workspace of released) {
      const stdout = execFileSync(process.execPath, [probe], {
        cwd: path.join(repo, workspace), env, encoding: 'utf8',
      });
      results[workspace] = JSON.parse(stdout);
    }
  });

  after(() => rmSync(repo, { recursive: true, force: true }));

  it('declares expectations for every workspace', () => {
    assert.deepEqual(Object.keys(expected).sort(), [...workspaces].sort());
  });

  Object.entries(expected).forEach(([workspace, expectation]) => {
    describe(workspace, () => {
      const pkg = readJson(path.join(root, workspace, 'package.json'));

      if (!expectation) {
        it('is private and has no release script', () => {
          assert.equal(pkg.private, true);
          assert.equal(pkg.scripts?.['semantic-release'], undefined);
        });
        return;
      }

      it('publishes publicly with provenance', () => {
        assert.equal(pkg.private, undefined);
        assert.deepEqual(pkg.publishConfig, { access: 'public', provenance: true });
        assert.ok(pkg.scripts['semantic-release']);
      });

      if (workspace.startsWith('connectors/')) {
        it('builds the bundle before packing', () => {
          assert.equal(pkg.scripts.prepack, 'npm run build');
          assert.deepEqual(pkg.files, ['dist']);
          assert.equal(pkg.dependencies, undefined);
        });
      }

      it('has a package-local release config', () => {
        assert.ok(existsSync(path.join(root, workspace, '.releaserc.cjs')));
      });

      it('uses the package name in its tags', () => {
        assert.equal(results[workspace].tagFormat, `${pkg.name}-v\${version}`);
      });

      it('releases only for its own commits', () => {
        assert.equal(results[workspace].releaseType, expectation.releaseType);
      });

      it('reports failures through the GitHub plugin', () => {
        const { failError } = results[workspace];
        assert.ok(failError, 'fail step should report an error without a token');
        assert.ok(failError.every((e) => /^(EGHNOTOKEN|ENOGHTOKEN)/.test(e)), failError.join('\n'));
      });
    });
  });
});
