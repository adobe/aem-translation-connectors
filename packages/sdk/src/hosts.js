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

/**
 * Checks a hostname against manifest host patterns. `*.example.com` matches any subdomain
 * of example.com, but not example.com itself.
 * @param {string} hostname
 * @param {string[]} patterns
 * @returns {boolean}
 */
export function hostMatches(hostname, patterns = []) {
  return patterns.some((pattern) => (pattern.startsWith('*.')
    ? hostname.endsWith(pattern.slice(1))
    : hostname === pattern));
}
