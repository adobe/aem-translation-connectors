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
import { allowedEgressHeaders, choiceFields, validateManifest } from '../src/index.js';

function baseManifest(overrides = {}) {
  return {
    id: 'sample',
    name: 'Sample',
    sdkContractVersion: 1,
    egressHosts: ['api.example.com'],
    auth: {
      profile: 'api-key-header',
      header: 'X-Api-Key',
      credentials: [{ name: 'apiKey', required: true }],
    },
    options: { type: 'object', properties: { project: { type: 'string' } } },
    capabilities: {
      cancel: false, maxBatchItems: 50, maxBatchBytes: 1_000_000, formats: ['html'],
    },
    ...overrides,
  };
}

const manifest = baseManifest;

const INTEGRITY = `sha384-${'A'.repeat(64)}`;

describe('validateManifest', () => {
  it('accepts a source manifest', () => {
    assert.deepStrictEqual(validateManifest(manifest()), { valid: true, errors: [] });
  });

  it('defaults capabilities.kinds to html', () => {
    const m = manifest();
    validateManifest(m);
    assert.deepStrictEqual(m.capabilities.kinds, ['html']);
  });

  it('requires version and integrity in a built manifest', () => {
    assert.deepStrictEqual(validateManifest(manifest(), { built: true }).errors, [
      '/version is required in a built manifest',
      '/integrity is required in a built manifest',
    ]);
    const built = manifest({ version: '1.2.3', integrity: INTEGRITY });
    assert.strictEqual(validateManifest(built, { built: true }).valid, true);
  });

  it('rejects unknown top-level fields', () => {
    const { valid, errors } = validateManifest(manifest({ hosting: 'x' }));
    assert.strictEqual(valid, false);
    assert.deepStrictEqual(errors, ['/ must NOT have additional properties']);
  });

  it('accepts egressHeaders', () => {
    const m = manifest({ egressHeaders: ['X-Vendor-Project', 'idempotency-key'] });
    assert.deepStrictEqual(validateManifest(m), { valid: true, errors: [] });
  });

  it('rejects egressHeaders that are empty or not header names', () => {
    assert.deepStrictEqual(validateManifest(manifest({ egressHeaders: [] })).errors, [
      '/egressHeaders must NOT have fewer than 1 items',
    ]);
    assert.deepStrictEqual(validateManifest(manifest({ egressHeaders: ['x trace'] })).errors, [
      '/egressHeaders/0 must match pattern "^[!#$%&\'*+.^_`|~0-9A-Za-z-]+$"',
    ]);
  });

  it('rejects forbidden, default, auth, and repeated egressHeaders', () => {
    const egressHeaders = ['Authorization', 'X-Forwarded-For', 'cf-ray', 'x-api-key', 'X-Trace', 'x-trace', 'Accept'];
    assert.deepStrictEqual(validateManifest(manifest({ egressHeaders })).errors, [
      '/egressHeaders/0 Authorization is never allowed',
      '/egressHeaders/1 X-Forwarded-For is never allowed',
      '/egressHeaders/2 cf-ray is never allowed',
      '/egressHeaders/3 x-api-key is the auth header, which the gateway sets',
      '/egressHeaders/5 x-trace is listed twice',
      '/egressHeaders/6 Accept is a default header, so it needs no entry',
    ]);
  });

  it('lists the allowed egress headers', () => {
    const defaults = ['accept', 'accept-language', 'content-type', 'if-match', 'if-none-match', 'if-modified-since'];
    assert.deepStrictEqual(allowedEgressHeaders({}), defaults);
    assert.deepStrictEqual(
      allowedEgressHeaders({ egressHeaders: ['X-Trace', 'Accept', 'cookie', 'x-forwarded-for', 7] }),
      [...defaults, 'x-trace'],
    );
    assert.deepStrictEqual(allowedEgressHeaders({ egressHeaders: 'x-trace' }), defaults);
  });

  it('rejects another SDK version', () => {
    assert.strictEqual(validateManifest(manifest({ sdkContractVersion: 2 })).valid, false);
  });

  it('rejects an unknown auth profile', () => {
    assert.strictEqual(validateManifest(manifest({ auth: { profile: 'magic' } })).valid, false);
  });

  it('rejects unknown auth fields', () => {
    const auth = { ...manifest().auth, credential: 'apiKey' };
    assert.deepStrictEqual(validateManifest(manifest({ auth })).errors, [
      '/auth must NOT have additional properties',
    ]);
  });

  it('accepts HTTP token header names and rejects others', () => {
    ['X_API_KEY', 'x-api-key', "x.key!#$%&'*+^`|~"].forEach((header) => {
      const auth = { ...manifest().auth, header };
      assert.strictEqual(validateManifest(manifest({ auth })).valid, true, header);
    });
    ['x api key', 'x:key', 'x/key', 'x(key)', ''].forEach((header) => {
      const auth = { ...manifest().auth, header };
      assert.strictEqual(validateManifest(manifest({ auth })).valid, false, header);
    });
  });

  it('requires a header and one credential for api-key-header', () => {
    assert.deepStrictEqual(validateManifest(manifest({ auth: { profile: 'api-key-header' } })).errors, [
      "/auth must have required property 'credentials'",
      "/auth must have required property 'header'",
    ]);
    const credentials = [{ name: 'a' }, { name: 'b' }];
    const auth = { ...manifest().auth, credentials };
    assert.deepStrictEqual(validateManifest(manifest({ auth })).errors, [
      '/auth/credentials must NOT have more than 1 items',
    ]);
  });

  it('requires two credentials for basic', () => {
    const auth = { profile: 'basic', credentials: [{ name: 'user' }] };
    assert.deepStrictEqual(validateManifest(manifest({ auth })).errors, [
      '/auth/credentials must NOT have fewer than 2 items',
    ]);
    auth.credentials.push({ name: 'password' });
    assert.strictEqual(validateManifest(manifest({ auth })).valid, true);
  });

  it('requires an https tokenUrl for token profiles', () => {
    const egressHosts = ['api.example.com', 'auth.example.com'];
    const names = {
      'oauth-client-credentials': ['clientId', 'clientSecret'],
      'oauth-password': ['clientId', 'clientSecret', 'username', 'password'],
    };
    Object.entries(names).forEach(([profile, list]) => {
      const credentials = list.map((name) => ({ name, required: true }));
      const missing = validateManifest(manifest({ auth: { profile, credentials } })).errors;
      assert.deepStrictEqual(missing, ["/auth must have required property 'tokenUrl'"], profile);
      const http = { profile, credentials, tokenUrl: 'http://auth.example.com/token' };
      const result = validateManifest(manifest({ egressHosts, auth: http }));
      assert.strictEqual(result.valid, false, profile);
      const auth = { profile, credentials, tokenUrl: 'https://auth.example.com/token' };
      assert.strictEqual(validateManifest(manifest({ egressHosts, auth })).valid, true, profile);
    });
  });

  it('requires the tokenUrl host to be an egress host', () => {
    const auth = {
      profile: 'oauth-client-credentials',
      credentials: [{ name: 'clientId', required: true }, { name: 'clientSecret', required: true }],
      tokenUrl: 'https://auth.example.com/token',
    };
    assert.deepStrictEqual(validateManifest(manifest({ auth })).errors, [
      '/auth/tokenUrl host is not in egressHosts',
    ]);
    const wildcard = manifest({ auth, egressHosts: ['*.example.com'] });
    assert.strictEqual(validateManifest(wildcard).valid, true);
  });

  describe('oauth-client-credentials', () => {
    const egressHosts = ['api.example.com', 'auth.example.com'];
    const clientCredentials = (credentials) => baseManifest({
      egressHosts,
      auth: { profile: 'oauth-client-credentials', tokenUrl: 'https://auth.example.com/token', credentials },
    });

    it('accepts clientId and clientSecret in any order', () => {
      const credentials = [{ name: 'clientSecret', required: true }, { name: 'clientId', required: true }];
      assert.deepStrictEqual(validateManifest(clientCredentials(credentials)).errors, []);
    });

    it('requires both credentials', () => {
      assert.deepStrictEqual(validateManifest(clientCredentials([{ name: 'clientId', required: true }])).errors, [
        '/auth/credentials must NOT have fewer than 2 items',
      ]);
    });

    it('rejects other credential names', () => {
      const credentials = [{ name: 'clientId', required: true }, { name: 'secret', required: true }];
      assert.deepStrictEqual(validateManifest(clientCredentials(credentials)).errors, [
        '/auth/credentials/1/name must be equal to one of the allowed values',
      ]);
    });

    it('rejects a third credential', () => {
      const credentials = [
        { name: 'clientId', required: true },
        { name: 'clientSecret', required: true },
        { name: 'audience', required: true },
      ];
      assert.deepStrictEqual(validateManifest(clientCredentials(credentials)).errors, [
        '/auth/credentials must NOT have more than 2 items',
        '/auth/credentials/2/name must be equal to one of the allowed values',
      ]);
    });

    it('rejects a repeated name', () => {
      const credentials = [{ name: 'clientId', required: true }, { name: 'clientId', required: true }];
      assert.deepStrictEqual(validateManifest(clientCredentials(credentials)).errors, [
        '/auth/credentials must NOT have duplicate items (items ## 0 and 1 are identical)',
      ]);
    });

    it('requires both credentials to be required', () => {
      const credentials = [{ name: 'clientId' }, { name: 'clientSecret', required: false }];
      assert.deepStrictEqual(validateManifest(clientCredentials(credentials)).errors, [
        "/auth/credentials/0 must have required property 'required'",
        '/auth/credentials/1/required must be equal to constant',
      ]);
    });
  });

  describe('oauth-password', () => {
    const NAMES = ['clientId', 'clientSecret', 'username', 'password'];
    const required = (names) => names.map((name) => ({ name, required: true }));
    const password = (auth, egressHosts = ['api.example.com', 'auth.example.com']) => baseManifest({
      egressHosts,
      auth: {
        profile: 'oauth-password',
        tokenUrl: 'https://auth.example.com/oauth/token',
        credentials: required(NAMES),
        ...auth,
      },
    });
    const perSite = (auth) => password({
      tokenUrl: 'https://{{host}}/oauth/token',
      credentials: required([...NAMES, 'host']),
      ...auth,
    }, ['*.transperfect.com']);

    it('accepts the four credentials in any order', () => {
      const credentials = required(['password', 'username', 'clientSecret', 'clientId']);
      assert.deepStrictEqual(validateManifest(password({ credentials })).errors, []);
    });

    it('requires all four credentials', () => {
      const credentials = required(['clientId', 'clientSecret', 'username']);
      assert.deepStrictEqual(validateManifest(password({ credentials })).errors, [
        '/auth/credentials must NOT have fewer than 4 items',
      ]);
    });

    it('rejects other credential names', () => {
      const credentials = required(['clientId', 'clientSecret', 'user', 'password']);
      assert.deepStrictEqual(validateManifest(password({ credentials })).errors, [
        '/auth/credentials/2/name must be equal to one of the allowed values',
      ]);
    });

    it('requires every credential to be required', () => {
      const credentials = [...required(NAMES.slice(0, 3)), { name: 'password', required: false }];
      assert.deepStrictEqual(validateManifest(password({ credentials })).errors, [
        '/auth/credentials/3/required must be equal to constant',
      ]);
    });

    it('rejects a host credential without {{host}} in tokenUrl', () => {
      const credentials = required([...NAMES, 'host']);
      assert.deepStrictEqual(validateManifest(password({ credentials })).errors, [
        '/auth/credentials must NOT have more than 4 items',
        '/auth/credentials/4/name must be equal to one of the allowed values',
      ]);
    });

    it('accepts {{host}} as the whole tokenUrl host with a host credential', () => {
      assert.deepStrictEqual(validateManifest(perSite()).errors, []);
      const m = perSite();
      m.egressHosts = ['gl2.transperfect.com'];
      assert.deepStrictEqual(validateManifest(m).errors, []);
    });

    it('requires a required host credential with {{host}}', () => {
      assert.deepStrictEqual(validateManifest(perSite({ credentials: required(NAMES) })).errors, [
        '/auth/credentials must NOT have fewer than 5 items',
      ]);
      const credentials = [...required(NAMES), { name: 'host' }];
      assert.deepStrictEqual(validateManifest(perSite({ credentials })).errors, [
        "/auth/credentials/4 must have required property 'required'",
      ]);
    });

    it('rejects {{host}} that is not the whole host', () => {
      [
        'https://auth.{{host}}/oauth/token',
        'https://{{host}}.example.com/oauth/token',
        'https://{{host}}:8443/oauth/token',
        'https://auth.example.com/{{host}}/token',
        'https://{{host}}',
        'https://{{host}}?x=1',
        'https://{{host}}/oauth/{{host}}',
      ].forEach((tokenUrl) => {
        assert.deepStrictEqual(validateManifest(perSite({ tokenUrl })).errors, [
          '/auth/tokenUrl may use {{host}} only once, as the whole host',
        ], tokenUrl);
      });
    });

    it('rejects other placeholders in tokenUrl', () => {
      assert.deepStrictEqual(validateManifest(perSite({ tokenUrl: 'https://{{host}}/{{tenant}}/token' })).errors, [
        '/auth/tokenUrl uses {{tenant}}; only {{host}} is allowed',
      ]);
      const tenant = password({ tokenUrl: 'https://auth.example.com/{{tenant}}/token' });
      assert.deepStrictEqual(validateManifest(tenant).errors, [
        '/auth/tokenUrl uses {{tenant}}; only {{host}} is allowed',
      ]);
    });

    it('rejects {{host}} with other profiles', () => {
      const auth = {
        profile: 'oauth-client-credentials',
        tokenUrl: 'https://{{host}}/oauth/token',
        credentials: required(['clientId', 'clientSecret']),
      };
      const m = baseManifest({ egressHosts: ['*.example.com'], auth });
      assert.deepStrictEqual(validateManifest(m).errors, [
        '/auth/tokenUrl uses {{host}}, which only the oauth-password profile allows',
      ]);
    });
  });

  describe('choice fields', () => {
    it('accepts x- keywords and the deprecated keyword in option schemas', () => {
      const field = {
        type: 'string', deprecated: true, 'x-choices': true, 'x-depends-on': ['accountUid'],
      };
      const m = manifest({
        options: { type: 'object', properties: { accountUid: { type: 'string' }, projectId: field } },
      });
      assert.deepStrictEqual(validateManifest(m).errors, []);
    });

    it('lists site and submit fields marked x-choices', () => {
      const m = manifest({
        options: { type: 'object', properties: { a: { type: 'string', 'x-choices': true }, b: {} } },
        submitOptions: {
          type: 'object',
          properties: { c: { type: 'string', 'x-choices': true, 'x-depends-on': ['a'] } },
        },
      });
      assert.deepStrictEqual(validateManifest(m).errors, []);
      assert.deepStrictEqual(choiceFields(m), [
        { scope: 'site', field: 'a' },
        { scope: 'submit', field: 'c' },
      ]);
    });

    it('does not let site options depend on submit options', () => {
      const m = manifest({
        options: { type: 'object', properties: { a: { type: 'string', 'x-depends-on': ['c'] } } },
        submitOptions: { type: 'object', properties: { c: { type: 'string' } } },
      });
      assert.deepStrictEqual(validateManifest(m).errors, [
        '/options/properties/a/x-depends-on names "c", which is not another option',
      ]);
    });
  });

  describe('x-depends-on', () => {
    const options = (field) => ({
      type: 'object',
      properties: { projectId: { type: 'string' }, workflow: { type: 'string', ...field } },
    });

    it('accepts names of other options', () => {
      const m = manifest({ options: options({ 'x-choices': true, 'x-depends-on': ['projectId'] }) });
      assert.deepStrictEqual(validateManifest(m).errors, []);
    });

    it('rejects unknown names, self references, and non-arrays', () => {
      const bad = manifest({ options: options({ 'x-depends-on': ['nope', 'workflow'] }) });
      assert.deepStrictEqual(validateManifest(bad).errors, [
        '/options/properties/workflow/x-depends-on names "nope", which is not another option',
        '/options/properties/workflow/x-depends-on names "workflow", which is not another option',
      ]);
      const str = manifest({ options: options({ 'x-depends-on': 'projectId' }) });
      assert.deepStrictEqual(validateManifest(str).errors, [
        '/options/properties/workflow/x-depends-on must be an array of option names',
      ]);
    });
  });

  it('rejects credentials for profiles that take none', () => {
    ['platform-credential', 'user-session'].forEach((profile) => {
      assert.strictEqual(validateManifest(manifest({ auth: { profile } })).valid, true, profile);
      const auth = { profile, credentials: [{ name: 'key' }] };
      assert.deepStrictEqual(validateManifest(manifest({ auth })).errors, [
        '/auth/credentials must NOT have more than 0 items',
      ], profile);
    });
  });

  it('accepts wildcard hosts and rejects URLs, ports, and bare wildcards', () => {
    assert.strictEqual(validateManifest(manifest({ egressHosts: ['*.example.com'] })).valid, true);
    ['https://api.example.com', 'api.example.com:443', '*', '*.com', 'API.example.com']
      .forEach((host) => {
        assert.strictEqual(validateManifest(manifest({ egressHosts: [host] })).valid, false, host);
      });
  });

  it('caps maxBatchBytes at 7 MB', () => {
    const capabilities = { ...manifest().capabilities, maxBatchBytes: 7 * 1024 * 1024 + 1 };
    assert.strictEqual(validateManifest(manifest({ capabilities })).valid, false);
  });

  it('rejects a bad integrity value', () => {
    assert.strictEqual(validateManifest(manifest({ integrity: 'sha256-abc' })).valid, false);
  });

  it('rejects options that are not a valid JSON Schema', () => {
    const { errors } = validateManifest(manifest({ options: { type: 'nope' } }));
    assert.deepStrictEqual(errors, ['/options is not a valid JSON Schema']);
  });

  it('checks submitOptions as a JSON Schema too', () => {
    const { errors } = validateManifest(manifest({ submitOptions: { required: 'x' } }));
    assert.deepStrictEqual(errors, ['/submitOptions is not a valid JSON Schema']);
  });

  it('requires signedUrlHosts and maxAssetBytes for asset kinds', () => {
    const capabilities = { ...manifest().capabilities, kinds: ['html', 'asset'] };
    assert.deepStrictEqual(validateManifest(manifest({ capabilities })).errors, [
      '/signedUrlHosts is required when capabilities.kinds includes "asset"',
      '/capabilities/maxAssetBytes is required when capabilities.kinds includes "asset"',
    ]);
    const ok = manifest({
      signedUrlHosts: ['uploads.example.com'],
      capabilities: { ...capabilities, maxAssetBytes: 5_000_000 },
    });
    assert.strictEqual(validateManifest(ok).valid, true);
  });

  it('accepts context entries', () => {
    const context = [{ name: 'glossary', required: false }, { name: 'brief' }];
    assert.strictEqual(validateManifest(manifest({ context })).valid, true);
  });

  describe('token-exchange request and response mapping', () => {
    const egressHosts = ['api.example.com', 'auth.example.com'];
    const withAuth = (overrides) => baseManifest({ egressHosts, ...overrides });
    const exchange = (extra = {}) => ({
      profile: 'token-exchange',
      tokenUrl: 'https://auth.example.com/authenticate',
      credentials: [{ name: 'user', required: true }, { name: 'secret', required: true }],
      tokenRequest: { body: { userIdentifier: '{{user}}', userSecret: '{{secret}}' } },
      tokenResponse: {
        accessToken: '/response/data/accessToken',
        expiresIn: '/response/data/expiresIn',
        refreshToken: '/response/data/refreshToken',
      },
      refresh: {
        url: 'https://auth.example.com/authenticate/refresh',
        body: { refreshToken: '{{refreshToken}}' },
      },
      ...extra,
    });

    it('accepts a full mapping', () => {
      assert.deepStrictEqual(validateManifest(withAuth({ auth: exchange() })).errors, []);
    });

    it('rejects the mapping on other profiles', () => {
      const auth = {
        ...manifest().auth,
        tokenResponse: { accessToken: '/access_token' },
      };
      assert.strictEqual(validateManifest(withAuth({ auth })).valid, false);
    });

    it('requires tokenResponse with tokenRequest', () => {
      const auth = exchange();
      delete auth.tokenResponse;
      delete auth.refresh;
      assert.deepStrictEqual(validateManifest(withAuth({ auth })).errors, [
        "/auth must have required property 'tokenResponse'",
      ]);
    });

    it('requires tokenRequest and a refreshToken pointer with refresh', () => {
      const noRequest = exchange();
      delete noRequest.tokenRequest;
      assert.deepStrictEqual(validateManifest(withAuth({ auth: noRequest })).errors, [
        "/auth must have required property 'tokenRequest'",
      ]);
      const noPointer = exchange({ tokenResponse: { accessToken: '/a' } });
      assert.deepStrictEqual(validateManifest(withAuth({ auth: noPointer })).errors, [
        "/auth/tokenResponse must have required property 'refreshToken'",
      ]);
    });

    it('rejects pointers that are not JSON Pointers', () => {
      const auth = exchange({ tokenResponse: { accessToken: 'response.data.accessToken' } });
      assert.strictEqual(validateManifest(withAuth({ auth })).valid, false);
    });

    it('rejects placeholders that are not credentials', () => {
      const auth = exchange({
        tokenRequest: { body: { user: '{{user}}', key: '{{apiKey}}' } },
        refresh: { url: 'https://auth.example.com/r', body: { token: '{{user}}' } },
      });
      assert.deepStrictEqual(validateManifest(withAuth({ auth })).errors, [
        '/auth/tokenRequest/body uses {{apiKey}}, which is not a credential',
        '/auth/refresh/body uses {{user}}; only {{refreshToken}} is allowed',
      ]);
    });

    it('requires a tokenRequest for token-exchange', () => {
      const auth = exchange();
      delete auth.tokenRequest;
      delete auth.tokenResponse;
      delete auth.refresh;
      assert.deepStrictEqual(validateManifest(withAuth({ auth })).errors, [
        "/auth must have required property 'tokenRequest'",
      ]);
    });

    it('requires credentials used in tokenRequest to be required', () => {
      const auth = exchange({
        credentials: [{ name: 'user', required: true }, { name: 'secret' }],
      });
      assert.deepStrictEqual(validateManifest(withAuth({ auth })).errors, [
        '/auth/tokenRequest/body uses {{secret}}, so credential "secret" must be required',
      ]);
    });

    it('requires the refresh url host to be an egress host', () => {
      const auth = exchange({
        refresh: { url: 'https://other.example.org/refresh', body: { t: '{{refreshToken}}' } },
      });
      assert.deepStrictEqual(validateManifest(withAuth({ auth })).errors, [
        '/auth/refresh/url host is not in egressHosts',
      ]);
    });
  });
});
