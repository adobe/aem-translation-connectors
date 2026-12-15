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
import {
  buildRefreshRequest, buildTokenRequest, readPointer, readTokenResponse, templatePlaceholders,
} from '../src/index.js';

const auth = {
  profile: 'token-exchange',
  tokenUrl: 'https://auth.example.com/authenticate',
  credentials: [{ name: 'user' }, { name: 'secret' }],
  tokenRequest: { body: { userIdentifier: '{{user}}', nested: { secret: 'k:{{secret}}' } } },
  tokenResponse: {
    accessToken: '/response/data/accessToken',
    expiresIn: '/response/data/expiresIn',
    refreshToken: '/response/data/refreshToken',
  },
  refresh: { url: 'https://auth.example.com/refresh', body: { refreshToken: '{{refreshToken}}' } },
};

describe('token exchange', () => {
  it('lists placeholders', () => {
    assert.deepStrictEqual(templatePlaceholders(auth.tokenRequest.body), ['user', 'secret']);
    assert.deepStrictEqual(templatePlaceholders(undefined), []);
  });

  it('reads JSON Pointers with escapes', () => {
    const doc = { 'a/b': { 'c~d': [1, 2] } };
    assert.strictEqual(readPointer(doc, '/a~1b/c~0d/1'), 2);
    assert.strictEqual(readPointer(doc, ''), doc);
    assert.strictEqual(readPointer(doc, '/missing/x'), undefined);
  });

  it('builds the sign-in request and escapes values as JSON', () => {
    const req = buildTokenRequest(auth, { user: 'u"1', secret: 's' });
    assert.strictEqual(req.url, 'https://auth.example.com/authenticate');
    assert.strictEqual(req.method, 'POST');
    assert.deepStrictEqual(JSON.parse(req.body), { userIdentifier: 'u"1', nested: { secret: 'k:s' } });
  });

  it('fails when a credential is missing', () => {
    assert.throws(() => buildTokenRequest(auth, { user: 'u' }), /no value for \{\{secret\}\}/);
  });

  it('builds the refresh request', () => {
    const req = buildRefreshRequest(auth, 'r-1');
    assert.strictEqual(req.url, 'https://auth.example.com/refresh');
    assert.deepStrictEqual(JSON.parse(req.body), { refreshToken: 'r-1' });
  });

  it('reads the token response', () => {
    const json = { response: { data: { accessToken: 'a', expiresIn: 480, refreshToken: 'r' } } };
    assert.deepStrictEqual(readTokenResponse(auth, json), {
      accessToken: 'a', expiresIn: 480, refreshToken: 'r',
    });
    const bare = { response: { data: { accessToken: 'a', expiresIn: 'soon' } } };
    assert.deepStrictEqual(readTokenResponse(auth, bare), { accessToken: 'a' });
    assert.throws(() => readTokenResponse(auth, {}), /no access token/);
  });

  it('needs the mapping fields', () => {
    const plain = { profile: 'token-exchange', tokenUrl: 'https://x.example.com' };
    assert.throws(() => buildTokenRequest(plain, {}), /tokenRequest is not set/);
    assert.throws(() => buildRefreshRequest(plain, 'r'), /refresh is not set/);
    assert.throws(() => readTokenResponse(plain, {}), /tokenResponse is not set/);
  });
});
