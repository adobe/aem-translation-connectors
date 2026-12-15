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
const PROJECTS_PAGE_SIZE = 500;
const PROJECTS_MAX_PAGES = 20;
const WORKFLOWS_LIMIT = 500;
const INACTIVE_JOB_STATUSES = new Set(['CANCELLED', 'CLOSED', 'DELETED']);
const ACTIVE_JOB_STATUSES = ['DRAFT', 'AWAITING_AUTHORIZATION', 'IN_PROGRESS', 'COMPLETED'];
const LIST_PAGE_SIZE = 100;
const LIST_MAX_PAGES = 10;
const FAILED_FILE_STATUSES = new Set(['UPLOAD_FAILED', 'ATTACH_FAILED', 'CANCELED']);
// A batch lists every declared file as DRAFT until its upload arrives.
const NOT_UPLOADED_STATUSES = new Set([...FAILED_FILE_STATUSES, 'DRAFT']);

const q = encodeURIComponent;

function vendorErrors(body) {
  try {
    return JSON.parse(body)?.response?.errors ?? [];
  } catch {
    return [];
  }
}

// Some errors have an empty message, so fall back to their keys, e.g. resource.not.found.
function vendorMessage(body, fallback) {
  const errors = vendorErrors(body);
  const messages = errors.map(({ message }) => message).filter(Boolean);
  if (messages.length) {
    return messages.join('; ');
  }
  const keys = errors.map(({ key }) => key).filter(Boolean);
  return keys.length ? `${fallback} (${keys.join(', ')})` : fallback;
}

// Smartling reports some missing resources as 400 with a *.not.found key, e.g. file.not.found.
function isNotFound(res) {
  return res.status === 404 || (res.status === 400
    && vendorErrors(res.body).some(({ key }) => String(key ?? '').endsWith('.not.found')));
}

// Retry-After is either whole seconds or an HTTP date.
function retryAfterSeconds(value) {
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) {
    return Number(text);
  }
  const date = Date.parse(text);
  if (Number.isNaN(date)) {
    return 60;
  }
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

async function call(host, method, path, {
  json, body, bodyEncoding, contentType, raw = false, allowLocked = false,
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
  // Smartling answers 423 while it is still processing a new file.
  if (allowLocked && res.status === 423) {
    return { locked: true };
  }
  const fallback = `Smartling returned ${res.status} for ${method} ${path.split('?')[0]}`;
  if (res.status === 401 || res.status === 403) {
    return connectorError('auth-failed', vendorMessage(res.body, 'Smartling rejected the credentials'));
  }
  if (res.status === 429) {
    return connectorError('rate-limited', 'Smartling rate limit reached', {
      retryAfter: retryAfterSeconds(res.headers?.['retry-after']),
    });
  }
  if (isNotFound(res)) {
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

// Follows offset and limit until totalCount is reached. On a failed page it returns the error
// with the items read so far. Hitting the page cap marks the list incomplete.
async function listPages(host, path, pageSize, maxPages) {
  const items = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 0; page < maxPages; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call(host, 'GET', `${path}${sep}offset=${items.length}&limit=${pageSize}`);
    if (res.error) {
      return { error: res.error, items };
    }
    const pageItems = res.data.items ?? [];
    items.push(...pageItems);
    const done = !pageItems.length || (Number.isFinite(res.data.totalCount)
      ? items.length >= res.data.totalCount
      : pageItems.length < pageSize);
    if (done) {
      return { items, incomplete: false };
    }
  }
  return { items, incomplete: true };
}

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

// The submission key keeps separate jobs on the same page from overwriting each other's file.
function filePrefix(site, submissionKey) {
  return `/${site.org}/${site.site}/${submissionKey}`;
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

function duplicatePaths(items) {
  const seen = new Map();
  for (const { path } of items) {
    const file = toFilePath(path);
    if (seen.has(file) && seen.get(file) !== path) {
      return connectorError('invalid-content', `Pages ${seen.get(file)} and ${path} would use the same Smartling file.`);
    }
    seen.set(file, path);
  }
  return null;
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
  const res = await listPages(
    host,
    `/accounts-api/v2/accounts/${q(accountUid)}/projects`,
    PROJECTS_PAGE_SIZE,
    PROJECTS_MAX_PAGES,
  );
  if (res.error && !res.items.length) {
    return { error: res.error };
  }
  const items = res.items.filter((p) => !p.archived);
  return { items, incomplete: Boolean(res.error || res.incomplete), pageError: res.error };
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
    // A partial list would hide languages, so it's an error here.
    if (list.incomplete) {
      return list.pageError
        ? { error: list.pageError }
        : connectorError('vendor-error', 'The Smartling account has too many projects to list.');
    }
    // The project list has no target locales, so each project is read on its own.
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
  const enabled = new Set(enabledTargets(project.data));
  const unsupported = targets.filter((lang) => !enabled.has(lang));
  if (unsupported.length) {
    const name = project.data.projectName || resolved.projectId;
    return connectorError('unsupported-language', `Smartling project "${name}" doesn't support: ${unsupported.join(', ')}.`);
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

function newState({
  site, submissionKey, resolved, jobUid, batchUid, items, targets,
}) {
  return {
    projectId: resolved.projectId,
    jobUid,
    ...(batchUid ? { batchUid } : {}),
    autoAuthorize: resolved.autoAuthorize,
    ...(resolved.workflowUid ? { workflowUid: resolved.workflowUid } : {}),
    prefix: filePrefix(site, submissionKey),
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
  const duplicate = duplicatePaths(items);
  if (duplicate) {
    return duplicate;
  }
  const started = await startJob(host, {
    resolved, title, targets, dueDate, submissionKey,
  });
  if (started.error) {
    return started;
  }
  const state = newState({
    site, submissionKey, resolved, jobUid: started.jobUid, items, targets,
  });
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
  state.batchUid = batch.data.batchUid;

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
  const list = await listPages(
    host,
    `/job-batches-api/v2/projects/${q(projectId)}/batches?translationJobUid=${q(jobUid)}`,
    LIST_PAGE_SIZE,
    LIST_MAX_PAGES,
  );
  if (list.error) {
    return { error: list.error };
  }
  if (list.incomplete) {
    return connectorError('vendor-error', `Job ${jobUid} has too many batches to check.`);
  }
  const details = await mapLimit(list.items, STATUS_CONCURRENCY, ({ batchUid }) => call(
    host,
    'GET',
    `/job-batches-api/v2/projects/${q(projectId)}/batches/${q(batchUid)}`,
  ));
  const failed = details.find((res) => res.error);
  if (failed) {
    return failed;
  }
  return {
    // The batch detail response doesn't include its own batchUid.
    batches: details.map(({ data }, i) => ({
      batchUid: list.items[i].batchUid,
      files: data.files ?? [],
    })),
  };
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
  const statuses = ACTIVE_JOB_STATUSES.map((s) => `&translationJobStatus=${s}`).join('');
  const res = await listPages(
    host,
    `/jobs-api/v3/projects/${q(resolved.projectId)}/jobs?jobName=${q(submissionKey)}${statuses}`,
    LIST_PAGE_SIZE,
    LIST_MAX_PAGES,
  );
  if (res.error) {
    return { error: res.error };
  }
  const job = res.items.find((item) => item.referenceNumber === submissionKey
    && !INACTIVE_JOB_STATUSES.has(item.jobStatus));
  if (!job) {
    // Without the full list, notFound could make the host submit a duplicate job.
    return res.incomplete
      ? connectorError('vendor-error', `Too many jobs match ${submissionKey} to check.`)
      : { notFound: true };
  }
  const state = newState({
    site,
    submissionKey,
    resolved,
    jobUid: job.translationJobUid,
    items,
    targets: targets.length ? targets : (job.targetLocaleIds ?? []),
  });
  const found = await batchFiles(host, state.projectId, state.jobUid);
  if (found.error) {
    return found;
  }
  const uris = items.map(({ id }) => fileUri(state, id));
  const batch = found.batches.find(({ files }) => {
    const uploaded = new Set(files
      .filter((file) => !NOT_UPLOADED_STATUSES.has(file.status))
      .map((file) => file.fileUri));
    return uris.length > 0 && uris.every((uri) => uploaded.has(uri));
  });
  if (batch) {
    return { state: { ...state, batchUid: batch.batchUid } };
  }
  const cancelled = await call(host, 'POST', `${jobPath(state)}/cancel`, {
    json: { reason: 'Incomplete upload, resubmitting' },
  });
  if (cancelled.error) {
    return cancelled;
  }
  if (cancelled.status === 202) {
    // The cancel runs in the background. Until it ends, a resubmit could clash with this job.
    const check = await call(host, 'GET', jobPath(state));
    if (check.error) {
      return check;
    }
    if (!INACTIVE_JOB_STATUSES.has(check.data.jobStatus)) {
      return connectorError('vendor-error', `Smartling is still cancelling job ${state.jobUid}. Try again shortly.`);
    }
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

// Checks each pending cancel process once. Smartling may forget a finished process, so a
// missing process falls back to the job's locales.
async function settleCancels(host, prior) {
  let state = prior;
  let job;
  const processes = new Map();
  for (const [lang, processUid] of Object.entries(prior.cancels ?? {})) {
    if (!processes.has(processUid)) {
      // eslint-disable-next-line no-await-in-loop
      processes.set(processUid, await call(host, 'GET', `${jobPath(state)}/processes/${q(processUid)}`));
    }
    const res = processes.get(processUid);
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
      const gone = job.data.jobStatus === 'CANCELLED'
        || !(job.data.targetLocaleIds ?? []).includes(lang);
      state = gone ? withCancelled(state, [lang]) : withoutPendingCancel(state, lang);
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
  const authorized = locale.authorizedStringCount ?? 0;
  const unauthorized = total - (locale.excludedStringCount ?? 0)
    - (locale.completedStringCount ?? 0) - authorized;
  if (!autoAuthorize && !authorized && unauthorized > 0) {
    return { status: 'awaiting-authorization', percent: pct };
  }
  return { status: 'in-progress', percent: pct };
}

// A file the batch failed to upload or attach never gets a file status, so ask the batch.
async function rejectedFiles(host, state, missing) {
  if (!missing.length || !state.batchUid) {
    return { ids: new Set() };
  }
  const res = await call(host, 'GET', `/job-batches-api/v2/projects/${q(state.projectId)}/batches/${q(state.batchUid)}`);
  if (res.error) {
    return res.error.code === 'not-found' ? { ids: new Set() } : res;
  }
  const failedUris = new Set((res.data.files ?? [])
    .filter((file) => FAILED_FILE_STATUSES.has(file.status))
    .map((file) => file.fileUri));
  return { ids: new Set(missing.filter((id) => failedUris.has(fileUri(state, id)))) };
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
    { allowLocked: true },
  ));
  const failed = fileStatuses.find((res) => res.error && res.error.code !== 'not-found');
  if (failed) {
    return failed;
  }
  const rejected = await rejectedFiles(host, state, ids.filter((id, i) => !fileStatuses[i].data));
  if (rejected.error) {
    return rejected;
  }

  const items = [];
  let sum = 0;
  ids.forEach((id, i) => {
    const fileStatus = fileStatuses[i].data;
    state.targets.forEach((lang) => {
      if (cancelled.has(lang)) {
        items.push({ id, lang, status: 'cancelled' });
        sum += 100;
        return;
      }
      if (rejected.ids.has(id)) {
        items.push({ id, lang, status: 'failed' });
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

// A 202 means Smartling cancels in the background; `status` settles the process later.
function asyncCancel(state, res, langs) {
  if (res.status !== 202) {
    return { state: withCancelled(state, langs) };
  }
  const { processUid } = res.data ?? {};
  if (!processUid) {
    return connectorError('vendor-error', 'Smartling accepted the cancel but returned no process id to track it');
  }
  const cancels = langs.reduce((acc, lang) => ({ ...acc, [lang]: processUid }), state.cancels);
  return { state: { ...state, cancels } };
}

async function cancel({ state, lang }, host) {
  if (!lang) {
    const res = await call(host, 'POST', `${jobPath(state)}/cancel`, {
      json: { reason: 'Cancelled in Experience Workspace' },
    });
    if (res.error) {
      return res;
    }
    const open = state.targets.filter((target) => !state.cancelled?.includes(target));
    return asyncCancel(state, res, open);
  }
  const res = await call(host, 'DELETE', `${jobPath(state)}/locales/${q(lang)}`);
  if (res.error) {
    return res;
  }
  return asyncCancel(state, res, [lang]);
}

export default {
  languages, submit, reconcile, choices, status, fetch, cancel,
};
