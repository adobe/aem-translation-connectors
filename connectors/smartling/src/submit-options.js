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

export default {
  type: 'object',
  properties: {
    projectId: {
      type: 'string',
      minLength: 1,
      'x-choices': true,
      description: 'Smartling project for this job. Defaults to the site projectId.',
    },
    autoAuthorize: {
      type: 'boolean',
      default: false,
      description: 'Authorize the content for translation as soon as it is uploaded.',
    },
    workflowUid: {
      type: 'string',
      'x-choices': true,
      'x-depends-on': ['projectId'],
      description: 'Workflow for auto-authorized content. Leave empty for the project default.',
    },
  },
};
