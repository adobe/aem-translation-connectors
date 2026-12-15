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
const fail = (status, message, key) => ({
  status, body: JSON.stringify({ response: { code: 'VALIDATION_ERROR', errors: [{ key, message }] } }),
});
// Smartling answers a file status request for an unknown file with 400, not 404.
const noFile = () => fail(400, 'The file could not be found', 'file.not.found');

function hostWith(interactions) {
  const fake = createFakeHost({ manifest, interactions });
  return { host: fake.host, fake };
}

const project = {
  request: { url: `${API}/projects-api/v2/projects/proj1` },
  response: ok({
    accountUid: 'acct1', projectName: 'Website', sourceLocaleId: 'en-US', targetLocales: [{ localeId: 'de-DE' }, { localeId: 'es-ES' }],
  }),
};

const baseState = {
  projectId: 'proj1',
  jobUid: 'job1',
  autoAuthorize: false,
  prefix: '/acme/www/sub-1',
  targets: ['de-DE'],
  files: { p1: '/page.html' },
};

const item = {
  id: 'p1', kind: 'html', html: '<p>Hi</p>', path: '/page', sourceLang: 'en-US',
};

const statusUrl = (path) => `${API}/files-api/v2/projects/proj1/file/status?fileUri=${encodeURIComponent(`/acme/www/sub-1${path}`)}`;

describe('smartling connector', () => {
  describe('submit', () => {
    it('skips the workflow check without auto-authorize and scopes file URIs by site and submission', async () => {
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
              authorize: false, translationJobUid: 'job1', fileUris: ['/acme/www/sub-1/page.html', '/acme/www/sub-1/data/list.json'],
            },
          },
          response: ok({ batchUid: 'b1' }),
        },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b1/file` }, response: ok({}, 202) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b1/file` }, response: ok({}, 202) },
      ]);
      const result = await connector.submit({
        site,
        options,
        submitOptions: { workflowUid: 'wf1' },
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
      assert.match(form, /name="fileUri"\r\n\r\n\/acme\/www\/sub-1\/page\.html/);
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
            body: { authorize: true, translationJobUid: 'job2', fileUris: ['/acme/www/sub-2/page.html'] },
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

    it('needs a project from the submit or site options', async () => {
      const { host, fake } = hostWith([]);
      const result = await connector.submit({
        site, options: { accountUid: 'acct1' }, title: 't', items: [item], targets: ['de-DE'], submissionKey: 'sub-1',
      }, host);
      assert.strictEqual(result.error.code, 'invalid-content');
      assert.deepStrictEqual(fake.calls, []);
    });

    it('rejects two pages that map to the same file', async () => {
      const { host, fake } = hostWith([]);
      const items = [{ ...item, id: 'a', path: '/page' }, { ...item, id: 'b', path: '/page.html' }];
      const result = await connector.submit({
        site, options, title: 't', items, targets: ['de-DE'], submissionKey: 'sub-1',
      }, host);
      assert.strictEqual(result.error.code, 'invalid-content');
      assert.match(result.error.message, /\/page and \/page\.html/);
      assert.deepStrictEqual(fake.calls, []);
    });

    it('names the item whose upload failed', async () => {
      const { host } = hostWith([
        project,
        { request: { method: 'POST', url: `${API}/jobs-api/v3/projects/proj1/jobs` }, response: ok({ translationJobUid: 'job1' }) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches` }, response: ok({ batchUid: 'b4' }) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b4/file` }, response: fail(400, 'Bad file') },
      ]);
      const result = await connector.submit({
        site, options, title: 't', items: [item], targets: ['de-DE'], submissionKey: 'sub-1',
      }, host);
      assert.deepStrictEqual(result.error, { code: 'invalid-content', message: 'upload of p1 failed: Bad file' });
    });

    it('refuses a target the project does not have before creating the job', async () => {
      const { host, fake } = hostWith([project]);
      const result = await connector.submit({
        site, options, title: 't', items: [item], targets: ['de-DE', 'ja-JP'], submissionKey: 'sub-1',
      }, host);
      assert.deepStrictEqual(result.error, {
        code: 'unsupported-language', message: 'Smartling project "Website" doesn\'t support: ja-JP.',
      });
      assert.deepStrictEqual(fake.calls.map(({ method }) => method ?? 'GET'), ['GET']);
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
          options,
          submitOptions: { autoAuthorize: true, workflowUid: 'wf1' },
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
        { request: { url: statusUrl('/new.html') }, response: noFile() },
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

    it('reports queued while Smartling is still processing a new file', async () => {
      const state = { ...baseState, targets: ['de-DE'] };
      const { host } = hostWith([{
        request: { url: statusUrl('/page.html') },
        response: fail(423, 'The file is currently being processed', 'resource.locked'),
      }]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [{ id: 'p1', lang: 'de-DE', status: 'queued' }]);
    });

    it('waits for authorization when memory matches completed some strings', async () => {
      const state = { ...baseState, targets: ['de-DE', 'es-ES'] };
      const { host } = hostWith([{
        request: { url: statusUrl('/page.html') },
        response: ok({
          totalStringCount: 10,
          items: [
            {
              localeId: 'de-DE', authorizedStringCount: 0, completedStringCount: 4, excludedStringCount: 1,
            },
            {
              localeId: 'es-ES', authorizedStringCount: 0, completedStringCount: 9, excludedStringCount: 1,
            },
          ],
        }),
      }]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [
        { id: 'p1', lang: 'de-DE', status: 'awaiting-authorization' },
        { id: 'p1', lang: 'es-ES', status: 'ready' },
      ]);
    });

    it('marks files the batch rejected as failed', async () => {
      const state = { ...baseState, batchUid: 'b1', files: { p1: '/page.html', p2: '/new.html' } };
      const { host, fake } = hostWith([
        { request: { url: statusUrl('/page.html') }, response: noFile() },
        { request: { url: statusUrl('/new.html') }, response: noFile() },
        {
          request: { url: `${API}/job-batches-api/v2/projects/proj1/batches/b1` },
          response: ok({
            status: 'EXECUTING',
            files: [
              { fileUri: '/acme/www/sub-1/page.html', status: 'ATTACH_FAILED' },
              { fileUri: '/acme/www/sub-1/new.html', status: 'UPLOADED' },
            ],
          }),
        },
      ]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [
        { id: 'p1', lang: 'de-DE', status: 'failed' },
        { id: 'p2', lang: 'de-DE', status: 'queued' },
      ]);
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('skips the batch check once every file has a status', async () => {
      const state = { ...baseState, batchUid: 'b1' };
      const { host, fake } = hostWith([{
        request: { url: statusUrl('/page.html') },
        response: ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 2, completedStringCount: 1 }] }),
      }]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [{ id: 'p1', lang: 'de-DE', status: 'in-progress' }]);
      assert.strictEqual(fake.calls.length, 1);
    });

    const mappingCases = [
      ['no file status yet', noFile(), false, 'queued'],
      ['no strings', ok({ totalStringCount: 0, items: [] }), false, 'ready'],
      ['missing locale, manual authorize', ok({ totalStringCount: 2, items: [] }), false, 'awaiting-authorization'],
      ['missing locale, auto-authorize', ok({ totalStringCount: 2, items: [] }), true, 'queued'],
      ['nothing authorized', ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 0, completedStringCount: 0 }] }), false, 'awaiting-authorization'],
      ['authorized', ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 2, completedStringCount: 0 }] }), false, 'in-progress'],
      ['all completed', ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 0, completedStringCount: 2 }] }), false, 'ready'],
    ];
    mappingCases.forEach(([name, response, autoAuthorize, expected]) => {
      it(`maps file status: ${name}`, async () => {
        const state = { ...baseState, autoAuthorize };
        const { host } = hostWith([{ request: { url: statusUrl('/page.html') }, response }]);
        const result = await connector.status({ site, options, state }, host);
        assert.deepStrictEqual(result.items, [{ id: 'p1', lang: 'de-DE', status: expected }]);
      });
    });

    it('keeps a file queued when the batch reports an unknown file status', async () => {
      const state = { ...baseState, batchUid: 'b1' };
      const { host, fake } = hostWith([
        { request: { url: statusUrl('/page.html') }, response: noFile() },
        {
          request: { url: `${API}/job-batches-api/v2/projects/proj1/batches/b1` },
          response: ok({ files: [{ fileUri: '/acme/www/sub-1/page.html', status: 'SOMETHING_NEW' }] }),
        },
      ]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [{ id: 'p1', lang: 'de-DE', status: 'queued' }]);
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('reads state that went through JSON between calls', async () => {
      const { host: submitHost } = hostWith([
        project,
        { request: { method: 'POST', url: `${API}/jobs-api/v3/projects/proj1/jobs` }, response: ok({ translationJobUid: 'job1' }) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches` }, response: ok({ batchUid: 'b1' }) },
        { request: { method: 'POST', url: `${API}/job-batches-api/v2/projects/proj1/batches/b1/file` }, response: ok({}, 202) },
      ]);
      const submitted = await connector.submit({
        site, options, title: 't', items: [item], targets: ['de-DE'], submissionKey: 'sub-1',
      }, submitHost);
      const state = JSON.parse(JSON.stringify(submitted.state));
      assert.deepStrictEqual(state, submitted.state);
      const { host } = hostWith([{
        request: { url: statusUrl('/page.html') },
        response: ok({ totalStringCount: 2, items: [{ localeId: 'de-DE', authorizedStringCount: 0, completedStringCount: 2 }] }),
      }]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.items, [{ id: 'p1', lang: 'de-DE', status: 'ready' }]);
    });

    const cancelCases = [
      ['COMPLETED', ok({ processState: 'COMPLETED' }), [], 'cancelled', undefined],
      ['IN_PROGRESS', ok({ processState: 'IN_PROGRESS' }), [], 'in-progress', { 'de-DE': 'proc1' }],
      ['FAILED', ok({ processState: 'FAILED' }), [], 'in-progress', undefined],
      ['gone, locale removed', fail(404, 'Not found'), [{ request: { url: JOB }, response: ok({ targetLocaleIds: [] }) }], 'cancelled', undefined],
      ['gone, locale kept', fail(404, 'Not found'), [{ request: { url: JOB }, response: ok({ targetLocaleIds: ['de-DE'] }) }], 'in-progress', undefined],
      ['gone, job cancelled', fail(404, 'Not found'), [{ request: { url: JOB }, response: ok({ jobStatus: 'CANCELLED', targetLocaleIds: ['de-DE'] }) }], 'cancelled', undefined],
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

    it('tracks a background job cancel for each open locale', async () => {
      const { host } = hostWith([
        { request: { method: 'POST', url: `${JOB}/cancel` }, response: ok({ processUid: 'proc1' }, 202) },
      ]);
      const state = { ...baseState, targets: ['de-DE', 'es-ES', 'fr-FR'], cancelled: ['fr-FR'] };
      const result = await connector.cancel({ site, options, state }, host);
      assert.deepStrictEqual(result.state.cancels, { 'de-DE': 'proc1', 'es-ES': 'proc1' });
      assert.deepStrictEqual(result.state.cancelled, ['fr-FR']);
    });

    it('checks a shared cancel process once', async () => {
      const state = { ...baseState, targets: ['de-DE', 'es-ES'], cancels: { 'de-DE': 'proc1', 'es-ES': 'proc1' } };
      const { host, fake } = hostWith([
        { request: { url: `${JOB}/processes/proc1` }, response: ok({ processState: 'COMPLETED' }) },
        { request: { url: statusUrl('/page.html') }, response: ok({ totalStringCount: 2, items: [] }) },
      ]);
      const result = await connector.status({ site, options, state }, host);
      assert.deepStrictEqual(result.state.cancelled, ['de-DE', 'es-ES']);
      assert.strictEqual(result.state.cancels, undefined);
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('tracks a background locale cancel', async () => {
      const { host } = hostWith([
        { request: { method: 'DELETE', url: `${JOB}/locales/de-DE` }, response: ok({ processUid: 'proc1' }, 202) },
      ]);
      const result = await connector.cancel({
        site, options, state: baseState, lang: 'de-DE',
      }, host);
      assert.deepStrictEqual(result.state.cancels, { 'de-DE': 'proc1' });
    });

    it('fails when a background cancel has no process id', async () => {
      const { host } = hostWith([
        { request: { method: 'DELETE', url: `${JOB}/locales/de-DE` }, response: ok({}, 202) },
      ]);
      const result = await connector.cancel({
        site, options, state: baseState, lang: 'de-DE',
      }, host);
      assert.strictEqual(result.error.code, 'vendor-error');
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
    it('downloads only the requested ids for one locale', async () => {
      const state = { ...baseState, files: { p1: '/page.html', p2: '/other.html' } };
      const { host, fake } = hostWith([{
        request: { url: `${API}/files-api/v2/projects/proj1/locales/es-ES/file?fileUri=${encodeURIComponent('/acme/www/sub-1/other.html')}` },
        response: { status: 200, headers: { 'content-type': 'text/html' }, body: '<p>Hola</p>' },
      }]);
      const result = await connector.fetch({
        site, options, state, lang: 'es-ES', ids: ['p2'],
      }, host);
      assert.deepStrictEqual(result.items, [{ id: 'p2', lang: 'es-ES', html: '<p>Hola</p>' }]);
      assert.strictEqual(fake.calls.length, 1);
    });

    it('rejects ids that are not in the job', async () => {
      const { host } = hostWith([]);
      const result = await connector.fetch({
        site, options, state: baseState, lang: 'de-DE', ids: ['nope'],
      }, host);
      assert.strictEqual(result.error.code, 'not-found');
    });
  });

  describe('reconcile', () => {
    const statuses = ['DRAFT', 'AWAITING_AUTHORIZATION', 'IN_PROGRESS', 'COMPLETED']
      .map((s) => `&translationJobStatus=${s}`).join('');
    const jobsUrl = (offset = 0) => `${API}/jobs-api/v3/projects/proj1/jobs?jobName=sub-1${statuses}&offset=${offset}&limit=100`;
    const batchesUrl = (offset = 0) => `${API}/job-batches-api/v2/projects/proj1/batches?translationJobUid=job1&offset=${offset}&limit=100`;
    const jobs = (items) => ({ request: { url: jobsUrl() }, response: ok({ items }) });
    // Like the live API, the batch detail doesn't echo its batchUid.
    const batchDetail = (batchUid, files) => ({
      request: { url: `${API}/job-batches-api/v2/projects/proj1/batches/${batchUid}` },
      response: ok({ status: 'COMPLETED', files }),
    });
    const batches = (files) => [
      { request: { url: batchesUrl() }, response: ok({ items: [{ batchUid: 'b1' }] }) },
      batchDetail('b1', files),
    ];
    const filler = (n, make) => Array.from({ length: n }, (_, i) => make(i));
    const input = {
      site, options, submissionKey: 'sub-1', items: [{ id: 'p1', path: '/page' }], targets: ['de-DE'],
    };

    it('returns notFound when no active job has the submission key as its reference number', async () => {
      const { host } = hostWith([jobs([
        { translationJobUid: 'j', referenceNumber: 'sub-10' },
        { translationJobUid: 'j2', referenceNumber: 'sub-1', jobStatus: 'CANCELLED' },
      ])]);
      const result = await connector.reconcile(input, host);
      assert.deepStrictEqual(result, { notFound: true });
    });

    it('returns the full state when every file was uploaded', async () => {
      const { host, fake } = hostWith([
        jobs([{ translationJobUid: 'job1', referenceNumber: 'sub-1', jobStatus: 'AWAITING_AUTHORIZATION' }]),
        ...batches([{ fileUri: '/acme/www/sub-1/page.html', status: 'COMPLETED' }]),
      ]);
      const result = await connector.reconcile(input, host);
      assert.deepStrictEqual(result.state, { ...baseState, batchUid: 'b1' });
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('pages through the job list to find the job', async () => {
      const others = filler(100, (i) => ({ translationJobUid: `j${i}`, referenceNumber: `sub-1${i}` }));
      const { host, fake } = hostWith([
        { request: { url: jobsUrl() }, response: ok({ totalCount: 101, items: others }) },
        {
          request: { url: jobsUrl(100) },
          response: ok({ totalCount: 101, items: [{ translationJobUid: 'job1', referenceNumber: 'sub-1', jobStatus: 'IN_PROGRESS' }] }),
        },
        ...batches([{ fileUri: '/acme/www/sub-1/page.html', status: 'COMPLETED' }]),
      ]);
      const result = await connector.reconcile(input, host);
      assert.strictEqual(result.state.jobUid, 'job1');
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('pages through the batch list to find the uploaded batch', async () => {
      const firstPage = filler(100, (i) => ({ batchUid: `x${i}` }));
      const { host, fake } = hostWith([
        jobs([{ translationJobUid: 'job1', referenceNumber: 'sub-1', jobStatus: 'IN_PROGRESS' }]),
        { request: { url: batchesUrl() }, response: ok({ totalCount: 101, items: firstPage }) },
        { request: { url: batchesUrl(100) }, response: ok({ totalCount: 101, items: [{ batchUid: 'b1' }] }) },
        ...firstPage.map(({ batchUid }) => batchDetail(batchUid, [])),
        batchDetail('b1', [{ fileUri: '/acme/www/sub-1/page.html', status: 'COMPLETED' }]),
      ]);
      const result = await connector.reconcile(input, host);
      assert.strictEqual(result.state.batchUid, 'b1');
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('returns an error instead of notFound when the job list is too long to read', async () => {
      const page = filler(100, (i) => ({ translationJobUid: `j${i}`, referenceNumber: `sub-1${i}` }));
      const { host } = hostWith(filler(10, (i) => ({
        request: { url: jobsUrl(i * 100) },
        response: ok({ totalCount: 5000, items: page }),
      })));
      const result = await connector.reconcile(input, host);
      assert.strictEqual(result.error.code, 'vendor-error');
    });

    ['UPLOAD_FAILED', 'DRAFT'].forEach((fileStatus) => it(`cancels a job with a ${fileStatus} upload`, async () => {
      const { host, fake } = hostWith([
        jobs([{ translationJobUid: 'job1', referenceNumber: 'sub-1', jobStatus: 'DRAFT' }]),
        ...batches([{ fileUri: '/acme/www/sub-1/page.html', status: fileStatus }]),
        {
          request: { method: 'POST', url: `${JOB}/cancel`, body: { reason: 'Incomplete upload, resubmitting' } },
          response: ok({}),
        },
      ]);
      const result = await connector.reconcile(input, host);
      assert.deepStrictEqual(result, { notFound: true });
      assert.deepStrictEqual(fake.pending(), []);
    }));

    const partialUpload = (jobStatus) => [
      jobs([{ translationJobUid: 'job1', referenceNumber: 'sub-1', jobStatus: 'DRAFT' }]),
      ...batches([{ fileUri: '/acme/www/sub-1/page.html', status: 'UPLOAD_FAILED' }]),
      { request: { method: 'POST', url: `${JOB}/cancel` }, response: ok({ processUid: 'proc1' }, 202) },
      { request: { url: JOB }, response: ok({ translationJobUid: 'job1', jobStatus }) },
    ];

    it('returns notFound once a background cancel has finished', async () => {
      const { host, fake } = hostWith(partialUpload('CANCELLED'));
      const result = await connector.reconcile(input, host);
      assert.deepStrictEqual(result, { notFound: true });
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('returns an error while a background cancel is still running', async () => {
      const { host, fake } = hostWith(partialUpload('DRAFT'));
      const result = await connector.reconcile(input, host);
      assert.strictEqual(result.error.code, 'vendor-error');
      assert.deepStrictEqual(fake.pending(), []);
    });
  });

  describe('languages', () => {
    const projectsPage = (offset) => `${API}/accounts-api/v2/accounts/acct1/projects?offset=${offset}&limit=500`;
    const first = Array.from({ length: 500 }, (_, i) => ({ projectId: `p${i}` }));

    it('fails when a later page of projects fails', async () => {
      const { host } = hostWith([
        { request: { url: projectsPage(0) }, response: ok({ totalCount: 600, items: first }) },
        { request: { url: projectsPage(500) }, response: { status: 502, body: '' } },
      ]);
      const result = await connector.languages({ site, options: { accountUid: 'acct1' } }, host);
      assert.strictEqual(result.error.code, 'vendor-error');
      assert.strictEqual(result.pairs, undefined);
    });

    it('fails when the account has too many projects to list', async () => {
      const { host } = hostWith(Array.from({ length: 20 }, (_, i) => ({
        request: { url: projectsPage(i * 500) },
        response: ok({ totalCount: 20000, items: first }),
      })));
      const result = await connector.languages({ site, options: { accountUid: 'acct1' } }, host);
      assert.strictEqual(result.error.code, 'vendor-error');
    });

    it('returns no pairs when the project has no enabled targets', async () => {
      const { host } = hostWith([{
        ...project,
        response: ok({ accountUid: 'acct1', sourceLocaleId: 'en-US', targetLocales: [{ localeId: 'de-DE', enabled: false }] }),
      }]);
      const result = await connector.languages({ site, options }, host);
      assert.deepStrictEqual(result, { pairs: [] });
    });
  });

  describe('choices', () => {
    const projectsPage = (offset) => `${API}/accounts-api/v2/accounts/acct1/projects?offset=${offset}&limit=500`;

    it('marks the project list incomplete when a later page fails', async () => {
      const first = Array.from({ length: 500 }, (_, i) => ({ projectId: `p${i}`, projectName: `P${i}` }));
      const { host } = hostWith([
        { request: { url: projectsPage(0) }, response: ok({ totalCount: 600, items: first }) },
        { request: { url: projectsPage(500) }, response: { status: 502, body: '' } },
      ]);
      const result = await connector.choices({
        site, options: { accountUid: 'acct1' }, scope: 'submit', field: 'projectId',
      }, host);
      assert.strictEqual(result.items.length, 500);
      assert.strictEqual(result.incomplete, true);
    });

    it('looks up the account from the deprecated projectId option', async () => {
      const { host, fake } = hostWith([
        project,
        { request: { url: projectsPage(0) }, response: ok({ totalCount: 1, items: [{ projectId: 'proj1', projectName: 'Website' }] }) },
      ]);
      const result = await connector.choices({
        site, options, scope: 'submit', field: 'projectId',
      }, host);
      assert.deepStrictEqual(result, { items: [{ value: 'proj1', label: 'Website' }] });
      assert.deepStrictEqual(fake.pending(), []);
    });

    it('offers only the project default before a project is chosen', async () => {
      const { host } = hostWith([]);
      const result = await connector.choices({
        site, options: { accountUid: 'acct1' }, scope: 'submit', field: 'workflowUid',
      }, host);
      assert.deepStrictEqual(result, { items: [{ value: '', label: 'Project default' }] });
    });

    it('rejects unknown fields', async () => {
      const { host } = hostWith([]);
      const result = await connector.choices({
        site, options, scope: 'site', field: 'projectId',
      }, host);
      assert.strictEqual(result.error.code, 'not-found');
    });
  });

  describe('errors', () => {
    it('passes the Retry-After header on rate limits', async () => {
      const { host } = hostWith([{ ...project, response: { status: 429, headers: { 'Retry-After': '30' } } }]);
      const result = await connector.languages({ site, options }, host);
      assert.strictEqual(result.error.retryAfter, 30);
    });

    it('reads an HTTP-date Retry-After and falls back to 60 seconds', async () => {
      const when = new Date(Date.now() + 90_000).toUTCString();
      const dated = hostWith([{ ...project, response: { status: 429, headers: { 'Retry-After': when } } }]);
      const fromDate = await connector.languages({ site, options }, dated.host);
      assert.ok(fromDate.error.retryAfter > 80 && fromDate.error.retryAfter <= 90);
      const bad = hostWith([{ ...project, response: { status: 429, headers: { 'Retry-After': 'soon' } } }]);
      const fallback = await connector.languages({ site, options }, bad.host);
      assert.strictEqual(fallback.error.retryAfter, 60);
    });

    it('falls back to the status code when the error body is not JSON', async () => {
      const { host } = hostWith([{ ...project, response: { status: 502, body: 'Bad gateway' } }]);
      const result = await connector.languages({ site, options }, host);
      assert.deepStrictEqual(result.error, {
        code: 'vendor-error', message: 'Smartling returned 502 for GET /projects-api/v2/projects/proj1',
      });
    });

    it('names the error key when Smartling sends no message', async () => {
      const { host } = hostWith([{ ...project, response: fail(404, '', 'resource.not.found') }]);
      const result = await connector.languages({ site, options }, host);
      assert.deepStrictEqual(result.error, {
        code: 'not-found',
        message: 'Smartling returned 404 for GET /projects-api/v2/projects/proj1 (resource.not.found)',
      });
    });

    it('treats a 400 with a not.found key as not-found and other 400s as invalid content', async () => {
      const missing = hostWith([{ ...project, response: noFile() }]);
      assert.strictEqual((await connector.languages({ site, options }, missing.host)).error.code, 'not-found');
      const invalid = hostWith([{ ...project, response: fail(400, 'Bad field', 'field.invalid') }]);
      assert.deepStrictEqual((await connector.languages({ site, options }, invalid.host)).error, {
        code: 'invalid-content', message: 'Bad field',
      });
    });

    it('passes host errors through', async () => {
      const { host } = hostWith([{ ...project, response: { error: { code: 'timeout' } } }]);
      const result = await connector.languages({ site, options }, host);
      assert.strictEqual(result.error.code, 'timeout');
    });
  });
});
