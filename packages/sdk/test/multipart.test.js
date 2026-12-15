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
import { multipart } from '../src/index.js';
import { scanFile } from '../src/testing/static-scan.js';

const decode = (body) => Buffer.from(body, 'base64').toString('utf-8');

describe('multipart', () => {
  it('builds a form body with fields and a file', () => {
    const { body, bodyEncoding, contentType } = multipart([
      {
        name: 'file', filename: 'a.html', contentType: 'text/html', value: '<p>Grüße</p>',
      },
      { name: 'fileType', value: 'html' },
      { name: 'locales[]', value: 'de-DE' },
      { name: 'locales[]', value: 'fr-FR' },
    ]);
    const b = 'aem-translation-connector-boundary';
    assert.strictEqual(contentType, `multipart/form-data; boundary=${b}`);
    assert.strictEqual(bodyEncoding, 'base64');
    assert.strictEqual(decode(body), [
      `--${b}`,
      'Content-Disposition: form-data; name="file"; filename="a.html"',
      'Content-Type: text/html',
      '',
      '<p>Grüße</p>',
      `--${b}`,
      'Content-Disposition: form-data; name="fileType"',
      '',
      'html',
      `--${b}`,
      'Content-Disposition: form-data; name="locales[]"',
      '',
      'de-DE',
      `--${b}`,
      'Content-Disposition: form-data; name="locales[]"',
      '',
      'fr-FR',
      `--${b}--`,
      '',
    ].join('\r\n'));
  });

  it('parses with the platform FormData parser', async () => {
    const { body, contentType } = multipart([
      {
        name: 'file', filename: 'x "y".html', contentType: 'text/html', value: '<p>é</p>',
      },
      { name: 'uri', value: '/a/b.html' },
    ]);
    const form = await new Response(Buffer.from(body, 'base64'), { headers: { 'content-type': contentType } }).formData();
    assert.strictEqual(form.get('uri'), '/a/b.html');
    const file = form.get('file');
    assert.strictEqual(file.type, 'text/html');
    assert.strictEqual(await file.text(), '<p>é</p>');
  });

  it('defaults file parts to text/plain', () => {
    const { body } = multipart([{ name: 'f', filename: 'f.txt', value: 'x' }]);
    assert.match(decode(body), /Content-Type: text\/plain\r\n/);
  });

  it('encodes every body length as standard base64', () => {
    ['', 'a', 'ab', 'abc', 'Grüße 🌍'].forEach((value) => {
      const { body } = multipart([{ name: 'a', value }]);
      assert.strictEqual(body, Buffer.from(decode(body), 'utf-8').toString('base64'));
      assert.ok(decode(body).includes(`\r\n\r\n${value}\r\n`));
    });
  });

  it('picks another boundary when a value contains the default', () => {
    const { contentType } = multipart([{ name: 'a', value: 'aem-translation-connector-boundary' }]);
    assert.strictEqual(contentType, 'multipart/form-data; boundary=aem-translation-connector-boundary-1');
  });

  it('checks a requested boundary', () => {
    assert.strictEqual(multipart([{ name: 'a', value: 'x' }], { boundary: 'b1' }).contentType, 'multipart/form-data; boundary=b1');
    assert.throws(() => multipart([{ name: 'a', value: 'x' }], { boundary: 'bad boundary' }), /invalid multipart boundary/);
    assert.throws(() => multipart([{ name: 'a', value: 'xb1' }], { boundary: 'b1' }), /appears in a part value/);
  });

  it('quotes a requested boundary that has tspecials', async () => {
    const boundary = "b'(x),y/z:1=2?";
    const { body, contentType } = multipart([{ name: 'uri', value: '/a' }], { boundary });
    assert.strictEqual(contentType, `multipart/form-data; boundary="${boundary}"`);
    assert.ok(decode(body).startsWith(`--${boundary}\r\n`));
    const form = await new Response(Buffer.from(body, 'base64'), { headers: { 'content-type': contentType } }).formData();
    assert.strictEqual(form.get('uri'), '/a');
  });

  it('rejects bad parts', () => {
    assert.throws(() => multipart([]), /at least one part/);
    assert.throws(() => multipart([{ value: 'x' }]), /needs a name/);
    assert.throws(() => multipart([{ name: 'a', value: 1 }]), /must be a string/);
    assert.throws(() => multipart([{ name: 'a\r\nb', value: 'x' }]), /line breaks/);
    assert.throws(() => multipart([{
      name: 'a', filename: 'f', contentType: 'text/html\r\nX: y', value: 'x',
    }]), /line breaks/);
  });

  it('uses no banned globals, so connectors can bundle the helpers', async () => {
    assert.deepStrictEqual(await scanFile(new URL('../src/multipart.js', import.meta.url)), []);
    const tokenExchange = new URL('../src/token-exchange.js', import.meta.url);
    assert.deepStrictEqual(await scanFile(tokenExchange), []);
  });
});
