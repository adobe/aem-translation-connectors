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
    projectId: { type: 'string', minLength: 1, description: 'Smartling project that receives the jobs.' },
    autoAuthorize: {
      type: 'boolean',
      default: false,
      description: 'Authorize new content for translation as soon as it is uploaded.',
    },
    workflowUid: {
      type: 'string',
      description: 'Workflow that auto-authorized content goes into. Leave empty for the project default.',
    },
  },
  required: ['projectId'],
};
