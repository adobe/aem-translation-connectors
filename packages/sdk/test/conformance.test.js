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
import { registerSuite as conformance } from '../src/testing/conformance.js';

const API = 'https://api.example.com';
const HTML = '<p>The full content of the page to translate.</p>';

const manifest = {
  id: 'demo',
  name: 'Demo',
  sdkContractVersion: 1,
  egressHosts: ['api.example.com'],
  auth: {
    profile: 'api-key-header',
    header: 'x-api-key',
    credentials: [{ name: 'apiKey', required: true }],
  },
  options: { type: 'object' },
  capabilities: {
    cancel: true, maxBatchItems: 10, maxBatchBytes: 100_000, formats: ['html'],
  },
};

async function json(host, method, path, body) {
  const res = await host.message({
    type: 'egress', method, url: `${API}${path}`, body: body && JSON.stringify(body),
  });
  return res.error ? res : JSON.parse(res.body);
}

function makeConnector(overrides = {}) {
  return {
    async languages(_, host) {
      const res = await json(host, 'GET', '/languages');
      return res.error ? res : { pairs: res.pairs };
    },
    async submit({ items, targets, submissionKey }, host) {
      const { id } = await json(host, 'POST', '/jobs', { name: submissionKey, count: items.length });
      return { state: { jobId: id }, jobs: [{ id, targets }] };
    },
    async status({ state }, host) {
      const { items } = await json(host, 'GET', `/jobs/${state.jobId}`);
      return { state, items, progress: 0.5 };
    },
    async fetch({ state, lang, ids }, host) {
      const { pages } = await json(host, 'GET', `/jobs/${state.jobId}/${lang}`);
      return { state, items: ids.map((id) => ({ id, lang, html: pages[id] })) };
    },
    async cancel({ state }, host) {
      await json(host, 'POST', `/jobs/${state.jobId}/cancel`);
      return { state };
    },
    async reconcile({ submissionKey }, host) {
      const { jobs } = await json(host, 'GET', `/jobs?name=${submissionKey}`);
      return jobs.length ? { state: { jobId: jobs[0] } } : { notFound: true };
    },
    ...overrides,
  };
}

const ok = (path, body, method = 'GET', requestBody = undefined) => ({
  request: { method, url: `${API}${path}`, ...(requestBody ? { body: requestBody } : {}) },
  response: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
});

function makeScenarios() {
  return {
    languages: { interactions: [ok('/languages', { pairs: [{ source: 'en', targets: ['de'] }] })] },
    submit: {
      input: {
        title: 'Spring launch',
        items: [{
          id: 'p1', kind: 'html', html: HTML, path: '/index', sourceLang: 'en',
        }],
        targets: ['de'],
        submissionKey: 'key-1',
      },
      interactions: [ok('/jobs', { id: 'j1' }, 'POST', { name: 'key-1', count: 1 })],
    },
    status: { interactions: [ok('/jobs/j1', { items: [{ id: 'p1', lang: 'de', status: 'ready' }] })] },
    fetch: { interactions: [ok('/jobs/j1/de', { pages: { p1: '<p>Der Inhalt.</p>' } })] },
    cancel: { interactions: [ok('/jobs/j1/cancel', {}, 'POST')] },
    reconcile: { interactions: [ok('/jobs?name=key-1', { jobs: ['j1'] })] },
    errors: [{
      name: 'bad key',
      method: 'languages',
      interactions: [{ request: { url: `${API}/languages` }, response: { error: { code: 'vendor-sign-in-required' } } }],
      code: 'vendor-sign-in-required',
    }],
  };
}

async function run(opts) {
  const tests = [];
  const path = [];
  const describe = (name, body) => {
    path.push(name);
    body();
    path.pop();
  };
  const it = (name, body) => tests.push({ name: [...path.slice(1), name].join(' > '), body });
  conformance({
    manifest, connector: makeConnector(), scenarios: makeScenarios(), describe, it, ...opts,
  });
  const results = {};
  for (const test of tests) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await test.body();
      results[test.name] = 'pass';
    } catch (e) {
      results[test.name] = e.message;
    }
  }
  return results;
}

describe('conformance', () => {
  it('passes a conforming connector', async () => {
    assert.deepStrictEqual(await run({
      entry: new URL('../src/errors.js', import.meta.url),
      allowImports: true,
    }), {
      'module > has a valid manifest': 'pass',
      'module > exports the contract methods': 'pass',
      'module > uses no banned globals': 'pass',
      'methods > languages': 'pass',
      'methods > submit': 'pass',
      'methods > status': 'pass',
      'methods > fetch': 'pass',
      'methods > cancel': 'pass',
      'methods > reconcile': 'pass',
      'errors > languages: bad key': 'pass',
    });
  });

  it('passes reconcile the submit inputs without content', async () => {
    let seen;
    const connector = makeConnector({
      async reconcile(input, host) {
        seen = input;
        const { jobs } = await json(host, 'GET', `/jobs?name=${input.submissionKey}`);
        return { state: { jobId: jobs[0] } };
      },
    });
    const scenarios = makeScenarios();
    scenarios.submit.input.submitOptions = { projectId: 'p' };
    const results = await run({ connector, scenarios });
    assert.strictEqual(results['methods > reconcile'], 'pass');
    assert.deepStrictEqual(seen.items, [{ id: 'p1', path: '/index' }]);
    assert.deepStrictEqual(seen.targets, ['de']);
    assert.deepStrictEqual(seen.submitOptions, { projectId: 'p' });
  });

  it('runs a choices scenario for each x-choices field', async () => {
    const withChoices = {
      ...manifest,
      submitOptions: {
        type: 'object',
        properties: {
          projectId: { type: 'string', 'x-choices': true },
          workflowUid: { type: 'string', 'x-choices': true, 'x-depends-on': ['projectId'] },
        },
      },
    };
    const connector = makeConnector({
      async choices({ field, submitOptions }, host) {
        const res = await json(host, 'GET', `/${field}?project=${submitOptions?.projectId ?? ''}`);
        return { items: res.items };
      },
    });
    const scenarios = makeScenarios();
    scenarios.choices = [{
      scope: 'submit',
      field: 'projectId',
      interactions: [ok('/projectId?project=', { items: [{ value: 'p', label: 'P' }] })],
    }];
    const results = await run({ connector, manifest: withChoices, scenarios });
    assert.strictEqual(results['choices > submit projectId'], 'pass');
    assert.strictEqual(
      results['choices > has a scenario for each x-choices field'],
      'scenario "choices" is missing submit field workflowUid',
    );
    assert.strictEqual(results['module > exports the contract methods'], 'pass');
  });

  it('skips cancel and reconcile when the connector has neither', async () => {
    const connector = makeConnector();
    delete connector.cancel;
    delete connector.reconcile;
    const results = await run({
      connector,
      manifest: { ...manifest, capabilities: { ...manifest.capabilities, cancel: false } },
    });
    assert.strictEqual(results['methods > cancel'], undefined);
    assert.strictEqual(results['methods > reconcile'], undefined);
    assert.strictEqual(results['module > uses no banned globals'], undefined);
    assert.strictEqual(results['methods > fetch'], 'pass');
  });

  describe('inline delivery', () => {
    const inlineManifest = {
      ...manifest,
      capabilities: { ...manifest.capabilities, cancel: false, delivery: 'inline' },
    };

    function inlineConnector(translate = (items, targets) => items
      .flatMap(({ id }) => targets.map((lang) => ({ id, lang, html: `<p>${id} ${lang}</p>` })))) {
      return {
        async languages(_, host) {
          const res = await json(host, 'GET', '/languages');
          return res.error ? res : { pairs: res.pairs };
        },
        async submit({ items, targets, submissionKey }, host) {
          await json(host, 'POST', '/translate', { count: items.length });
          return {
            state: {}, jobs: [{ id: submissionKey, targets }], items: translate(items, targets),
          };
        },
      };
    }

    function inlineScenarios() {
      const scenarios = makeScenarios();
      scenarios.submit.interactions = [ok('/translate', {}, 'POST', { count: 1 })];
      delete scenarios.status;
      delete scenarios.fetch;
      delete scenarios.cancel;
      delete scenarios.reconcile;
      return scenarios;
    }

    it('checks the translations from submit and skips status, fetch, and reconcile', async () => {
      assert.deepStrictEqual(await run({
        manifest: inlineManifest, connector: inlineConnector(), scenarios: inlineScenarios(),
      }), {
        'module > has a valid manifest': 'pass',
        'module > exports the contract methods': 'pass',
        'methods > languages': 'pass',
        'methods > submit': 'pass',
        'errors > languages: bad key': 'pass',
      });
    });

    it('fails when submit leaves out a translation', async () => {
      const results = await run({
        manifest: inlineManifest,
        connector: inlineConnector(() => []),
        scenarios: inlineScenarios(),
      });
      assert.strictEqual(results['methods > submit'], 'items has no translation of p1 to de');
    });
  });

  it('fails when state carries content', async () => {
    const connector = makeConnector({
      async submit({ items, targets }, host) {
        await json(host, 'POST', '/jobs', { name: 'key-1', count: 1 });
        return { state: { copy: items[0].html }, jobs: [{ id: 'j1', targets }] };
      },
    });
    const results = await run({ connector });
    assert.strictEqual(results['methods > submit'], 'state contains the content of item p1');
    assert.strictEqual(results['methods > status'], 'needs a passing submit');
    assert.strictEqual(results['methods > fetch'], 'needs a passing submit');
    assert.strictEqual(results['methods > cancel'], 'needs a passing submit');
  });

  it('fails when a recorded interaction is not used', async () => {
    const scenarios = makeScenarios();
    scenarios.languages.interactions.push(ok('/extra', {}));
    const results = await run({ scenarios });
    assert.strictEqual(results['methods > languages'], 'languages: 1 recorded interactions were not used');
  });

  it('fails when a scenario is missing', async () => {
    const scenarios = makeScenarios();
    delete scenarios.languages;
    const results = await run({ scenarios });
    assert.strictEqual(results['methods > languages'], 'scenario "languages" is missing');
  });

  it('fails when an egress body is over 10 MB', async () => {
    const connector = makeConnector({
      async languages(_, host) {
        await host.message({
          type: 'egress', method: 'POST', url: `${API}/big`, body: 'x'.repeat(10 * 1024 * 1024 + 1),
        });
        return { pairs: 'any' };
      },
    });
    const scenarios = makeScenarios();
    scenarios.languages.interactions = [];
    const results = await run({ connector, scenarios });
    assert.strictEqual(results['methods > languages'], 'languages: sent an egress body over 10 MB');
  });

  it('fails an error scenario with the wrong code', async () => {
    const scenarios = makeScenarios();
    scenarios.errors[0].code = 'auth-failed';
    const results = await run({ scenarios });
    assert.strictEqual(results['errors > languages: bad key'], 'expected error code auth-failed, got vendor-sign-in-required');
  });

  it('names an error scenario by its code when it has no name', async () => {
    const scenarios = makeScenarios();
    delete scenarios.errors[0].name;
    const results = await run({ scenarios });
    assert.strictEqual(results['errors > languages: vendor-sign-in-required'], 'pass');
  });

  it('fails the module checks for a bad manifest and banned globals', async () => {
    const results = await run({
      manifest: { ...manifest, id: undefined, sdkContractVersion: 2 },
      entry: new URL('../src/testing/fake-host.js', import.meta.url),
    });
    assert.match(results['module > has a valid manifest'], /sdkContractVersion must be equal to constant/);
    assert.match(results['module > uses no banned globals'], /import of "node:fs\/promises"/);
  });

  it('runs without scenarios for errors and with defaults for fetch', async () => {
    const scenarios = makeScenarios();
    delete scenarios.errors;
    scenarios.fetch.lang = 'de';
    scenarios.fetch.ids = ['p1'];
    const results = await run({ scenarios });
    assert.strictEqual(results['methods > fetch'], 'pass');
    assert.strictEqual(Object.keys(results).some((k) => k.startsWith('errors')), false);
  });

  it('fails a call that takes too long', async () => {
    const connector = makeConnector({ languages: () => new Promise(() => {}) });
    const results = await run({ connector, timeoutMs: 20 });
    assert.strictEqual(results['methods > languages'], 'languages took over 20 ms');
  });

  it('passes the site to every method', async () => {
    const seen = {};
    const base = makeConnector();
    const connector = Object.fromEntries(Object.entries(base).map(([name, fn]) => [
      name,
      (input, host) => {
        seen[name] = input.site;
        return fn(input, host);
      },
    ]));
    await run({ connector });
    const defaults = { org: 'example-org', site: 'example-site' };
    assert.deepStrictEqual(Object.keys(seen).sort(), Object.keys(base).sort());
    Object.values(seen).forEach((site) => assert.deepStrictEqual(site, defaults));

    await run({ connector, site: { org: 'acme', site: 'www' } });
    assert.deepStrictEqual(seen.status, { org: 'acme', site: 'www' });
  });
});
