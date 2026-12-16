import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isShareSend, opOfRequest } from './backend.ts';

const body = (data: object) => JSON.stringify({ data, pollRequestId: 'x' });
const URL_OP = 'https://app.example.invalid/api/requestOp';

test('the share watcher recognises the real share request and nothing else', () => {
  // The shapes services/shareService.ts sends.
  const send = opOfRequest(URL_OP, 'POST', body({ method: 'POST', path: '/state', op: '/share', service: 'share', data: 'e30=' }));
  const list = opOfRequest(URL_OP, 'POST', body({ method: 'GET', path: '/state', op: '/share', service: 'share' }));
  const load = opOfRequest(URL_OP, 'POST', body({ method: 'POST', path: '/state', op: '/share/load', service: 'share', data: 'e30=' }));
  const other = opOfRequest(URL_OP, 'POST', body({ method: 'GET', path: '/state/settings', op: '/get' }));
  assert.ok(send && isShareSend(send), 'a share send must be detected');
  assert.ok(list && !isShareSend(list), 'listing sent shares is not a share');
  assert.ok(load && !isShareSend(load), 'opening a shared item is not a share');
  assert.ok(other && !isShareSend(other));
});

test('requests that are not backend operations are ignored, and bad bodies never throw', () => {
  assert.equal(opOfRequest('https://app.example.invalid/other', 'POST', body({ method: 'POST', path: '/state', op: '/share' })), null);
  assert.equal(opOfRequest(URL_OP, 'GET', null), null);
  assert.equal(opOfRequest(URL_OP, 'POST', 'not json'), null);
  assert.equal(opOfRequest(URL_OP, 'POST', null), null);
  assert.equal(opOfRequest(URL_OP, 'POST', JSON.stringify({ data: { method: 5 } })), null);
});
