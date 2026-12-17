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

export const SDK_CONTRACT_VERSION = 1;

export const BUNDLE_FILE = 'connector.js';

export const ITEM_KINDS = Object.freeze(['html', 'asset', 'external']);

export const DEFAULT_KINDS = Object.freeze(['html']);

export const ITEM_STATUSES = Object.freeze([
  'queued',
  'awaiting-authorization',
  'in-progress',
  'ready',
  'failed',
  'cancelled',
]);

export const AUTH_PROFILES = Object.freeze([
  'api-key-header',
  'bearer-static',
  'basic',
  'token-exchange',
  'oauth-client-credentials',
  'oauth-password',
  'platform-credential',
  'user-session',
]);

export const HOST_MESSAGE_TYPES = Object.freeze(['egress', 'upload', 'log']);

export const DEFAULT_EGRESS_HEADERS = Object.freeze([
  'accept', 'accept-language', 'content-type', 'if-match', 'if-none-match', 'if-modified-since',
]);

export const FORBIDDEN_EGRESS_HEADERS = Object.freeze([
  'authorization', 'proxy-authorization', 'cookie', 'host', 'content-length',
  'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
  'forwarded', 'from', 'user-agent', 'x-real-ip', 'true-client-ip',
]);

export const FORBIDDEN_EGRESS_HEADER_PREFIXES = Object.freeze(['x-forwarded-', 'cf-']);

export const ASYNC_REQUIRED_METHODS = Object.freeze(['languages', 'submit', 'status', 'fetch']);

export const OPTIONAL_METHODS = Object.freeze(['reconcile', 'cancel', 'choices']);

// `inline` connectors return translations from `submit`, so `status` and `fetch` are optional.
export const DELIVERY_MODES = Object.freeze(['async', 'inline']);

export const INLINE_REQUIRED_METHODS = Object.freeze(['languages', 'submit']);

export const LIMITS = Object.freeze({
  stateBytes: 64 * 1024,
  egressBodyBytes: 10 * 1024 * 1024,
  maxBatchBytes: 7 * 1024 * 1024,
  workerTimeoutMs: 15_000,
  browserTimeoutMs: 30_000,
});

/**
 * @typedef {'html'|'asset'|'external'} ItemKind
 * @typedef {'queued'|'awaiting-authorization'|'in-progress'|'ready'|'failed'|'cancelled'}
 *   ItemStatus
 * @typedef {Record<string, unknown>} State Opaque JSON, at most 64 KB. Vendor ids and cursors
 *   only, never content or secrets.
 * @typedef {Record<string, unknown>} Options Site options, validated against the manifest's
 *   `options` schema.
 */

/**
 * @typedef {object} Site The Experience Workspace site that makes the call. The host sets it
 *   on every method input. Connectors read it, for example to keep vendor file names unique
 *   when sites share a vendor project. It is never a secret.
 * @property {string} org
 * @property {string} site
 */

/**
 * @typedef {object} HtmlItem
 * @property {string} id
 * @property {'html'} kind
 * @property {string} html Content marked `translate="no"` must stay untranslated.
 * @property {string} path
 * @property {string} sourceLang
 */

/**
 * @typedef {object} AssetItem
 * @property {string} id
 * @property {'asset'} kind
 * @property {string} path
 * @property {string} contentType
 * @property {number} size
 * @property {string} sourceLang
 * @property {string[]} pages
 */

/**
 * @typedef {object} ExternalItem
 * @property {string} id
 * @property {'external'} kind
 * @property {string} ref
 * @property {string} path
 * @property {string} sourceLang
 * @property {string[]} pages
 */

/** @typedef {HtmlItem|AssetItem|ExternalItem} Item */

/**
 * @typedef {object} LanguagePair
 * @property {string} source
 * @property {string[]} targets
 */

/**
 * @typedef {object} LanguagesResult
 * @property {LanguagePair[]|'any'} pairs
 */

/**
 * @typedef {object} SubmitInput
 * @property {Site} site
 * @property {Options} options
 * @property {Record<string, unknown>} [submitOptions]
 * @property {Record<string, { path: string, contentType: string, body: string }>} [context]
 *   Files read from DA, keyed by manifest name.
 * @property {string} title
 * @property {Item[]} items
 * @property {string[]} targets
 * @property {string} [dueDate] ISO 8601 date.
 * @property {string} submissionKey Passed to the vendor so `reconcile` can find the job.
 */

/**
 * @typedef {object} ReconcileInput The host calls `reconcile` when it can't tell whether a
 *   `submit` reached the vendor, with the inputs of that submit minus the content.
 * @property {Site} site
 * @property {Options} options
 * @property {Record<string, unknown>} [submitOptions]
 * @property {string} submissionKey
 * @property {{ id: string, path: string }[]} items
 * @property {string[]} targets
 */

/**
 * @typedef {object} ReconcileResult Return the full `state` only when every item reached the
 *   vendor. Otherwise clean up the partial job and return `notFound`, so the host submits again.
 * @property {State} [state]
 * @property {true} [notFound]
 */

/**
 * @typedef {object} ChoicesInput
 * @property {Site} site
 * @property {Options} options The site options entered so far. They may be incomplete.
 * @property {Record<string, unknown>} [submitOptions] The submit options entered so far.
 * @property {'site'|'submit'} scope `site` for an `options` field, `submit` for a
 *   `submitOptions` field.
 * @property {string} field A field marked `x-choices: true`.
 */

/**
 * @typedef {object} ChoicesResult
 * @property {{ value: string, label: string }[]} items
 * @property {boolean} [incomplete] Set when the list was cut short, so the UI still accepts
 *   a typed value.
 */

/**
 * @typedef {object} SubmitResult
 * @property {State} state
 * @property {{ id: string, targets: string[] }[]} jobs
 * @property {FetchedItem[]} [items] Required for `inline` delivery: the translations, one per
 *   submitted item and target. The host saves them and doesn't call `status` or `fetch`.
 */

/**
 * @typedef {object} StatusResult
 * @property {State} state
 * @property {{ id: string, lang: string, status: ItemStatus }[]} items
 * @property {number} [progress] 0 to 1.
 */

/**
 * @typedef {{ id: string, lang: string, html: string }
 *   | { id: string, lang: string, url: string, contentType: string }} FetchedItem
 */

/**
 * @typedef {object} FetchResult
 * @property {State} state
 * @property {FetchedItem[]} items
 */

/**
 * @typedef {object} EgressMessage
 * @property {'egress'} type
 * @property {string} url Must be on an `egressHosts` host.
 * @property {string} [method]
 * @property {Record<string, string>} [headers] Only `DEFAULT_EGRESS_HEADERS` and the
 *   manifest's `egressHeaders`. The gateway rejects any other header with
 *   `header-not-allowed`. It does not drop it. Values must not contain CR, LF or NUL.
 * @property {string} [body]
 * @property {'base64'} [bodyEncoding] For binary bodies such as zip or multipart.
 */

/**
 * @typedef {object} UploadMessage
 * @property {'upload'} type
 * @property {string} itemId
 * @property {string} url Pre-signed URL on a `signedUrlHosts` host.
 * @property {string} [method]
 * @property {Record<string, string>} [headers]
 */

/**
 * @typedef {object} LogMessage
 * @property {'log'} type
 * @property {'debug'|'info'|'warn'|'error'} level
 * @property {string} message
 * @property {Record<string, unknown>} [data] Diagnostics. No content.
 */

/**
 * @typedef {object} HostResponse The vendor's response to an egress or upload.
 * @property {number} status
 * @property {Record<string, string>} headers Lowercase names.
 * @property {string} body
 * @property {'base64'} [bodyEncoding] Set when the body is binary.
 */

/**
 * @typedef {object} Host
 * @property {(msg: EgressMessage|UploadMessage|LogMessage)
 *   => Promise<HostResponse|import('./errors.js').ErrorResult|{}>} message
 *   The only I/O a connector may do. Resolves to an ErrorResult with a host error code
 *   (`timeout`, `payload-too-large`, `vendor-sign-in-required`, `unsupported-message`) when
 *   the host stops the call. `log` resolves to `{}`.
 */

/**
 * @typedef {import('./errors.js').ErrorResult} ErrorResult
 */

/**
 * @typedef {object} Connector Each method also gets the {@link Host} as its second argument,
 *   for example `submit(input, host)`.
 * @property {(input: { site: Site, options: Options })
 *   => Promise<LanguagesResult|ErrorResult>} languages
 * @property {(input: SubmitInput) => Promise<SubmitResult|ErrorResult>} submit
 * @property {(input: ReconcileInput) => Promise<ReconcileResult|ErrorResult>} [reconcile]
 * @property {(input: { site: Site, options: Options, state: State })
 *   => Promise<StatusResult|ErrorResult>} [status] Required for `async` delivery.
 * @property {(input: { site: Site, options: Options, state: State, lang: string,
 *   ids: string[] }) => Promise<FetchResult|ErrorResult>} [fetch] Required for `async`
 *   delivery. Must be repeatable until the vendor job closes.
 * @property {(input: { site: Site, options: Options, state: State, lang?: string })
 *   => Promise<{ state: State }|ErrorResult>} [cancel]
 * @property {(input: ChoicesInput) => Promise<ChoicesResult|ErrorResult>} [choices]
 *   Required when an option field has `x-choices: true`.
 */
