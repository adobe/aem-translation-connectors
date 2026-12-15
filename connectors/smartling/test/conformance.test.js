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

import { conformance } from '@adobe/aem-translation-connector-sdk/testing';

const state = {
  projectId: 'proj1',
  jobUid: 'job-uid-1',
  autoAuthorize: true,
  workflowUid: 'wf1',
  prefix: '/example-org/example-site/sub-123',
  targets: ['de-DE', 'es-ES'],
  files: { p1: '/docs/page.html', p2: '/fragments/nav.html' },
};

const submitInput = {
  title: 'Spring launch',
  items: [
    {
      id: 'p1',
      kind: 'html',
      html: '<html><body><h1>Spring launch</h1><p>Our new range is here.</p></body></html>',
      path: '/docs/page',
      sourceLang: 'en-US',
    },
    {
      id: 'p2',
      kind: 'html',
      html: '<html><body><nav>Home</nav></body></html>',
      path: '/fragments/nav',
      sourceLang: 'en-US',
    },
  ],
  targets: ['de-DE', 'es-ES'],
  dueDate: '2026-06-01T00:00:00Z',
  submissionKey: 'sub-123',
  submitOptions: { projectId: 'proj1', autoAuthorize: true, workflowUid: 'wf1' },
};

await conformance({
  dir: new URL('..', import.meta.url),
  options: { accountUid: 'acct1' },
  scenarios: {
    languages: 'languages',
    submit: { fixture: 'submit', input: submitInput },
    status: 'status',
    fetch: { fixture: 'fetch', lang: 'de-DE' },
    cancel: { fixture: 'cancel', lang: 'es-ES' },
    reconcile: 'reconcile',
    choices: [
      { scope: 'submit', field: 'projectId', fixture: 'choices-projects' },
      {
        scope: 'submit', field: 'workflowUid', fixture: 'choices-workflows', submitOptions: { projectId: 'proj1' },
      },
    ],
    errors: [
      { method: 'languages', fixture: 'error-auth', code: 'auth-failed' },
      {
        method: 'submit', fixture: 'error-workflow', code: 'invalid-content', input: submitInput,
      },
      {
        method: 'status', fixture: 'error-rate', code: 'rate-limited', input: { state },
      },
      {
        method: 'fetch', fixture: 'error-not-found', code: 'not-found', input: { state, lang: 'de-DE', ids: ['p1', 'p2'] },
      },
      {
        method: 'cancel', fixture: 'error-vendor', code: 'vendor-error', input: { state, lang: 'es-ES' },
      },
    ],
  },
});
