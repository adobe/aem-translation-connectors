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
import { defineConfig, globalIgnores } from '@eslint/config-helpers';
import { recommended, source, test } from '@adobe/eslint-config-helix';

export default defineConfig([
  globalIgnores([
    '.vscode/*',
    'coverage/*',
    '**/dist/*',
    '**/.releaserc.cjs',
  ]),
  {
    extends: [recommended],
  },
  {
    ignores: ['eslint.config.js'],
    rules: {
      'import/no-unresolved': ['error', { ignore: ['^@adobe/aem-translation-connector-sdk/', '/dist/'] }],
    },
  },
  source,
  {
    files: ['connectors/*/src/**/*.js'],
    rules: {
      'import/no-extraneous-dependencies': ['error', {
        ...recommended.rules['import/no-extraneous-dependencies'][1],
        devDependencies: true,
      }],
    },
  },
  {
    ...test,
    files: [...test.files, '**/test/**/*.js'],
    rules: {
      'import/no-extraneous-dependencies': ['error', {
        ...recommended.rules['import/no-extraneous-dependencies'][1],
        devDependencies: true,
      }],
    },
  },
]);
