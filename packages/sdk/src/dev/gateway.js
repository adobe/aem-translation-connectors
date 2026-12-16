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
import { LIMITS } from '../contract.js';
import { hostMatches } from '../hosts.js';
import { buildTokenRequest, readTokenResponse } from '../token-exchange.js';

export const MAX_BODY = LIMITS.egressBodyBytes;

const MAX_DEADLINE_MS = 30_000;
const EXPIRY_MARGIN_S = 60;
const METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

const RESERVED_SUFFIXES = Object.freeze([
  'localhost', 'local', 'internal', 'intranet', 'corp', 'home', 'lan', 'private',
  'home.arpa', 'arpa', 'onion', 'test', 'invalid', 'example', 'alt',
]);

const ORIGIN_SUFFIXES = Object.freeze(['.da.live', '.aem.page', '.aem.live']);

const HOP_BY_HOP = Object.freeze([
  'connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

const STRIPPED_REQUEST_HEADERS = Object.freeze([
  ...HOP_BY_HOP, 'authorization', 'proxy-authorization', 'cookie', 'host', 'content-length',
]);

const STRIPPED_RESPONSE_HEADERS = Object.freeze([
  ...HOP_BY_HOP, 'set-cookie', 'content-length', 'content-encoding',
]);

export class DevGatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'DevGatewayError';
    this.status = status;
    this.code = code;
  }
}

function invalid(message) {
  return new DevGatewayError(400, 'invalid-request', message);
}

function secretMissing(message) {
  return new DevGatewayError(409, 'secret-missing', message);
}

function authFailed(message) {
  return new DevGatewayError(502, 'auth-failed', message);
}

export function tooLarge(what) {
  return new DevGatewayError(413, 'payload-too-large', `${what} is larger than 10 MB`);
}

/**
 * Checks a vendor URL against the egress policy: https, no port or user info, a public DNS
 * name, and a host in `egressHosts`.
 * @param {URL} url
 * @param {string[]} egressHosts
 * @returns {boolean}
 */
export function isAllowedUrl(url, egressHosts) {
  const { hostname } = url;
  if (url.protocol !== 'https:' || url.port || url.username || url.password) {
    return false;
  }
  if (hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(hostname)
    || !hostname.includes('.') || hostname.endsWith('.')
    || RESERVED_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) {
    return false;
  }
  return hostMatches(hostname, egressHosts);
}

/**
 * Checks a browser `Origin` against the allow list: `https://da.live`, `https://*.da.live`,
 * `https://*.aem.page`, `https://*.aem.live`, and `http://localhost:*`.
 * @param {string} origin
 * @returns {boolean}
 */
export function isAllowedOrigin(origin) {
  if (!URL.canParse(origin)) {
    return false;
  }
  const url = new URL(origin);
  if (url.origin !== origin) {
    return false;
  }
  if (url.protocol === 'http:') {
    return url.hostname === 'localhost';
  }
  return url.protocol === 'https:' && !url.port
    && (url.hostname === 'da.live' || ORIGIN_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)));
}

/**
 * Reads a stream into one buffer, and throws `payload-too-large` once it passes `limit` bytes.
 * @param {AsyncIterable<Uint8Array>|null|undefined} stream
 * @param {number} limit
 * @param {string} what Names the body in the error message.
 * @returns {Promise<Buffer>}
 */
export async function readLimited(stream, limit, what) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream ?? []) {
    size += chunk.length;
    if (size > limit) {
      throw tooLarge(what);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function isStringMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((v) => typeof v === 'string');
}

function isText(contentType) {
  const type = (contentType || '').split(';')[0].trim().toLowerCase();
  return type.startsWith('text/') || /[/+](json|xml)$/.test(type)
    || type === 'application/javascript' || type === 'application/x-www-form-urlencoded';
}

/**
 * Validates the body of `POST /egress`. `scope` is not checked: there is no DA here.
 * @param {unknown} envelope
 */
export function parseEnvelope(envelope) {
  const {
    connector, request, credentials = {}, deadlineMs,
  } = envelope ?? {};
  const {
    url, method = 'GET', headers = {}, body, bodyEncoding,
  } = request ?? {};
  if (typeof connector?.id !== 'string') {
    throw invalid('connector.id is required');
  }
  if (!URL.canParse(url)) {
    throw invalid('request.url is not a valid URL');
  }
  if (!METHODS.includes(method)) {
    throw invalid(`request.method ${method} is not supported`);
  }
  if (!isStringMap(headers)) {
    throw invalid('request.headers must map names to strings');
  }
  if (body !== undefined && body !== null && typeof body !== 'string') {
    throw invalid('request.body must be a string');
  }
  if (bodyEncoding !== undefined && bodyEncoding !== 'base64') {
    throw invalid('request.bodyEncoding must be base64');
  }
  if (body && (method === 'GET' || method === 'HEAD')) {
    throw invalid(`a ${method} request has no body`);
  }
  if (!isStringMap(credentials)) {
    throw invalid('credentials must map names to strings');
  }
  if (deadlineMs !== undefined && !(Number.isFinite(deadlineMs) && deadlineMs > 0)) {
    throw invalid('deadlineMs must be a positive number');
  }
  const bytes = body ? Buffer.from(body, bodyEncoding === 'base64' ? 'base64' : 'utf-8') : undefined;
  if (bytes?.length > MAX_BODY) {
    throw tooLarge('request.body');
  }
  return {
    connector: { id: connector.id, version: String(connector.version) },
    url: new URL(url),
    method,
    headers,
    body: bytes,
    credentials,
    deadlineMs: Math.min(Math.ceil(deadlineMs ?? MAX_DEADLINE_MS), MAX_DEADLINE_MS),
  };
}

const STATIC_PROFILES = {
  'api-key-header': (auth, [key]) => ({ [auth.header]: key }),
  'bearer-static': (auth, [token]) => ({ Authorization: `Bearer ${token}` }),
  basic: (auth, [user, password]) => ({
    Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  }),
};

function credentialValues(manifest, credentials) {
  const values = {};
  (manifest.auth.credentials ?? []).forEach(({ name, required }) => {
    if (credentials[name]) {
      values[name] = credentials[name];
    } else if (required) {
      throw secretMissing(`credential ${name} of ${manifest.id} is not set`);
    }
  });
  return values;
}

function outgoingHeaders(headers, auth) {
  const out = new Headers();
  Object.entries(headers)
    .filter(([name]) => !STRIPPED_REQUEST_HEADERS.includes(name.toLowerCase()))
    .forEach(([name, value]) => out.set(name, value));
  Object.entries(auth).forEach(([name, value]) => out.set(name, value));
  return out;
}

async function respond(res) {
  if (Number(res.headers.get('content-length')) > MAX_BODY) {
    res.body?.cancel().catch(() => {});
    throw tooLarge('vendor response');
  }
  const headers = {};
  res.headers.forEach((value, name) => {
    if (!STRIPPED_RESPONSE_HEADERS.includes(name)) {
      headers[name] = value;
    }
  });
  const bytes = await readLimited(res.body, MAX_BODY, 'vendor response');
  if (!bytes.length || isText(res.headers.get('content-type'))) {
    return { status: res.status, headers, body: bytes.toString('utf-8') };
  }
  return {
    status: res.status, headers, body: bytes.toString('base64'), bodyEncoding: 'base64',
  };
}

/**
 * Creates the `POST /egress` handler for one served connector. Tokens from `token-exchange`
 * are cached in memory, keyed by connector id and a hash of the credentials.
 * @param {object} opts
 * @param {typeof fetch} opts.fetch
 * @param {() => object} opts.getManifest Returns the built manifest of the served connector.
 * @param {(line: string) => void} opts.log Gets one line per call, never with credentials.
 * @param {() => number} [opts.now] The clock for token expiry.
 * @returns {(envelope: unknown) => Promise<object>} Resolves to `{ status, headers, body,
 *   bodyEncoding? }`, or rejects with a `DevGatewayError`.
 */
export function createEgress({
  fetch, getManifest, log, now = Date.now,
}) {
  const tokens = new Map();

  async function signIn({ id, auth, egressHosts }, values, signal) {
    const key = `${id}:${createHash('sha256').update(JSON.stringify(Object.entries(values).sort())).digest('hex')}`;
    const cached = tokens.get(key);
    if (cached?.expiresAt > now()) {
      return cached.accessToken;
    }
    let request;
    try {
      request = buildTokenRequest(auth, values);
    } catch (e) {
      throw secretMissing(e.message);
    }
    if (!isAllowedUrl(new URL(request.url), egressHosts)) {
      throw new DevGatewayError(403, 'egress-denied', `${new URL(request.url).host} is not an egress host`);
    }
    const res = await fetch(request.url, {
      ...request, headers: { ...request.headers, accept: 'application/json' }, redirect: 'manual', signal,
    });
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw authFailed(`the token endpoint returned ${res.status}`);
    }
    const bytes = await readLimited(res.body, MAX_BODY, 'token response');
    let token;
    try {
      token = readTokenResponse(auth, JSON.parse(bytes.toString('utf-8')));
    } catch {
      throw authFailed('the token response has no access token');
    }
    if (token.expiresIn > EXPIRY_MARGIN_S) {
      const expiresAt = now() + (token.expiresIn - EXPIRY_MARGIN_S) * 1000;
      tokens.set(key, { accessToken: token.accessToken, expiresAt });
    }
    return token.accessToken;
  }

  async function authHeaders(manifest, values, signal) {
    const { auth } = manifest;
    if (auth.profile === 'token-exchange') {
      return { Authorization: `Bearer ${await signIn(manifest, values, signal)}` };
    }
    if (!Object.hasOwn(STATIC_PROFILES, auth.profile)) {
      throw invalid(`auth profile ${auth.profile} is not supported by the dev gateway`);
    }
    const args = (auth.credentials ?? []).map(({ name }) => values[name]);
    if (args.some((value) => !value)) {
      throw secretMissing(`a credential the ${auth.profile} profile needs is not set`);
    }
    return STATIC_PROFILES[auth.profile](auth, args);
  }

  async function run(req, manifest) {
    if (req.connector.id !== manifest.id) {
      throw new DevGatewayError(403, 'connector-not-allowed', `this dev gateway serves ${manifest.id}, not ${req.connector.id}`);
    }
    if (!isAllowedUrl(req.url, manifest.egressHosts)) {
      throw new DevGatewayError(403, 'egress-denied', `${req.url.host} is not an egress host of ${manifest.id}`);
    }
    const signal = AbortSignal.timeout(req.deadlineMs);
    try {
      const auth = await authHeaders(manifest, credentialValues(manifest, req.credentials), signal);
      const res = await fetch(req.url, {
        method: req.method,
        headers: outgoingHeaders(req.headers, auth),
        body: req.body,
        redirect: 'manual',
        signal,
      });
      if (res.status === 401) {
        tokens.clear();
      }
      return await respond(res);
    } catch (e) {
      if (e instanceof DevGatewayError) {
        throw e;
      }
      if (signal.aborted) {
        throw new DevGatewayError(504, 'vendor-timeout', 'the vendor did not answer before the deadline');
      }
      throw new DevGatewayError(502, 'vendor-unreachable', 'the vendor could not be reached');
    }
  }

  return async function egress(envelope) {
    const start = Date.now();
    const req = parseEnvelope(envelope);
    const line = `egress ${req.connector.id}@${req.connector.version} ${req.method} ${req.url.host}`;
    try {
      const result = await run(req, getManifest());
      log(`${line} ${result.status} ${Date.now() - start}ms`);
      return result;
    } catch (e) {
      log(`${line} ${e.code} ${Date.now() - start}ms`);
      throw e;
    }
  };
}
