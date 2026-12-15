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

import { connectorError, multipart } from '@adobe/aem-translation-connector-sdk';

const API = 'https://api.smartling.com';
const MAX_JOB_NAME = 170;
const STATUS_CONCURRENCY = 5;

function vendorMessage(body, fallback) {
  try {
    const { response } = JSON.parse(body);
    const messages = (response?.errors ?? []).map(({ message }) => message).filter(Boolean);
    return messages.length ? messages.join('; ') : (response?.code ?? fallback);
  } catch {
    return fallback;
  }
}

async function call(host, method, path, {
  json, body, bodyEncoding, contentType, raw = false,
} = {}) {
  const headers = {};
  let payload = body;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(json);
  } else if (contentType) {
    headers['content-type'] = contentType;
  }
  const msg = {
    type: 'egress', method, url: `${API}${path}`, headers, body: payload,
  };
  if (bodyEncoding) {
    msg.bodyEncoding = bodyEncoding;
  }
  const res = await host.message(msg);
  if (res.error) {
    return res;
  }
  const fallback = `Smartling returned ${res.status} for ${method} ${path.split('?')[0]}`;
  if (res.status === 401 || res.status === 403) {
    return connectorError('auth-failed', vendorMessage(res.body, 'Smartling rejected the credentials'));
  }
  if (res.status === 429) {
    return connectorError('rate-limited', 'Smartling rate limit reached', {
      retryAfter: Number(res.headers?.['retry-after'] ?? 60),
    });
  }
  if (res.status === 404) {
    return connectorError('not-found', vendorMessage(res.body, fallback));
  }
  if (res.status === 400 || res.status === 422) {
    return connectorError('invalid-content', vendorMessage(res.body, fallback));
  }
  if (res.status >= 400) {
    return connectorError('vendor-error', vendorMessage(res.body, fallback));
  }
  if (raw) {
    return { status: res.status, text: res.body ?? '' };
  }
  const parsed = res.body ? JSON.parse(res.body) : {};
  return { status: res.status, data: parsed.response?.data ?? {} };
}

async function mapLimit(list, limit, fn) {
  const results = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const i = next;
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      results[i] = await fn(list[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return results;
}

const q = encodeURIComponent;

const PROJECTS_PAGE_SIZE = 500;
const PROJECTS_MAX_PAGES = 20;
const WORKFLOWS_LIMIT = 500;
const INACTIVE_JOB_STATUSES = new Set(['CANCELLED', 'CLOSED', 'DELETED']);
const FAILED_FILE_STATUSES = new Set(['UPLOAD_FAILED', 'ATTACH_FAILED', 'CANCELED']);

function resolveOptions(options = {}, submitOptions = {}) {
  const projectId = submitOptions.projectId ?? options.projectId;
  if (!projectId) {
    return connectorError('invalid-content', 'Choose a Smartling project for this job.');
  }
  return {
    projectId,
    autoAuthorize: submitOptions.autoAuthorize ?? false,
    workflowUid: submitOptions.workflowUid || undefined,
  };
}

function filePrefix(site) {
  return `/${site.org}/${site.site}`;
}

// Smartling needs an extension to detect the file type, so extensionless pages get `.html`.
function toFilePath(path) {
  const clean = path.startsWith('/') ? path : `/${path}`;
  const last = clean.slice(clean.lastIndexOf('/') + 1);
  return last.includes('.') ? clean : `${clean}.html`;
}

function filesFor(items) {
  return Object.fromEntries(items.map(({ id, path }) => [id, toFilePath(path)]));
}

function fileUri(state, id) {
  return `${state.prefix}${state.files[id]}`;
}

function jobPath(state) {
  return `/jobs-api/v3/projects/${q(state.projectId)}/jobs/${q(state.jobUid)}`;
}

function jobName(title, submissionKey) {
  const suffix = ` (${submissionKey})`;
  const room = MAX_JOB_NAME - suffix.length;
  return `${(title ?? '').slice(0, Math.max(room, 0))}${suffix}`.slice(-MAX_JOB_NAME);
}

async function getProject(host, projectId) {
  return call(host, 'GET', `/projects-api/v2/projects/${q(projectId)}`);
}

// Uses the accountUid site option, or looks it up from the deprecated projectId option.
async function resolveAccount(host, options = {}) {
  if (options.accountUid) {
    return { accountUid: options.accountUid };
  }
  if (!options.projectId) {
    return connectorError('invalid-content', 'Set the Smartling accountUid site option.');
  }
  const project = await getProject(host, options.projectId);
  if (project.error) {
    return project;
  }
  return { accountUid: project.data.accountUid, project: project.data };
}

// Lists the account's non-archived projects. A failed later page or the page cap marks the
// list incomplete; a failed first page is an error.
async function listProjects(host, accountUid) {
  const items = [];
  for (let page = 0; page < PROJECTS_MAX_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call(host, 'GET', `/accounts-api/v2/accounts/${q(accountUid)}/projects?offset=${items.length}&limit=${PROJECTS_PAGE_SIZE}`);
    if (res.error) {
      return page === 0 ? res : { items: items.filter((p) => !p.archived), incomplete: true };
    }
    const pageItems = res.data.items ?? [];
    items.push(...pageItems);
    const done = !pageItems.length || (Number.isFinite(res.data.totalCount)
      ? items.length >= res.data.totalCount
      : pageItems.length < PROJECTS_PAGE_SIZE);
    if (done) {
      return { items: items.filter((p) => !p.archived), incomplete: false };
    }
  }
  return { items: items.filter((p) => !p.archived), incomplete: true };
}

function enabledTargets(project) {
  return (project.targetLocales ?? [])
    .filter(({ enabled }) => enabled !== false)
    .map(({ localeId }) => localeId);
}

async function checkWorkflow(host, project, workflowUid, targets) {
  const res = await call(host, 'POST', `/workflows-api/v3/accounts/${q(project.accountUid)}/workflows`, {
    json: { workflowUids: [workflowUid], limit: 1 },
  });
  if (res.error) {
    return res;
  }
  const workflow = (res.data.items ?? []).find((item) => item.workflowUid === workflowUid);
  if (!workflow) {
    return connectorError('invalid-content', `Smartling workflow ${workflowUid} was not found.`);
  }
  const name = workflow.workflowName || workflowUid;
  if (!workflow.localePairs?.length) {
    return connectorError('invalid-content', `Smartling workflow "${name}" has no locale pairs and can't authorize jobs.`);
  }
  const covered = new Set(workflow.localePairs
    .filter((pair) => pair.sourceLocaleId === project.sourceLocaleId)
    .flatMap((pair) => pair.targetLocaleIds ?? []));
  const missing = targets.filter((lang) => !covered.has(lang));
  if (missing.length) {
    return connectorError('unsupported-language', `Smartling workflow "${name}" doesn't cover: ${missing.join(', ')}.`);
  }
  return {};
}

// With the deprecated projectId option, lists that project's languages. Otherwise merges the
// languages of every active project in the account by source locale.
async function languages({ options }, host) {
  let projects;
  if (options.projectId) {
    const res = await getProject(host, options.projectId);
    if (res.error) {
      return res;
    }
    projects = [res.data];
  } else {
    const account = await resolveAccount(host, options);
    if (account.error) {
      return account;
    }
    const list = await listProjects(host, account.accountUid);
    if (list.error) {
      return list;
    }
    projects = await mapLimit(list.items, STATUS_CONCURRENCY, (p) => getProject(host, p.projectId));
    const failed = projects.find((res) => res.error);
    if (failed) {
      return failed;
    }
    projects = projects.map(({ data }) => data);
  }
  const bySource = new Map();
  projects.forEach((project) => {
    const targets = bySource.get(project.sourceLocaleId) ?? new Set();
    enabledTargets(project).forEach((lang) => targets.add(lang));
    bySource.set(project.sourceLocaleId, targets);
  });
  const pairs = [...bySource]
    .filter(([source, targets]) => source && targets.size)
    .map(([source, targets]) => ({ source, targets: [...targets] }));
  return { pairs };
}

async function startJob(host, {
  resolved, title, targets, dueDate, submissionKey,
}) {
  const project = await getProject(host, resolved.projectId);
  if (project.error) {
    return project;
  }
  if (resolved.autoAuthorize && resolved.workflowUid) {
    const check = await checkWorkflow(host, project.data, resolved.workflowUid, targets);
    if (check.error) {
      return check;
    }
  }
  const job = await call(host, 'POST', `/jobs-api/v3/projects/${q(resolved.projectId)}/jobs`, {
    json: {
      jobName: jobName(title, submissionKey),
      targetLocaleIds: targets,
      referenceNumber: submissionKey,
      ...(dueDate ? { dueDate } : {}),
    },
  });
  if (job.error) {
    return job;
  }
  return { jobUid: job.data.translationJobUid };
}

function newState(site, resolved, jobUid, items, targets) {
  return {
    projectId: resolved.projectId,
    jobUid,
    autoAuthorize: resolved.autoAuthorize,
    ...(resolved.workflowUid ? { workflowUid: resolved.workflowUid } : {}),
    prefix: filePrefix(site),
    targets,
    files: filesFor(items),
  };
}

// Each submit call creates one job with one batch.
async function submit({
  site, options, submitOptions, title, items, targets, dueDate, submissionKey,
}, host) {
  const resolved = resolveOptions(options, submitOptions);
  if (resolved.error) {
    return resolved;
  }
  const started = await startJob(host, {
    resolved, title, targets, dueDate, submissionKey,
  });
  if (started.error) {
    return started;
  }
  const state = newState(site, resolved, started.jobUid, items, targets);
  const uris = items.map(({ id }) => fileUri(state, id));

  const localeWorkflows = state.autoAuthorize && state.workflowUid
    ? targets.map((targetLocaleId) => ({ targetLocaleId, workflowUid: state.workflowUid }))
    : undefined;
  const batch = await call(host, 'POST', `/job-batches-api/v2/projects/${q(state.projectId)}/batches`, {
    json: {
      authorize: state.autoAuthorize,
      translationJobUid: state.jobUid,
      fileUris: uris,
      ...(localeWorkflows ? { localeWorkflows } : {}),
    },
  });
  if (batch.error) {
    return batch;
  }

  // Smartling starts the batch once every declared file is uploaded, so stop at the first failure.
  const uploadPath = `/job-batches-api/v2/projects/${q(state.projectId)}/batches/${q(batch.data.batchUid)}/file`;
  for (const [i, item] of items.entries()) {
    const form = multipart([
      {
        name: 'file', value: item.html, filename: state.files[item.id].split('/').pop(), contentType: 'text/html',
      },
      { name: 'fileUri', value: uris[i] },
      { name: 'fileType', value: 'html' },
      ...targets.map((lang) => ({ name: 'localeIdsToAuthorize[]', value: lang })),
    ]);
    // eslint-disable-next-line no-await-in-loop
    const upload = await call(host, 'POST', uploadPath, form);
    if (upload.error) {
      return { error: { ...upload.error, message: `upload of ${item.id} failed: ${upload.error.message}` } };
    }
  }

  return { state, jobs: [{ id: state.jobUid, targets }] };
}

async function batchFiles(host, projectId, jobUid) {
  const list = await call(host, 'GET', `/job-batches-api/v2/projects/${q(projectId)}/batches?translationJobUid=${q(jobUid)}`);
  if (list.error) {
    return list;
  }
  const details = await mapLimit(list.data.items ?? [], STATUS_CONCURRENCY, ({ batchUid }) => call(
    host,
    'GET',
    `/job-batches-api/v2/projects/${q(projectId)}/batches/${q(batchUid)}`,
  ));
  const failed = details.find((res) => res.error);
  if (failed) {
    return failed;
  }
  return { files: details.flatMap(({ data }) => data.files ?? []) };
}

// Finds the job from an interrupted submit. The job counts only if every file was uploaded.
// Otherwise the job is cancelled so the host can submit again.
async function reconcile({
  site, options, submitOptions, submissionKey, items = [], targets = [],
}, host) {
  const resolved = resolveOptions(options, submitOptions);
  if (resolved.error) {
    return resolved;
  }
  const res = await call(host, 'GET', `/jobs-api/v3/projects/${q(resolved.projectId)}/jobs?jobName=${q(submissionKey)}`);
  if (res.error) {
    return res;
  }
  const job = (res.data.items ?? []).find((item) => item.referenceNumber === submissionKey
    && !INACTIVE_JOB_STATUSES.has(item.jobStatus));
  if (!job) {
    return { notFound: true };
  }
  const state = newState(
    site,
    resolved,
    job.translationJobUid,
    items,
    targets.length ? targets : (job.targetLocaleIds ?? []),
  );
  const batches = await batchFiles(host, state.projectId, state.jobUid);
  if (batches.error) {
    return batches;
  }
  const uploaded = new Set(batches.files
    .filter((file) => !FAILED_FILE_STATUSES.has(file.status))
    .map((file) => file.fileUri));
  const complete = items.length > 0 && items.every(({ id }) => uploaded.has(fileUri(state, id)));
  if (complete) {
    return { state };
  }
  const cancelled = await call(host, 'POST', `${jobPath(state)}/cancel`, {
    json: { reason: 'Incomplete upload, resubmitting' },
  });
  if (cancelled.error) {
    return cancelled;
  }
  return { notFound: true };
}

async function projectChoices(host, options) {
  const account = await resolveAccount(host, options);
  if (account.error) {
    return account;
  }
  const list = await listProjects(host, account.accountUid);
  if (list.error) {
    return list;
  }
  return {
    items: list.items.map(({ projectId, projectName }) => ({
      value: projectId, label: projectName || projectId,
    })),
    ...(list.incomplete ? { incomplete: true } : {}),
  };
}

async function searchWorkflows(host, accountUid, filter) {
  const res = await call(host, 'POST', `/workflows-api/v3/accounts/${q(accountUid)}/workflows`, {
    json: { ...filter, limit: WORKFLOWS_LIMIT },
  });
  if (res.error) {
    return { items: [], incomplete: true };
  }
  const items = res.data.items ?? [];
  const truncated = items.length >= WORKFLOWS_LIMIT || res.data.totalCount > items.length;
  return { items, incomplete: truncated };
}

// Lists workflows that can authorize jobs from the project's source locale: the project's own
// workflows plus the account-wide CUSTOM and LOCKED ones.
async function workflowChoices(host, options, submitOptions) {
  const projectDefault = { value: '', label: 'Project default' };
  const projectId = submitOptions.projectId ?? options.projectId;
  if (!projectId) {
    return { items: [projectDefault] };
  }
  const project = await getProject(host, projectId);
  if (project.error) {
    return project;
  }
  const accountUid = options.accountUid ?? project.data.accountUid;
  const results = await Promise.all([
    { projectId },
    { localePairManagementType: 'CUSTOM' },
    { localePairManagementType: 'LOCKED' },
  ].map((filter) => searchWorkflows(host, accountUid, filter)));
  const { sourceLocaleId } = project.data;
  const byUid = new Map(results
    .flatMap((result) => result.items)
    .filter((workflow) => !workflow.projectId || workflow.projectId === projectId)
    .filter((workflow) => workflow.localePairs
      ?.some((pair) => pair.sourceLocaleId === sourceLocaleId))
    .map((workflow) => [workflow.workflowUid, {
      value: workflow.workflowUid, label: workflow.workflowName || workflow.workflowUid,
    }]));
  const incomplete = results.some((result) => result.incomplete);
  const items = [projectDefault, ...byUid.values()];
  return incomplete ? { items, incomplete } : { items };
}

async function choices({
  options = {}, submitOptions = {}, scope, field,
}, host) {
  if (scope === 'submit' && field === 'projectId') {
    return projectChoices(host, options);
  }
  if (scope === 'submit' && field === 'workflowUid') {
    return workflowChoices(host, options, submitOptions);
  }
  return connectorError('not-found', `Smartling has no choices for ${scope} option ${field}.`);
}

function withoutCancel(cancels, lang) {
  const { [lang]: _, ...rest } = cancels ?? {};
  return Object.keys(rest).length ? rest : undefined;
}

function withCancelled(state, langs) {
  const { cancels: _, ...rest } = state;
  const cancels = langs.reduce(withoutCancel, state.cancels);
  return {
    ...rest,
    cancelled: [...new Set([...(state.cancelled ?? []), ...langs])],
    ...(cancels ? { cancels } : {}),
  };
}

function withoutPendingCancel(state, lang) {
  const { cancels: _, ...rest } = state;
  const cancels = withoutCancel(state.cancels, lang);
  return cancels ? { ...rest, cancels } : rest;
}

// Checks each pending locale cancel once. Smartling may forget a finished process, so a
// missing process falls back to the job's locales.
async function settleCancels(host, prior) {
  let state = prior;
  let job;
  for (const [lang, processUid] of Object.entries(prior.cancels ?? {})) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call(host, 'GET', `${jobPath(state)}/processes/${q(processUid)}`);
    if (res.error && res.error.code !== 'not-found') {
      return res;
    }
    const processState = res.error ? 'NOT_FOUND' : res.data.processState;
    if (processState === 'COMPLETED') {
      state = withCancelled(state, [lang]);
    } else if (processState === 'FAILED') {
      state = withoutPendingCancel(state, lang);
    } else if (processState === 'NOT_FOUND') {
      if (!job) {
        // eslint-disable-next-line no-await-in-loop
        job = await call(host, 'GET', jobPath(state));
        if (job.error) {
          return job;
        }
      }
      state = (job.data.targetLocaleIds ?? []).includes(lang)
        ? withoutPendingCancel(state, lang)
        : withCancelled(state, [lang]);
    }
  }
  return { state };
}

function percent({ completedStringCount = 0, excludedStringCount = 0 }, total) {
  const translatable = total - excludedStringCount;
  if (translatable <= 0) {
    return 100;
  }
  return Math.floor((completedStringCount / translatable) * 100);
}

function itemStatus(fileStatus, lang, autoAuthorize) {
  if (!fileStatus) {
    return { status: 'queued', percent: 0 };
  }
  const total = fileStatus.totalStringCount ?? 0;
  if (total <= 0) {
    return { status: 'ready', percent: 100 };
  }
  const locale = (fileStatus.items ?? []).find((item) => item.localeId === lang);
  if (!locale) {
    return { status: autoAuthorize ? 'queued' : 'awaiting-authorization', percent: 0 };
  }
  const pct = percent(locale, total);
  if (pct >= 100) {
    return { status: 'ready', percent: 100 };
  }
  if (!autoAuthorize && !locale.authorizedStringCount && !locale.completedStringCount) {
    return { status: 'awaiting-authorization', percent: pct };
  }
  return { status: 'in-progress', percent: pct };
}

async function status({ state: prior }, host) {
  const settled = await settleCancels(host, prior);
  if (settled.error) {
    return settled;
  }
  const { state } = settled;
  const cancelled = new Set(state.cancelled ?? []);
  const ids = Object.keys(state.files);
  const fileStatuses = await mapLimit(ids, STATUS_CONCURRENCY, (id) => call(
    host,
    'GET',
    `/files-api/v2/projects/${q(state.projectId)}/file/status?fileUri=${q(fileUri(state, id))}`,
  ));
  const failed = fileStatuses.find((res) => res.error && res.error.code !== 'not-found');
  if (failed) {
    return failed;
  }

  const items = [];
  let sum = 0;
  ids.forEach((id, i) => {
    const fileStatus = fileStatuses[i].error ? undefined : fileStatuses[i].data;
    state.targets.forEach((lang) => {
      if (cancelled.has(lang)) {
        items.push({ id, lang, status: 'cancelled' });
        sum += 100;
        return;
      }
      const result = itemStatus(fileStatus, lang, state.autoAuthorize);
      items.push({ id, lang, status: result.status });
      sum += result.percent;
    });
  });
  const progress = items.length ? sum / items.length / 100 : undefined;
  return { state, items, ...(progress === undefined ? {} : { progress }) };
}

async function fetch({ state, lang, ids }, host) {
  const results = await mapLimit(ids, STATUS_CONCURRENCY, (id) => {
    if (!state.files[id]) {
      return connectorError('not-found', `item ${id} is not in this job`);
    }
    return call(
      host,
      'GET',
      `/files-api/v2/projects/${q(state.projectId)}/locales/${q(lang)}/file?fileUri=${q(fileUri(state, id))}`,
      { raw: true },
    );
  });
  const failed = results.find((res) => res.error);
  if (failed) {
    return failed;
  }
  return { state, items: ids.map((id, i) => ({ id, lang, html: results[i].text })) };
}

async function cancel({ state, lang }, host) {
  if (!lang) {
    const res = await call(host, 'POST', `${jobPath(state)}/cancel`, {
      json: { reason: 'Cancelled in Experience Workspace' },
    });
    if (res.error) {
      return res;
    }
    return { state: withCancelled(state, state.targets) };
  }
  const res = await call(host, 'DELETE', `${jobPath(state)}/locales/${q(lang)}`);
  if (res.error) {
    return res;
  }
  if (res.status === 202 && res.data.processUid) {
    return { state: { ...state, cancels: { ...state.cancels, [lang]: res.data.processUid } } };
  }
  return { state: withCancelled(state, [lang]) };
}

export default {
  languages, submit, reconcile, choices, status, fetch, cancel,
};
