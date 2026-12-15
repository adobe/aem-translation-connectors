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

const DEFAULT_BOUNDARY = 'aem-translation-connector-boundary';
const BOUNDARY_PATTERN = /^[0-9A-Za-z'()+_,./:=?-]{1,70}$/;
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/* eslint-disable no-bitwise */
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64[n & 63] : '=';
  }
  return out;
}
/* eslint-enable no-bitwise */

/**
 * @typedef {object} MultipartPart
 * @property {string} name Field name.
 * @property {string} value Field text. Multipart bodies are text only; binary is not supported.
 * @property {string} [filename] Makes the part a file.
 * @property {string} [contentType] Content type of a file part. Defaults to `text/plain`.
 */

function oneLine(text, field) {
  if (/[\r\n]/.test(text)) {
    throw new TypeError(`multipart ${field} must not contain line breaks`);
  }
  return text;
}

function quote(text, field) {
  return `"${oneLine(text, field).replaceAll('"', '%22')}"`;
}

function pickBoundary(parts, requested) {
  if (requested !== undefined) {
    if (!BOUNDARY_PATTERN.test(requested)) {
      throw new TypeError(`invalid multipart boundary: ${requested}`);
    }
    if (parts.some(({ value }) => value.includes(requested))) {
      throw new TypeError('multipart boundary appears in a part value');
    }
    return requested;
  }
  const clashes = (boundary) => parts.some(({ value }) => value.includes(boundary));
  let n = 0;
  while (clashes(n ? `${DEFAULT_BOUNDARY}-${n}` : DEFAULT_BOUNDARY)) {
    n += 1;
  }
  return n ? `${DEFAULT_BOUNDARY}-${n}` : DEFAULT_BOUNDARY;
}

/**
 * Builds a `multipart/form-data` body for an egress request. The body is the UTF-8 form,
 * base64-encoded, as contract v1 requires for multipart. Pass `body` and `bodyEncoding`
 * through to egress unchanged. The default boundary is fixed so that the same parts always
 * give the same body, which keeps recorded fixtures stable. A longer boundary is picked if
 * a value contains it.
 * @param {MultipartPart[]} parts Sent in order. Repeat a name for array fields.
 * @param {{ boundary?: string }} [opts]
 * @returns {{ body: string, bodyEncoding: 'base64', contentType: string }}
 */
export function multipart(parts, { boundary: requested } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('multipart needs at least one part');
  }
  parts.forEach((part) => {
    if (typeof part?.name !== 'string' || part.name === '') {
      throw new TypeError('each multipart part needs a name');
    }
    if (typeof part.value !== 'string') {
      throw new TypeError(`multipart part "${part.name}" value must be a string`);
    }
  });
  const boundary = pickBoundary(parts, requested);
  const body = parts.map(({
    name, value, filename, contentType,
  }) => {
    let disposition = `Content-Disposition: form-data; name=${quote(name, 'name')}`;
    const headers = [];
    if (filename !== undefined) {
      disposition += `; filename=${quote(filename, 'filename')}`;
      headers.push(`Content-Type: ${oneLine(contentType ?? 'text/plain', 'contentType')}`);
    }
    return [`--${boundary}`, disposition, ...headers, '', value].join('\r\n');
  }).join('\r\n');
  return {
    body: toBase64(`${body}\r\n--${boundary}--\r\n`),
    bodyEncoding: 'base64',
    // RFC 2045: a parameter value with tspecials must be quoted.
    contentType: `multipart/form-data; boundary=${/[(),/:=?]/.test(boundary) ? `"${boundary}"` : boundary}`,
  };
}
