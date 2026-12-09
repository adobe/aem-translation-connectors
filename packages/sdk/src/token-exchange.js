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

const PLACEHOLDER = /\{\{([a-zA-Z][a-zA-Z0-9_-]*)\}\}/g;

/**
 * Lists the `{{name}}` placeholders used in the string values of a template.
 * @param {unknown} template
 * @returns {string[]}
 */
export function templatePlaceholders(template) {
  if (typeof template === 'string') {
    return [...template.matchAll(PLACEHOLDER)].map(([, name]) => name);
  }
  if (template && typeof template === 'object') {
    return Object.values(template).flatMap(templatePlaceholders);
  }
  return [];
}

function fill(template, values) {
  if (typeof template === 'string') {
    return template.replace(PLACEHOLDER, (match, name) => {
      if (!(name in values)) {
        throw new TypeError(`no value for {{${name}}}`);
      }
      return values[name];
    });
  }
  if (Array.isArray(template)) {
    return template.map((value) => fill(value, values));
  }
  if (template && typeof template === 'object') {
    return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, fill(v, values)]));
  }
  return template;
}

/**
 * Reads a value at a JSON Pointer (RFC 6901).
 * @param {unknown} doc
 * @param {string} pointer
 * @returns {unknown}
 */
export function readPointer(doc, pointer) {
  if (pointer === '') {
    return doc;
  }
  return pointer.slice(1).split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), doc);
}

function request(url, template, values) {
  return {
    url,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(fill(template, values)),
  };
}

/**
 * Builds the sign-in request for a `token-exchange` manifest that sets `tokenRequest`.
 * The gateway uses this. Connectors never see credentials.
 * @param {object} auth The manifest `auth` object.
 * @param {Record<string, string>} credentials Values by credential name.
 * @returns {{ url: string, method: 'POST', headers: Record<string, string>, body: string }}
 */
export function buildTokenRequest(auth, credentials) {
  if (!auth.tokenRequest) {
    throw new TypeError('auth.tokenRequest is not set');
  }
  return request(auth.tokenUrl, auth.tokenRequest.body, credentials);
}

/**
 * Builds the refresh request for a `token-exchange` manifest that sets `refresh`.
 * @param {object} auth The manifest `auth` object.
 * @param {string} refreshToken
 * @returns {{ url: string, method: 'POST', headers: Record<string, string>, body: string }}
 */
export function buildRefreshRequest(auth, refreshToken) {
  if (!auth.refresh) {
    throw new TypeError('auth.refresh is not set');
  }
  return request(auth.refresh.url, auth.refresh.body, { refreshToken });
}

/**
 * Reads the token from a parsed sign-in or refresh response, using the manifest's
 * `tokenResponse` pointers.
 * @param {object} auth The manifest `auth` object.
 * @param {unknown} json The parsed response body.
 * @returns {{ accessToken: string, expiresIn?: number, refreshToken?: string }}
 */
export function readTokenResponse(auth, json) {
  const { tokenResponse } = auth;
  if (!tokenResponse) {
    throw new TypeError('auth.tokenResponse is not set');
  }
  const accessToken = readPointer(json, tokenResponse.accessToken);
  if (typeof accessToken !== 'string' || accessToken === '') {
    throw new TypeError(`no access token at ${tokenResponse.accessToken}`);
  }
  const result = { accessToken };
  if (tokenResponse.expiresIn) {
    const expiresIn = readPointer(json, tokenResponse.expiresIn);
    if (typeof expiresIn === 'number' && expiresIn > 0) {
      result.expiresIn = expiresIn;
    }
  }
  if (tokenResponse.refreshToken) {
    const refreshToken = readPointer(json, tokenResponse.refreshToken);
    if (typeof refreshToken === 'string' && refreshToken !== '') {
      result.refreshToken = refreshToken;
    }
  }
  return result;
}
