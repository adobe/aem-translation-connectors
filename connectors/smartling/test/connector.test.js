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
import { readFile } from 'node:fs/promises';
import { createFakeHost } from '@adobe/aem-translation-connector-sdk/testing';
import connector from '../dist/connector.js';

const manifest = JSON.parse(await readFile(new URL('../dist/connector.json', import.meta.url), 'utf-8'));
const API = 'https://api.smartling.com';
const site = { org: 'acme', site: 'www' };
const options = { projectId: 'proj1' };
const JOB = `${API}/jobs-api/v3/projects/proj1/jobs/job1`;

const ok = (data, status = 200) => ({
  status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response: { code: 'SUCCESS', data } }),
});
const fail = (status, message) => ({
  status, body: JSON.stringify({ response: { code: 'VALIDATION_ERROR', errors: [{ message }] } }),
});

function hostWith(interactions) {
  const fake = createFakeHost({ manifest, interactions });
  return { host: fake.host, fake };
}

const project = {
  request: { url: `${API}/projects-api/v2/projects/proj1` },
  response: ok({ accountUid: 'acct1', sourceLocaleId: 'en-US', targetLocales: [] }),
};

const baseState = {
  projectId: 'proj1',
  jobUid: 'job1',
  autoAuthorize: false,
  prefix: '/acme/www',
  targets: ['de-DE'],
  files: { p1: '/page.html' },
};

const item = {
  id: 'p1', kind: 'html', html: '<p>Hi</p>', path: '/page', sourceLang: 'en-US',
};

const statusUrl = (path) => `${API}/files-api/v2/projects/proj1/file/status?fileUri=${encodeURIComponent(`/acme/www${path}`)}`;

describe('smartling connector', () => {
  describe('submit', () => {
    it('skips the workflow check without auto-authorize and scopes file URIs by site', async () => {
      const { host, fake } = hostWith([
        project,
        {
          request: { method: 'POST', url: `${API}/jobs-api/v3/projects/proj1/jobs` },
          response: ok({ translationJobUid: 'job1' }),
        },
        {
          request: {
            method: 'POST',
            url: `${API}/job-batches-api/v2/projects/proj1/batches`,
            body: {
              authorize: false, translationJobUid: 'job1', fileUris: ['/acme/www/page.html', '/acme/www/data/list.json'],
            },
          },
          response: ok({ batchUid: 'b1' }),
        },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b1/file` }, response: ok({}, 202) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b1/file` }, response: ok({}, 202) },
      ]);
      const result = await connector.submit({
        site,
        options: { ...options, workflowUid: 'wf1' },
        title: 'x'.repeat(300),
        items: [item, { ...item, id: 'p2', path: 'data/list.json' }],
        targets: ['de-DE'],
        submissionKey: 'sub-1',
      }, host);
      assert.ifError(result.error);
      assert.deepStrictEqual(result.state.files, { p1: '/page.html', p2: '/data/list.json' });
      assert.deepStrictEqual(fake.pending(), []);
      const job = JSON.parse(fake.calls[1].body);
      assert.strictEqual(job.jobName.length, 170);
      assert.ok(job.jobName.endsWith(' (sub-1)'));
      const upload = fake.calls[3];
      assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
      assert.strictEqual(upload.bodyEncoding, 'base64');
      const form = Buffer.from(upload.body, 'base64').toString('utf-8');
      assert.match(form, /name="fileUri"\r\n\r\n\/acme\/www\/page\.html/);
      assert.match(form, /name="localeIdsToAuthorize\[\]"\r\n\r\nde-DE/);
    });

    it('lets submit options override site options', async () => {
      const { host, fake } = hostWith([
        { ...project, request: { url: `${API}/projects-api/v2/projects/proj2` } },
        { request: { method: 'POST', url: `${API}/jobs-api/v3/projects/proj2/jobs` }, response: ok({ translationJobUid: 'job2' }) },
        {
          request: {
            method: 'POST',
            url: `${API}/job-batches-api/v2/projects/proj2/batches`,
            body: { authorize: true, translationJobUid: 'job2', fileUris: ['/acme/www/page.html'] },
          },
          response: ok({ batchUid: 'b2' }),
        },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj2/batches/b2/file` }, response: ok({}, 202) },
      ]);
      const result = await connector.submit({
        site,
        options,
        submitOptions: { projectId: 'proj2', autoAuthorize: true },
        title: 't',
        items: [item],
        targets: ['de-DE'],
        submissionKey: 'sub-2',
      }, host);
      assert.strictEqual(result.state.projectId, 'proj2');
      assert.strictEqual(result.state.autoAuthorize, true);
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('adds a new batch to the job from an earlier call', async () => {
      const { host, fake } = hostWith([
        {
          request: {
            method: 'POST',
            url: `${API}/job-batches-api/v2/projects/proj1/batches`,
            body: { authorize: false, translationJobUid: 'job1', fileUris: ['/acme/www/other.html'] },
          },
          response: ok({ batchUid: 'b3' }),
        },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b3/file` }, response: ok({}, 202) },
      ]);
      const result = await connector.submit({
        site,
        options,
        title: 't',
        items: [{ ...item, id: 'p2', path: '/other' }],
        targets: ['de-DE'],
        submissionKey: 'sub-1',
        state: baseState,
      }, host);
      assert.deepStrictEqual(result.state.files, { p1: '/page.html', p2: '/other.html' });
      assert.deepStrictEqual(result.jobs, [{ id: 'job1', targets: ['de-DE'] }]);
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('rejects targets that the earlier job does not have', async () => {
      const { host } = hostWith([]);
      const result = await connector.submit({
        site, options, title: 't', items: [item], targets: ['fr-FR'], submissionKey: 'sub-1', state: baseState,
      }, host);
      assert.strictEqual(result.error.code, 'unsupported-language');
    });

    it('names the item whose upload failed', async () => {
      const { host } = hostWith([
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches` }, response: ok({ batchUid: 'b4' }) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b4/file` }, response: fail(400, 'Bad file') },
      ]);
      const result = await connector.submit({
        site, options, title: 't', items: [item], targets: ['de-DE'], submissionKey: 'sub-1', state: baseState,
      }, host);
      assert.deepStrictEqual(result.error, { code: 'invalid-content', message: 'upload of p1 failed: Bad file' });
    });

    const workflowCases = [
      [{ items: [{ workflowUid: 'wf1', workflowName: 'Flow', localePairs: [] }] }, 'invalid-content', 'Smartling workflow "Flow" has no locale pairs and can\'t authorize jobs.'],
      [{ items: [{ workflowUid: 'wf1', workflowName: 'Flow', localePairs: [{ sourceLocaleId: 'en-US', targetLocaleIds: ['de-DE'] }, { sourceLocaleId: 'fr-FR', targetLocaleIds: ['es-ES'] }] }] }, 'unsupported-language', 'Smartling workflow "Flow" doesn\'t cover: es-ES.'],
    ];
    workflowCases.forEach(([data, code, message]) => {
      it(`checks the workflow: ${code}`, async () => {
        const { host } = hostWith([
          project,
          { request: { method: 'POST', url: `${API}/workflows-api/v3/accounts/acct1/workflows` }, response: ok(data) },
        ]);
        const result = await connector.submit({
          site,
          options: { ...options, autoAuthorize: true, workflowUid: 'wf1' },
          title: 't',
          items: [item],
          targets: ['de-DE', 'es-ES'],
          submissionKey: 'sub-1',
        }, host);
        assert.deepStrictEqual(result.error, { code, message });
      });
    });
  });

  describe('status', () => {
    it('reports awaiting-authorization, queued, and in-progress', async () => {
      const state = { ...baseState, targets: ['de-DE', 'es-ES', 'fr-FR'], files: { p1: '/page.html', p2: '/new.html' } };
      const { host } = hostWith([
        {
          request: { url: statusUrl('/page.html') },
          response: ok({
            totalStringCount: 10,
            items: [
              { localeId: 'de-DE', authorizedStringCount: 0, completedStringCount: 0 },
              { localeId: 'es-ES', authorizedStringCount: 10, completedStringCount: 5 },
            ],
          }),
        },
        { request: { url: statusUrl('/new.html') }, response: fail(404, 'File not found') },
      ]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [
        { id: 'p1', lang: 'de-DE', status: 'awaiting-authorization' },
        { id: 'p1', lang: 'es-ES', status: 'in-progress' },
        { id: 'p1', lang: 'fr-FR', status: 'awaiting-authorization' },
        { id: 'p2', lang: 'de-DE', status: 'queued' },
        { id: 'p2', lang: 'es-ES', status: 'queued' },
        { id: 'p2', lang: 'fr-FR', status: 'queued' },
      ]);
      assert.strictEqual(result.progress, 5 / 6 / 10);
    });

    const cancelCases = [
      ['COMPLETED', ok({ processState: 'COMPLETED' }), [], 'cancelled', undefined],
      ['IN_PROGRESS', ok({ processState: 'IN_PROGRESS' }), [], 'in-progress', { 'de-DE': 'proc1' }],
      ['FAILED', ok({ processState: 'FAILED' }), [], 'in-progress', undefined],
      ['gone, locale removed', fail(404, 'Not found'), [{ request: { url: JOB }, response: ok({ targetLocaleIds: [] }) }], 'cancelled', undefined],
      ['gone, locale kept', fail(404, 'Not found'), [{ request: { url: JOB }, response: ok({ targetLocaleIds: ['de-DE'] }) }], 'in-progress', undefined],
    ];
    cancelCases.forEach(([name, processResponse, extra, expected, cancels]) => {
      it(`settles a pending locale cancel: ${name}`, async () => {
        const state = { ...baseState, cancels: { 'de-DE': 'proc1' } };
        const { host, fake } = hostWith([
          { request: { url: `${JOB}/processes/proc1` }, response: processResponse },
          ...extra,
          {
            request: { url: statusUrl('/page.html') },
            response: ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 2, completedStringCount: 1 }] }),
          },
        ]);
        const result = await connector.status({ site, options, state }, host);
        assert.strictEqual(result.items[0].status, expected);
        assert.deepStrictEqual(result.state.cancels, cancels);
        assert.deepStrictEqual(fake.pending(), []);
      });
    });
  });

  describe('cancel', () => {
    it('cancels the whole job', async () => {
      const { host } = hostWith([
        { request: { method: 'POST', url: `${JOB}/cancel`, body: { reason: 'Cancelled in Experience Workspace' } }, response: ok({}) },
      ]);
      const result = await connector.cancel({ site, options, state: { ...baseState, targets: ['de-DE', 'es-ES'] } }, host);
      assert.deepStrictEqual(result.state.cancelled, ['de-DE', 'es-ES']);
    });

    it('marks a locale cancelled when Smartling removes it at once', async () => {
      const { host } = hostWith([{ request: { method: 'DELETE', url: `${JOB}/locales/de-DE` }, response: ok({}) }]);
      const result = await connector.cancel({
        site, options, state: baseState, lang: 'de-DE',
      }, host);
      assert.deepStrictEqual(result.state.cancelled, ['de-DE']);
      assert.strictEqual(result.state.cancels, undefined);
    });
  });

  describe('fetch', () => {
    it('rejects ids that are not in the job', async () => {
      const { host } = hostWith([]);
      const result = await connector.fetch({
        site, options, state: baseState, lang: 'de-DE', ids: ['nope'],
      }, host);
      assert.strictEqual(result.error.code, 'not-found');
    });
  });

  describe('reconcile', () => {
    it('returns notFound when no job has the submission key as its reference number', async () => {
      const { host } = hostWith([{
        request: { url: `${API}/jobs-api/v3/projects/proj1/jobs?jobName=sub-1` },
        response: ok({ items: [{ translationJobUid: 'j', referenceNumber: 'sub-10' }] }),
      }]);
      const result = await connector.reconcile({ site, options, submissionKey: 'sub-1' }, host);
      assert.deepStrictEqual(result, { notFound: true });
    });

    it('returns a state that submit can resume', async () => {
      const { host } = hostWith([{
        request: { url: `${API}/jobs-api/v3/projects/proj1/jobs?jobName=sub-1` },
        response: ok({ items: [{ translationJobUid: 'job1', referenceNumber: 'sub-1', targetLocaleIds: ['de-DE'] }] }),
      }]);
      const result = await connector.reconcile({ site, options, submissionKey: 'sub-1' }, host);
      assert.deepStrictEqual(result.state, { ...baseState, files: {} });
    });
  });

  describe('errors', () => {
    it('passes the Retry-After header on rate limits', async () => {
      const { host } = hostWith([{ ...project, response: { status: 429, headers: { 'Retry-After': '30' } } }]);
      const result = await connector.languages({ site, options }, host);
      assert.strictEqual(result.error.retryAfter, 30);
    });

    it('falls back to the status code when the error body is not JSON', async () => {
      const { host } = hostWith([{ ...project, response: { status: 502, body: 'Bad gateway' } }]);
      const result = await connector.languages({ site, options }, host);
      assert.deepStrictEqual(result.error, {
        code: 'vendor-error', message: 'Smartling returned 502 for GET /projects-api/v2/projects/proj1',
      });
    });

    it('passes host errors through', async () => {
      const { host } = hostWith([{ ...project, response: { error: { code: 'timeout' } } }]);
      const result = await connector.languages({ site, options }, host);
      assert.strictEqual(result.error.code, 'timeout');
    });
  });
});
