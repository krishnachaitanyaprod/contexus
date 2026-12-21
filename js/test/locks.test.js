// What a lock file says was picked for a package a project declares: npm, pnpm and yarn, read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as locks from '../dist/locks.js';

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-locks-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  locks.forget();
  return dir;
}

test('npm: the copy nearest the project, then the one at the root; a workspace link is not a version', () => {
  const dir = repo({ 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {
    '': {}, 'node_modules/express': { version: '4.19.2' }, 'apps/web/node_modules/express': { version: '5.0.1' }, 'node_modules/shared': { link: true, resolved: 'packages/shared' } } }) });
  try {
    assert.deepEqual(locks.resolved(dir, 'apps/web', 'express', '^5'), { version: '5.0.1', from: 'package-lock.json' });
    assert.deepEqual(locks.resolved(dir, 'apps/api', 'express', '^4.19.0'), { version: '4.19.2', from: 'package-lock.json' });
    assert.equal(locks.resolved(dir, 'apps/api', 'shared', '*'), null);
    assert.equal(locks.resolved(dir, 'apps/api', 'left-pad', '^1'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pnpm: each importer has its own versions, with what a peer adds taken off', () => {
  const dir = repo({ 'pnpm-lock.yaml': `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      typescript:
        specifier: ^5.4.0
        version: 5.4.5

  apps/web:
    dependencies:
      react-dom:
        specifier: ^18.2.0
        version: 18.3.1(react@18.3.1)
      '@scope/kit':
        specifier: workspace:*
        version: link:../../packages/kit

packages:

  react-dom@18.3.1:
    resolution: {integrity: sha512-x}
` });
  try {
    assert.deepEqual(locks.resolved(dir, 'apps/web', 'react-dom', '^18.2.0'), { version: '18.3.1', from: 'pnpm-lock.yaml' });
    assert.deepEqual(locks.resolved(dir, '', 'typescript', '^5.4.0'), { version: '5.4.5', from: 'pnpm-lock.yaml' });
    assert.equal(locks.resolved(dir, 'apps/web', '@scope/kit', 'workspace:*'), null);
    assert.equal(locks.resolved(dir, 'apps/web', 'typescript', '^5.4.0'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('yarn: by the name and the range the manifest asks with, classic and berry', () => {
  const classic = repo({ 'yarn.lock': `# yarn lockfile v1

express@^4.18.0, express@^4.19.0:
  version "4.19.2"
  resolved "https://registry.example/express-4.19.2.tgz"

"@scope/kit@~1.2.0":
  version "1.2.9"
` });
  try {
    assert.deepEqual(locks.resolved(classic, 'web', 'express', '^4.19.0'), { version: '4.19.2', from: 'yarn.lock' });
    assert.deepEqual(locks.resolved(classic, 'web', '@scope/kit', '~1.2.0'), { version: '1.2.9', from: 'yarn.lock' });
    assert.equal(locks.resolved(classic, 'web', 'express', '^5.0.0'), null);
  } finally { rmSync(classic, { recursive: true, force: true }); }
  const berry = repo({ 'yarn.lock': `__metadata:
  version: 8

"express@npm:^4.19.0":
  version: 4.19.2
  resolution: "express@npm:4.19.2"
` });
  try { assert.deepEqual(locks.resolved(berry, '', 'express', '^4.19.0'), { version: '4.19.2', from: 'yarn.lock' }); } finally { rmSync(berry, { recursive: true, force: true }); }
});

test('no lock file: nothing is said to be resolved', () => {
  const dir = repo({ 'package.json': '{}' });
  try { assert.equal(locks.resolved(dir, '', 'express', '^4'), null); } finally { rmSync(dir, { recursive: true, force: true }); }
});
