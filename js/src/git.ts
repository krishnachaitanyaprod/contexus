import { execFileSync } from 'node:child_process';
import { devNull } from 'node:os';

/**
 * A repository's own .git/config and hooks can name commands git runs: an fsmonitor, a clean or smudge filter, a
 * diff driver, a hook on checkout, a signature check. A folder copied or unpacked keeps them, so every git call
 * turns them off. Reading the config to find the drivers runs nothing.
 */
const known = new Map<string, string[]>();

export function safe(root: string | null): string[] {
  const at = root ?? '';
  const had = known.get(at);
  if (had) return had;
  const s = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, '-c', 'log.showSignature=false'];
  let listed = '';
  if (root !== null) {
    try {
      listed = execFileSync('git', ['-C', root, 'config', '--name-only', '--get-regexp', '^(filter|diff)\\.'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    } catch { /* none set, or not a repository */ }
  }
  for (const key of new Set(listed.split('\n').map(k => k.trim()).filter(k => k.split('.').length >= 3))) {
    const parts = key.split('.');
    const name = parts.slice(1, -1).join('.');
    if (parts[0] === 'filter') s.push('-c', `filter.${name}.clean=`, '-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`);
    else s.push('-c', `diff.${name}.textconv=`, '-c', `diff.${name}.command=`);
  }
  known.set(at, s);
  return s;
}

/** git's arguments for a command in root (with -C, unless at is false: git runs in root), with the repository's own
 *  commands off; diff, log and show use no external diff or text conversion. */
export function args(root: string | null, rest: string[], at = true): string[] {
  const out = [...rest];
  let i = 0;
  while (out[i] === '-c') i += 2;
  if (/^(diff|log|show)$/.test(out[i] ?? '')) out.splice(i + 1, 0, '--no-ext-diff', '--no-textconv');
  return [...(root !== null && at ? ['-C', root] : []), ...safe(root), ...out];
}
