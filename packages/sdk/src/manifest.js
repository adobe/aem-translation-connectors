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

import Ajv from 'ajv';
import {
  AUTH_PROFILES, DEFAULT_EGRESS_HEADERS, DEFAULT_KINDS, FORBIDDEN_EGRESS_HEADER_PREFIXES,
  FORBIDDEN_EGRESS_HEADERS, ITEM_KINDS, LIMITS, SDK_CONTRACT_VERSION,
} from './contract.js';
import { hostMatches } from './hosts.js';
import { templatePlaceholders } from './token-exchange.js';

const HOST_PATTERN = '^(\\*\\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$';

const headerName = { type: 'string', pattern: "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$" };

const hostList = {
  type: 'array',
  minItems: 1,
  uniqueItems: true,
  items: { type: 'string', pattern: HOST_PATTERN },
};

const namedFields = {
  type: 'array',
  uniqueItems: true,
  items: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
      required: { type: 'boolean', default: false },
    },
  },
};

const jsonSchema = { type: 'object' };

const httpsUrl = { type: 'string', pattern: '^https://[^\\s]+$' };

const jsonPointer = { type: 'string', pattern: '^(/([^~/]|~[01])*)*$' };

const bodyTemplate = { type: 'object', minProperties: 1 };

function forProfiles(profiles, then) {
  return { if: { properties: { profile: { enum: profiles } } }, then };
}

function fixedCredentials(names) {
  return {
    properties: {
      credentials: {
        type: 'array',
        minItems: names.length,
        maxItems: names.length,
        items: {
          type: 'object',
          required: ['name', 'required'],
          properties: { name: { enum: names }, required: { const: true } },
        },
      },
    },
  };
}

const PASSWORD_CREDENTIALS = ['clientId', 'clientSecret', 'username', 'password'];

const HOST_PLACEHOLDER = '\\{\\{host\\}\\}';
const HOST_TEMPLATE = new RegExp(`^https://${HOST_PLACEHOLDER}/`, 'u');

const TOKEN_EXCHANGE_FIELDS = ['tokenRequest', 'tokenResponse', 'refresh'];

const auth = {
  type: 'object',
  required: ['profile'],
  additionalProperties: false,
  properties: {
    profile: { enum: [...AUTH_PROFILES] },
    credentials: { ...namedFields, minItems: 1 },
    header: headerName,
    tokenUrl: httpsUrl,
    authorizeUrl: { type: 'string', minLength: 1 },
    tokenRequest: {
      type: 'object',
      required: ['body'],
      additionalProperties: false,
      properties: { body: bodyTemplate },
    },
    tokenResponse: {
      type: 'object',
      required: ['accessToken'],
      additionalProperties: false,
      properties: {
        accessToken: jsonPointer,
        expiresIn: jsonPointer,
        refreshToken: jsonPointer,
      },
    },
    refresh: {
      type: 'object',
      required: ['url', 'body'],
      additionalProperties: false,
      properties: { url: httpsUrl, body: bodyTemplate },
    },
  },
  allOf: [
    {
      if: { not: { properties: { profile: { const: 'token-exchange' } } } },
      then: { not: { anyOf: TOKEN_EXCHANGE_FIELDS.map((key) => ({ required: [key] })) } },
    },
    {
      if: { required: ['tokenRequest'] },
      then: { required: ['tokenResponse'] },
    },
    {
      if: { required: ['refresh'] },
      then: {
        required: ['tokenRequest'],
        properties: { tokenResponse: { type: 'object', required: ['refreshToken'] } },
      },
    },
    forProfiles(['api-key-header'], {
      required: ['credentials', 'header'],
      properties: { credentials: { maxItems: 1 } },
    }),
    forProfiles(['bearer-static'], {
      required: ['credentials'],
      properties: { credentials: { maxItems: 1 } },
    }),
    forProfiles(['basic'], {
      required: ['credentials'],
      properties: { credentials: { minItems: 2, maxItems: 2 } },
    }),
    forProfiles(['token-exchange', 'oauth-client-credentials', 'oauth-password'], {
      required: ['credentials', 'tokenUrl'],
    }),
    forProfiles(['token-exchange'], { required: ['tokenRequest'] }),
    forProfiles(['oauth-client-credentials'], fixedCredentials(['clientId', 'clientSecret'])),
    forProfiles(['oauth-password'], {
      if: { required: ['tokenUrl'], properties: { tokenUrl: { type: 'string', pattern: HOST_PLACEHOLDER } } },
      then: fixedCredentials([...PASSWORD_CREDENTIALS, 'host']),
      else: fixedCredentials(PASSWORD_CREDENTIALS),
    }),
    forProfiles(['platform-credential', 'user-session'], {
      properties: { credentials: { maxItems: 0 } },
    }),
  ],
};

export const MANIFEST_SCHEMA = Object.freeze({
  $id: 'https://github.com/adobe/aem-translation-connectors/connector.schema.json',
  type: 'object',
  required: ['id', 'name', 'sdkContractVersion', 'egressHosts', 'auth', 'options', 'capabilities'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' },
    version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$' },
    name: { type: 'string', minLength: 1 },
    sdkContractVersion: { const: SDK_CONTRACT_VERSION },
    integrity: { type: 'string', pattern: '^sha384-[A-Za-z0-9+/]{64}$' },
    egressHosts: hostList,
    signedUrlHosts: hostList,
    egressHeaders: {
      type: 'array', minItems: 1, uniqueItems: true, items: headerName,
    },
    auth,
    options: jsonSchema,
    capabilities: {
      type: 'object',
      required: ['cancel', 'maxBatchItems', 'maxBatchBytes', 'formats'],
      additionalProperties: false,
      properties: {
        cancel: { type: 'boolean' },
        maxBatchItems: { type: 'integer', minimum: 1 },
        maxBatchBytes: { type: 'integer', minimum: 1, maximum: LIMITS.maxBatchBytes },
        formats: {
          type: 'array', minItems: 1, uniqueItems: true, items: { const: 'html' },
        },
        kinds: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: { enum: [...ITEM_KINDS] },
          default: [...DEFAULT_KINDS],
        },
        maxAssetBytes: { type: 'integer', minimum: 1 },
      },
    },
    context: namedFields,
    submitOptions: jsonSchema,
  },
});

const ajv = new Ajv({ allErrors: true, useDefaults: true });
const validateShape = ajv.compile(MANIFEST_SCHEMA);
const schemaChecker = new Ajv({ allErrors: true });

function hostnameOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

const ANY_PLACEHOLDER = /\{\{(.*?)\}\}/g;

function checkTokenUrl({ auth: { profile, tokenUrl } }, errors) {
  const names = [...(tokenUrl ?? '').matchAll(ANY_PLACEHOLDER)].map(([, name]) => name);
  if (names.length === 0) {
    return true;
  }
  names
    .filter((name) => name !== 'host')
    .forEach((name) => errors.push(`/auth/tokenUrl uses {{${name}}}; only {{host}} is allowed`));
  const hosts = names.filter((name) => name === 'host').length;
  if (hosts === 0) {
    return false;
  }
  if (profile !== 'oauth-password') {
    errors.push('/auth/tokenUrl uses {{host}}, which only the oauth-password profile allows');
  } else if (hosts > 1 || !HOST_TEMPLATE.test(tokenUrl)) {
    errors.push('/auth/tokenUrl may use {{host}} only once, as the whole host');
  }
  return false;
}

function checkAuthHosts(manifest, errors) {
  const { auth: { tokenUrl, refresh }, egressHosts } = manifest;
  const fixedTokenUrl = checkTokenUrl(manifest, errors) ? tokenUrl : undefined;
  [['/auth/tokenUrl', fixedTokenUrl], ['/auth/refresh/url', refresh?.url]]
    .filter(([, url]) => url && !hostMatches(hostnameOf(url), egressHosts))
    .forEach(([path]) => errors.push(`${path} host is not in egressHosts`));
}

function isForbiddenHeader(name) {
  return FORBIDDEN_EGRESS_HEADERS.includes(name)
    || FORBIDDEN_EGRESS_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/**
 * Lists the request header names, in lowercase, that a connector may send in an egress
 * message: `DEFAULT_EGRESS_HEADERS` plus the manifest's `egressHeaders`. Forbidden names
 * are left out.
 * @param {object} manifest
 * @returns {string[]}
 */
export function allowedEgressHeaders(manifest) {
  const extra = Array.isArray(manifest?.egressHeaders) ? manifest.egressHeaders : [];
  const added = extra
    .filter((name) => typeof name === 'string')
    .map((name) => name.toLowerCase())
    .filter((name) => !isForbiddenHeader(name));
  return [...new Set([...DEFAULT_EGRESS_HEADERS, ...added])];
}

function checkEgressHeaders({ egressHeaders = [], auth: { header } }, errors) {
  egressHeaders.forEach((name, i) => {
    const lower = name.toLowerCase();
    if (isForbiddenHeader(lower)) {
      errors.push(`/egressHeaders/${i} ${name} is never allowed`);
    } else if (DEFAULT_EGRESS_HEADERS.includes(lower)) {
      errors.push(`/egressHeaders/${i} ${name} is a default header, so it needs no entry`);
    } else if (header && lower === header.toLowerCase()) {
      errors.push(`/egressHeaders/${i} ${name} is the auth header, which the gateway sets`);
    } else if (egressHeaders.findIndex((n) => n.toLowerCase() === lower) < i) {
      errors.push(`/egressHeaders/${i} ${name} is listed twice`);
    }
  });
}

const OPTION_SCOPES = Object.freeze({ site: 'options', submit: 'submitOptions' });

// Submit options may depend on site options as well as on each other.
function checkOptionFields(manifest, errors) {
  const site = manifest.options?.properties ?? {};
  Object.entries(OPTION_SCOPES).forEach(([scope, key]) => {
    const properties = manifest[key]?.properties ?? {};
    const known = scope === 'submit' ? { ...site, ...properties } : properties;
    Object.entries(properties).forEach(([name, field]) => {
      const dependsOn = field?.['x-depends-on'];
      if (dependsOn === undefined) {
        return;
      }
      const path = `/${key}/properties/${name}/x-depends-on`;
      if (!Array.isArray(dependsOn) || !dependsOn.every((dep) => typeof dep === 'string')) {
        errors.push(`${path} must be an array of option names`);
        return;
      }
      dependsOn
        .filter((dep) => dep === name || !known[dep])
        .forEach((dep) => errors.push(`${path} names "${dep}", which is not another option`));
    });
  });
}

/**
 * Lists the option fields marked `x-choices: true` in a manifest. `scope` is `site` for
 * `options` and `submit` for `submitOptions`.
 * @param {object} manifest
 * @returns {{ scope: 'site'|'submit', field: string }[]}
 */
export function choiceFields(manifest) {
  return Object.entries(OPTION_SCOPES).flatMap(([scope, key]) => Object
    .entries(manifest?.[key]?.properties ?? {})
    .filter(([, field]) => field?.['x-choices'] === true)
    .map(([field]) => ({ scope, field })));
}

function formatErrors(errors) {
  return errors
    .filter(({ keyword }) => keyword !== 'if')
    .map(({ instancePath, message }) => `${instancePath || '/'} ${message}`)
    .filter((error, i, all) => all.indexOf(error) === i);
}

/**
 * Validates a connector manifest. Applies schema defaults to `manifest` in place.
 * @param {object} manifest
 * @param {{ built?: boolean }} [opts] `built` also requires `version` and `integrity`,
 *   which the build adds.
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateManifest(manifest, { built = false } = {}) {
  if (!validateShape(manifest)) {
    return { valid: false, errors: formatErrors(validateShape.errors) };
  }
  const errors = [];
  if (built) {
    ['version', 'integrity']
      .filter((key) => !manifest[key])
      .forEach((key) => errors.push(`/${key} is required in a built manifest`));
  }
  ['options', 'submitOptions']
    .filter((key) => manifest[key] && !schemaChecker.validateSchema(manifest[key]))
    .forEach((key) => errors.push(`/${key} is not a valid JSON Schema`));
  checkOptionFields(manifest, errors);
  checkAuthHosts(manifest, errors);
  checkEgressHeaders(manifest, errors);
  const { credentials = [], tokenRequest, refresh } = manifest.auth;
  const credentialNames = credentials.map(({ name }) => name);
  templatePlaceholders(tokenRequest?.body).forEach((name) => {
    if (!credentialNames.includes(name)) {
      errors.push(`/auth/tokenRequest/body uses {{${name}}}, which is not a credential`);
    } else if (!credentials.find((c) => c.name === name).required) {
      errors.push(`/auth/tokenRequest/body uses {{${name}}}, so credential "${name}" must be required`);
    }
  });
  templatePlaceholders(refresh?.body)
    .filter((name) => name !== 'refreshToken')
    .forEach((name) => errors.push(`/auth/refresh/body uses {{${name}}}; only {{refreshToken}} is allowed`));
  const { kinds, maxAssetBytes } = manifest.capabilities;
  if (kinds.includes('asset')) {
    if (!manifest.signedUrlHosts) {
      errors.push('/signedUrlHosts is required when capabilities.kinds includes "asset"');
    }
    if (!maxAssetBytes) {
      errors.push('/capabilities/maxAssetBytes is required when capabilities.kinds includes "asset"');
    }
  }
  return { valid: errors.length === 0, errors };
}
