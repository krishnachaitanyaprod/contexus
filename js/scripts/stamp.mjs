// After the compiler: writes into dist/ the hash of every source file it was built from (dist/build.json).
// What `contexus doctor` answers from, so a dist/ older than src/ is seen before its results are used.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const walk = d => readdirSync(d).flatMap(n => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const files = {};
for (const f of [...walk(join(root, 'src')).filter(f => f.endsWith('.ts')), join(root, 'tsconfig.json'), join(root, 'package.json')].sort())
  files[relative(root, f).replace(/\\/g, '/')] = createHash('sha256').update(readFileSync(f)).digest('hex');
writeFileSync(join(root, 'dist', 'build.json'), JSON.stringify({ files }, null, 1) + '\n');
