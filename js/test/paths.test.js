// Where a repository sits and how its files are written, as on Windows: lines that end CR LF, a folder deeper
// than 260 characters, a disk that takes Util.ts for util.ts, and a store that holds no drive letter or backslash.
// Each runs on every system; on Windows they are the check of the things only Windows does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const dotnetReader = [join(here, '..', '..', 'src', 'Ctx', 'bin', 'Release', 'net10.0', 'Ctx.dll'), join(here, '..', '..', 'src', 'Ctx', 'bin', 'Release', 'net8.0', 'Ctx.dll')].find(existsSync);
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: dotnetReader ?? 'none', GIT_TERMINAL_PROMPT: '0' };
let work;
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const ok = (cwd, ...args) => { const r = run(cwd, ...args); assert.equal(r.status, 0, `contexus ${args.join(' ')}: ${r.stderr}\n${r.stdout}`); return r.stdout; };
const rows = (d, sql) => JSON.parse(ok(d, 'sql', sql, '--in', d, '--json'));
before(() => { work = realpathSync(mkdtempSync(join(tmpdir(), 'contexus-paths-'))); });
after(() => rmSync(work, { recursive: true, force: true, maxRetries: 3 }));

/** A small repository with C# and TypeScript; every line ends with `eol`. */
function repo(d, eol = '\n', imported = './load') {
  const files = {
    'desk/Desk.csproj': ['<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    'desk/Program.cs': [
      'var app = WebApplication.CreateBuilder(args).Build();',
      '',
      '// One report, by its id.',
      'app.MapGet("/api/reports/{id}", (string id) => Reports.One(id));',
      'app.Run();',
      '',
      'public static class Reports',
      '{',
      '    /// <summary>The report of this id.</summary>',
      '    public static string One(string id)',
      '    {',
      '        var text = """',
      '            report',
      '            """;',
      '        return text + id;',
      '    }',
      '}',
    ],
    'api/package.json': ['{ "name": "api", "dependencies": { "express": "4.19.2" } }'],
    'api/src/app.ts': [
      "import express from 'express';",
      `import { load } from '${imported}';`,
      '',
      'const app = express();',
      '/** One project, by its id. */',
      "app.get('/projects/:id', (req, res) => {",
      '  res.json(load(req.params.id));',
      '});',
      'app.listen(3000);',
    ],
    'api/src/load.ts': [
      '/**',
      ' * Loads a project.',
      ' */',
      'export function load(id: string) {',
      '  const text = `project',
      '  ${id}`;',
      '  return { id, text };',
      '}',
    ],
  };
  for (const [name, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(d, name)), { recursive: true });
    writeFileSync(join(d, name), lines.join(eol) + eol);
  }
  return d;
}
const facts = d => ({
  entities: rows(d, 'select id, kind, name, file, line_start, line_end, attrs from entities order by id').map(e => ({ ...e, attrs: e.attrs && e.attrs.replace(/"code_hash":"[0-9a-f]+",?/, '') })),
  edges: rows(d, 'select src, rel, dst, disc, attrs, evidence_file, evidence_line from edges order by src, rel, dst, disc, evidence_line'),
  gaps: rows(d, 'select entity, reason, file, line from gaps order by file, line, reason'),
});

test('lines that end CR LF give the same facts, at the same lines, as lines that end LF', () => {
  const lf = repo(join(work, 'lf')), crlf = repo(join(work, 'crlf'), '\r\n');
  assert.ok(readFileSync(join(crlf, 'api', 'src', 'load.ts'), 'utf8').includes('\r\n'));
  ok(lf, 'index', lf); ok(crlf, 'index', crlf);
  const a = facts(lf), b = facts(crlf);
  assert.ok(a.entities.length > 5 && a.edges.length > 5, 'the repository was read');
  if (dotnetReader) assert.ok(a.entities.some(e => e.file === 'desk/Program.cs'), 'the C# file was read');
  assert.deepEqual(b.entities, a.entities);
  assert.deepEqual(b.edges, a.edges);
  assert.deepEqual(b.gaps, a.gaps);
  // Nothing kept carries the carriage return, and the code shown is the same code.
  assert.ok(!JSON.stringify(b).includes('\\r'), 'a fact holds a carriage return');
  assert.equal(ok(crlf, 'retrieve', 'impact', 'entity=load', `repo=${crlf}`).replaceAll(crlf, '').replaceAll('\r', ''), ok(lf, 'retrieve', 'impact', 'entity=load', `repo=${lf}`).replaceAll(lf, '').replaceAll('\r', ''));
});

test('the store names files from the repository down with forward slashes: no drive letter, no backslash, no folder of the machine', () => {
  const d = repo(join(work, 'store paths'));
  ok(d, 'index', d);
  const f = facts(d);
  const files = [...rows(d, 'select path as file from files'), ...f.entities, ...f.gaps, ...f.edges.map(e => ({ file: e.evidence_file }))].map(r => r.file).filter(Boolean);
  assert.ok(files.includes('api/src/load.ts'));
  for (const file of files) assert.doesNotMatch(file, /\\|^[A-Za-z]:|^\//, `${file} is not a path from the repository down`);
  const all = JSON.stringify(f);
  assert.ok(!all.includes(d) && !all.includes(d.replaceAll('\\', '\\\\')) && !all.includes(d.replaceAll('\\', '/')), 'a fact names the folder the repository is in');
  // Asked from another folder, with the repository named as the system writes it and as a person may type it.
  for (const named of new Set([d, d.replaceAll(sep, '/'), relative(work, d)])) {
    const out = ok(work, 'retrieve', 'impact', 'entity=load', `repo=${named}`);
    assert.match(out, /app\.get|GET \/projects/, `repo=${named}`);
  }
});

// Windows: SQLite cannot open a store that deep (docs/reader-gaps.md, Paths and line ends).
test('a repository in a folder deeper than 260 characters is read and answered from', { skip: process.platform === 'win32' ? 'Windows: SQLite opens no file at a path that long' : false }, () => {
  let d = work;
  while (d.length < 300) d = join(d, 'a-folder-with-a-rather-long-name-0123456789');
  mkdirSync(d, { recursive: true });
  repo(d);
  assert.ok(join(d, '.ctx', 'parts', 'dotnet.db.gz').length > 300);
  // Windows starts no program in a folder that deep, whatever the program: the folder is named from one above it.
  const out = ok(work, 'index', d);
  if (dotnetReader) assert.match(out, /\.NET: +1 project read/);
  assert.ok(statSync(join(d, '.ctx', 'store.db')).size > 0);
  assert.match(ok(work, 'retrieve', 'impact', 'entity=load', `repo=${d}`), /app\.get|GET \/projects/);
  assert.match(ok(work, 'status', '--in', d), /Next: +a question is answered from the context as it is/);
  // A second read finds the first one's work there.
  assert.match(ok(work, 'index', d), /^Nothing changed since the last read/m);
});

test('on a disk that takes Load.ts for load.ts, an import written in another case is said to be unfollowed, and no fact names a file that is not there', { skip: existsSync(bin.toUpperCase()) && existsSync(bin.toLowerCase()) ? false : 'this disk tells the two apart' }, () => {
  const d = repo(join(work, 'case'), '\n', './Load');
  assert.deepEqual(readdirSync(join(d, 'api', 'src')).sort(), ['app.ts', 'load.ts']);
  ok(d, 'index', d);
  const f = facts(d);
  assert.ok(f.entities.some(e => e.file === 'api/src/load.ts' && e.name === 'load'), 'load is in the file as the disk names it');
  assert.ok(!f.entities.some(e => e.file === 'api/src/Load.ts'), 'no fact is in a file named as the import wrote it');
  // Not followed (TypeScript refuses it too, and it fails on Linux): said, at the line, rather than dropped. docs/reader-gaps.md.
  assert.ok(f.gaps.some(g => g.file === 'api/src/app.ts' && g.line === 2 && /import of a file the reader did not find/.test(g.reason)), JSON.stringify(f.gaps));
  // The repository named in another case is the same repository: the context there is used, not written again beside it.
  const other = join(dirname(d), 'CASE');
  assert.match(ok(other, 'index', other), /^Nothing changed since the last read/m);
});

test('on Windows a file named with \\ and with / is one key, as TypeScript and node name it differently', async () => {
  const { PathMap } = await import('../dist/files.js');
  const m = new PathMap(true);
  m.set('C:\\repo\\src\\routes\\+page.svelte.ts', 'script');
  assert.equal(m.get('C:/repo/src/routes/+page.svelte.ts'), 'script');
  assert.ok(m.has('C:/repo/src/routes/+page.svelte.ts'));
  const posix = new PathMap(false);
  posix.set('a\\b.ts', 'x');
  assert.equal(posix.get('a/b.ts'), undefined);
});
