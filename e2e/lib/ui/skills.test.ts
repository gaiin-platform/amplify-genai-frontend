import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { decodeProxyBody, unwrapSkillsResponse } from './skills.ts';

const body = { endpoint: 'https://chat.example.invalid/x', body: { skillsRequest: { action: 'create', data: { name: 'e2e-20260101-abcd-skill' } } } };

test('decodeProxyBody reads both envelope forms the app can send', () => {
  const json = JSON.stringify(body);
  const b64 = JSON.stringify({ enc: 'b64', data: Buffer.from(json).toString('base64') });
  const gz = JSON.stringify({ enc: 'gzip-b64', data: gzipSync(Buffer.from(json)).toString('base64') });
  assert.deepEqual(decodeProxyBody(b64), body);
  assert.deepEqual(decodeProxyBody(gz), body);
});

test('decodeProxyBody returns undefined for anything else instead of throwing', () => {
  for (const bad of [null, '', 'not json', JSON.stringify({ enc: 'b64', data: '!!!' }), JSON.stringify({})]) assert.equal(decodeProxyBody(bad), undefined, String(bad));
});

test('unwrapSkillsResponse handles the nested { body: "<json>" } form and plain objects', () => {
  assert.deepEqual(unwrapSkillsResponse({ body: JSON.stringify({ success: true, data: { id: 'x' } }) }), { success: true, data: { id: 'x' } });
  assert.deepEqual(unwrapSkillsResponse({ success: false, message: 'Skill not found or access denied' }), { success: false, message: 'Skill not found or access denied' });
});
