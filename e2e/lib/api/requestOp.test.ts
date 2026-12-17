import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setPolicyEnvironment } from '../config.ts';
import { assertReadOnlyCall, callOp, decodePayload, describeCall, encodePayload, readOnlyEnvironment } from './requestOp.ts';

type Posted = { url: string; opts: any };
function fakeRequest(status: number, json: unknown | (() => never)) {
  const posted: Posted[] = [];
  return {
    posted,
    request: {
      post: async (url: string, opts: any) => {
        posted.push({ url, opts });
        return {
          status: () => status,
          json: async () => (typeof json === 'function' ? (json as () => never)() : json),
        } as any;
      },
    },
  };
}

test('encode/decode round-trips and matches the app (base64 of JSON)', () => {
  const v = { a: 1, b: ['x', { c: true }], u: 'ünïcode' };
  assert.deepEqual(decodePayload(encodePayload(v)), v);
  assert.equal(encodePayload({ k: 'v' }), Buffer.from('{"k":"v"}').toString('base64'));
});

test('builds the request the app server expects, encoding data and query params', async () => {
  const { request, posted } = fakeRequest(200, { data: encodePayload({ success: true }) });
  await callOp(request, { method: 'GET', path: '/state/settings', op: '/get', queryParams: { q: 'x' }, data: { d: 1 }, service: 'lambda' });
  const sent = posted[0];
  assert.equal(sent.url, '/api/requestOp');
  assert.deepEqual(sent.opts.data.data, {
    method: 'GET',
    path: '/state/settings',
    op: '/get',
    service: 'lambda',
    data: encodePayload({ d: 1 }),
    queryParams: { q: encodePayload('x') },
  });
});

test('omits data/queryParams when not given, and defaults op to empty string', async () => {
  const { request, posted } = fakeRequest(200, { data: encodePayload({ success: true }) });
  await callOp(request, { method: 'GET', path: '/available_models' });
  assert.deepEqual(Object.keys(posted[0].opts.data.data).sort(), ['method', 'op', 'path', 'service']);
  assert.equal(posted[0].opts.data.data.op, '');
});

test('decodes a successful response', async () => {
  const { request } = fakeRequest(200, { data: encodePayload({ success: true, data: { models: [1] } }) });
  const r = await callOp(request, { method: 'GET', path: '/x' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body, { success: true, data: { models: [1] } });
});

test('reports the backend status when the proxy says the backend failed', async () => {
  const { request } = fakeRequest(500, { error: 'Could not perform requestOp', backendStatus: 500 });
  const r = await callOp(request, { method: 'GET', path: '/x' });
  assert.deepEqual({ ok: r.ok, httpStatus: r.httpStatus, backendStatus: r.backendStatus }, { ok: false, httpStatus: 500, backendStatus: 500 });
  assert.equal(r.message, 'Could not perform requestOp');
});

test('an unauthenticated session is reported, not mistaken for success', async () => {
  const { request } = fakeRequest(401, { error: 'Unauthorized' });
  const r = await callOp(request, { method: 'GET', path: '/x' });
  assert.deepEqual({ ok: r.ok, httpStatus: r.httpStatus }, { ok: false, httpStatus: 401 });
});

test('non-JSON and undecodable bodies are failures with a reason', async () => {
  const bad = await callOp(fakeRequest(502, () => { throw new Error('not json'); }).request, { method: 'GET', path: '/x' });
  assert.equal(bad.ok, false);
  assert.match(bad.message ?? '', /non-JSON/);
  const undecodable = await callOp(fakeRequest(200, { data: '%%%not-base64-json%%%' }).request, { method: 'GET', path: '/x' });
  assert.equal(undecodable.ok, false);
  assert.match(undecodable.message ?? '', /decoded/);
});

test('describeCall is readable', () => {
  assert.equal(describeCall({ method: 'GET', path: '/state/settings', op: '/get' }), 'GET /state/settings/get');
  assert.equal(describeCall({ method: 'GET', path: '/available_models' }), 'GET /available_models');
});

test('read-only mode: only GET, or a POST that declares reads AND has a read-looking route, is sent; nothing else reaches the network', async () => {
  assertReadOnlyCall({ method: 'GET', path: '/state/settings', op: '/get' });
  assertReadOnlyCall({ method: 'GET', path: '/anything', op: '/save' }); // a GET is a GET
  assertReadOnlyCall({ method: 'POST', path: '/ops', op: '/get', data: {}, reads: true });
  assertReadOnlyCall({ method: 'POST', path: '/billing', op: '/mtd-cost', reads: true });
  assertReadOnlyCall({ method: 'POST', path: '/files/list_all', reads: true });
  assertReadOnlyCall({ method: 'POST', path: '/x', op: '/get-shared-with-me', reads: true }); // "shared" is a read; only "share" is a write
  assertReadOnlyCall({ method: 'POST', path: '/x', op: '/search_assistants', reads: true });
  for (const bad of [
    { method: 'POST', path: '/ops', op: '/get' }, // reads not declared
    { method: 'POST', path: '/state/settings', op: '/save', reads: true }, // declared, but the route is a write
    { method: 'POST', path: '/assistant', op: '/delete', reads: true },
    { method: 'POST', path: '/x', op: '/getaway', reads: true }, // starts with a verb's letters, not the verb
    { method: 'POST', path: '/x', op: '/set_get', reads: true },
    // starts with a read verb but is a write: a verb prefix alone is not enough
    ...['get_and_delete', 'list-and-remove', 'get_or_create', 'search_and_replace', 'usage-reset', 'count_delete', 'status_set', 'get.update', 'check-out-and-save', 'get-upload-url', 'list_Delete'].map((op) => ({ method: 'POST' as const, path: '/x', op: `/${op}`, reads: true })),
    { method: 'POST', path: '/', op: '', reads: true },
    { method: 'DELETE', path: '/artifacts', op: '/get', reads: true }, // only POST may be declared a read
    { method: 'PUT', path: '/x', op: '/list', reads: true },
  ] as const) {
    assert.throws(() => assertReadOnlyCall(bad), /Refusing .* on a read-only environment/, describeCall(bad));
    const { request, posted } = fakeRequest(200, {});
    await assert.rejects(callOp(request, bad, { readOnly: true }), /read-only environment/);
    assert.equal(posted.length, 0, 'a refused call must not be sent');
  }
  const { request, posted } = fakeRequest(200, { data: encodePayload({ ok: true }) });
  await callOp(request, { method: 'POST', path: '/ops', op: '/get', reads: true }, { readOnly: true });
  assert.equal(posted.length, 1);
  const writable = fakeRequest(200, { data: encodePayload({}) });
  await callOp(writable.request, { method: 'POST', path: '/state/settings', op: '/save' }, { readOnly: false });
  assert.equal(writable.posted.length, 1);
});

test('callOp with no option follows the environment the fixture guard judged for the running test', async () => {
  const write = { method: 'POST', path: '/state/settings', op: '/save' } as const;
  try {
    setPolicyEnvironment({ name: 'live', kind: 'prod' });
    assert.equal(readOnlyEnvironment(), true);
    const refused = fakeRequest(200, {});
    await assert.rejects(callOp(refused.request, write), /read-only environment/, 'the default lookup must refuse a write on a production environment');
    assert.equal(refused.posted.length, 0);
    await callOp(fakeRequest(200, { data: encodePayload({}) }).request, { method: 'GET', path: '/state/settings', op: '/get' }); // a read still goes through

    setPolicyEnvironment({ name: 'dev', kind: 'dev' });
    assert.equal(readOnlyEnvironment(), false);
    const allowed = fakeRequest(200, { data: encodePayload({}) });
    await callOp(allowed.request, write);
    assert.equal(allowed.posted.length, 1);
  } finally {
    setPolicyEnvironment(undefined);
  }
});

test('callOp with no policy set and no resolvable environment fails closed', () => {
  const saved = { ...process.env };
  try {
    process.env.E2E_ENV = 'no-such-environment';
    assert.equal(readOnlyEnvironment(), true);
  } finally {
    process.env = saved;
  }
});
