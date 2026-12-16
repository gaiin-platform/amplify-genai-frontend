import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PRIVATE_UMASK, hardenTree } from './fsModes.ts';

const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);

test('hardenTree: folders become 0700 and files 0600, at every depth, and the count says what changed', () => {
  const root = mkdtempSync(join(tmpdir(), 'modes-'));
  mkdirSync(join(root, 'a/b/c'), { recursive: true });
  writeFileSync(join(root, 'ui.json'), '{}');
  writeFileSync(join(root, 'a/b/c/shot.png'), 'x');
  writeFileSync(join(root, 'a/private.txt'), 'x', { mode: 0o600 });
  chmodSync(join(root, 'a'), 0o755);
  chmodSync(join(root, 'a/b'), 0o755);
  chmodSync(join(root, 'a/b/c'), 0o777);
  chmodSync(join(root, 'ui.json'), 0o644);
  chmodSync(join(root, 'a/b/c/shot.png'), 0o666);
  const r = hardenTree(root);
  assert.deepEqual(r, { dirs: 3, files: 2 }); // the root made by mkdtemp is already 0700
  for (const d of ['', 'a', 'a/b', 'a/b/c']) assert.equal(mode(join(root, d)), '700', d || 'root');
  for (const f of ['ui.json', 'a/private.txt', 'a/b/c/shot.png']) assert.equal(mode(join(root, f)), '600', f);
  assert.deepEqual(hardenTree(root), { dirs: 0, files: 0 }, 'a second pass changes nothing');
});

test('hardenTree: a missing folder is fine, and a symbolic link is not followed out of the tree', () => {
  assert.deepEqual(hardenTree(join(tmpdir(), 'does-not-exist-' + Date.now())), { dirs: 0, files: 0 });
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  const secret = join(outside, 'keep.txt');
  writeFileSync(secret, 'x', { mode: 0o644 });
  const root = mkdtempSync(join(tmpdir(), 'modes-'));
  symlinkSync(secret, join(root, 'link'));
  symlinkSync(outside, join(root, 'dirlink'));
  hardenTree(root);
  assert.equal(mode(secret), '644', 'the file a link points to is not touched');
});

test('the private umask leaves nothing for group or others', () => {
  assert.equal(PRIVATE_UMASK & 0o077, 0o077);
  assert.equal(0o666 & ~PRIVATE_UMASK, 0o600);
  assert.equal(0o777 & ~PRIVATE_UMASK, 0o700);
});
