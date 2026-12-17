import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeAssetFailures } from './settle.ts';

test('static-file failures are named, with their status and path, and nothing is said when there are none', () => {
  assert.equal(describeAssetFailures([]), null);
  const d = describeAssetFailures([{ status: 502, path: '/_next/static/chunks/2535-a.js' }, { status: 502, path: '/_next/static/chunks/7730-b.js' }]) as string;
  assert.match(d, /^2 of the app's static file\(s\) failed to load \(HTTP 502\)/);
  assert.match(d, /2535-a\.js/);
  assert.match(describeAssetFailures(Array.from({ length: 5 }, (_, i) => ({ status: i % 2 ? 404 : 502, path: `/_next/static/c${i}.js` }))) as string, /HTTP 502, 404.*, \.\.\./);
});
