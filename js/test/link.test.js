// What `contexus link` hands to git, and what it takes from a repository fetched with it. These were checked on the
// .NET copy of the linker before there was one linker for every language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as linker from '../dist/linker.js';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'contexus.js');
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });

test('only https and ssh addresses reach git', () => {
  for (const [entry, expected] of [
    ['https://github.com/acme/payments', 'https://github.com/acme/payments'],
    ['github.com/acme/payments', 'https://github.com/acme/payments'],
    ['git@github.com:acme/payments.git', 'git@github.com:acme/payments.git'],
    ['ext::sh -c whoami', null],
    ['--upload-pack=touch /tmp/x', null],
    ['file:///etc', null],
    ['http://plain.example/x', null],
  ]) assert.equal(linker.gitAddress(entry), expected, entry);
});

test('a fetched repository gives its committed boundary and its commit, or says that it has none', () => {
  const work = mkdtempSync(join(tmpdir(), 'ctx-link-git-'));
  try {
    const repo = join(work, 'payments');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'payments', dependencies: { express: '4' } }));
    writeFileSync(join(repo, 'src', 'app.js'), "const express = require('express');\nconst app = express();\napp.post('/payments/charge', (req, res) => res.json({}));\n");
    const read = spawnSync(process.execPath, [bin, 'index', repo], { encoding: 'utf8', env: { ...process.env, CONTEXUS_DOTNET: 'none' } });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(git(repo, 'init', '-q').status, 0);
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'context');
    const got = linker.fetchGit(repo);
    assert.equal(got.problem, null);
    assert.match(got.commit, /^[0-9a-f]{7,}$/);
    assert.ok(JSON.parse(got.json).serves.some(d => d.key === 'POST /payments/charge'));

    const bare = join(work, 'bare');
    mkdirSync(bare);
    writeFileSync(join(bare, 'a.txt'), 'x');
    git(bare, 'init', '-q'); git(bare, 'add', '-A'); git(bare, 'commit', '-q', '-m', 'x');
    assert.match(linker.fetchGit(bare).problem, /has no \.ctx\/boundary\.json/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('link with nothing named and nothing listed says that none are listed', () => {
  const work = mkdtempSync(join(tmpdir(), 'ctx-link-none-'));
  try {
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'alone', dependencies: { express: '4' } }));
    writeFileSync(join(work, 'app.js'), "const express = require('express');\nconst app = express();\napp.get('/x', (req, res) => res.json({}));\n");
    const env = { ...process.env, CONTEXUS_DOTNET: 'none' };
    assert.equal(spawnSync(process.execPath, [bin, 'index', '.'], { cwd: work, encoding: 'utf8', env }).status, 0);
    const r = spawnSync(process.execPath, [bin, 'link'], { cwd: work, encoding: 'utf8', env });
    assert.equal(r.status, 0);
    assert.match(r.stdout + r.stderr, /No other services are listed in \.ctx\/services\.txt yet\./);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
