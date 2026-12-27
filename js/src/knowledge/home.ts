// Where knowledge from outside the repository is kept: in the user's own data folder, one store per tenant (an
// Atlassian site) and per identity (the account that was allowed to read it). Never inside a repository, so nothing
// imported or derived from it can be committed, packed or copied with the code.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import * as gitSafe from '../git.js';

export class HomeError extends Error {}

/** CONTEXUS_HOME, else the platform's folder for application data. */
export function home(): string {
  const set = process.env.CONTEXUS_HOME;
  if (set && set.length > 0) return resolve(set);
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'contexus');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'contexus');
  return join(process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.length > 0 ? process.env.XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'contexus');
}

/** A name that is safe as one folder on every platform; names that would clash after cleaning are told apart by a hash. */
export function folderName(s: string): string {
  const clean = s.toLowerCase().replace(/[^a-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 60);
  return clean === s ? s : `${clean}-${createHash('sha1').update(s).digest('hex').slice(0, 8)}`;
}

export const tenantDir = (tenant: string) => join(home(), 'knowledge', folderName(tenant));
export const storePath = (tenant: string, identity: string) => join(tenantDir(tenant), folderName(identity), 'knowledge.db');

/** The identity signed in for a tenant on this machine, as written when it signed in: null when none is. */
export function identityOf(tenant: string): string | null {
  const p = join(tenantDir(tenant), 'identity');
  ownOnly(tenantDir(tenant), 0o700);
  ownOnly(p, 0o600);
  try { const v = readFileSync(p, 'utf8').trim(); return v.length > 0 ? v : null; } catch { return null; }
}

/**
 * A site's folder and the file that names its account are for this user of the machine only: the folder's listing and
 * the file both give the account. Made by an earlier version they were open to read (0755, 0644): they are set right
 * here, where every use of the knowledge begins, so an installation that is there already is corrected by its next
 * question, status or sync. Only what Contexus made itself: never the folders above (CONTEXUS_HOME is the user's).
 * Not on Windows, where there are no such modes and the account's folder has its own list (privateDir).
 */
function ownOnly(path: string, mode: number): void {
  if (process.platform === 'win32') return;
  try { if ((statSync(path).mode & 0o777 & ~mode) !== 0) chmodSync(path, mode); } catch { /* not there, or not ours to change */ }
}

/**
 * A folder by its real path. On Windows also by its long name: %TEMP% is often given by a short one
 * (`C:\\Users\\RUNNER~1`), and two names of one folder must compare as one.
 */
const whole = (p: string) => process.platform === 'win32' ? realpathSync.native(p) : realpathSync(p);

/**
 * Refuses a knowledge folder that is inside a git working tree, or inside the repository being answered: what is kept
 * there could be committed. Checked on the nearest folder that exists.
 */
export function checkOutsideRepositories(path: string, repo: string | null): void {
  // The nearest folder that exists, by its real path: a store file that is there already is checked by its folder,
  // and a folder reached through a link (/var and /private/var on macOS) is compared as what it is.
  let d = resolve(path);
  while (!(existsSync(d) && statSync(d).isDirectory()) && dirname(d) !== d) d = dirname(d);
  const real = whole(d);
  const p = join(real, relative(d, resolve(path)));
  if (repo !== null) {
    const r = whole(resolve(repo));
    if (p === r || p.startsWith(r + sep)) throw new HomeError(`the knowledge folder ${p} is inside the repository ${r}; set CONTEXUS_HOME to a folder outside it`);
  }
  let top = '';
  try { top = execFileSync('git', gitSafe.args(real, ['rev-parse', '--show-toplevel']), { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).toString('utf8').trim(); }
  catch { /* not in a working tree */ }
  if (top.length > 0) throw new HomeError(`the knowledge folder ${p} is inside the git working tree ${top}; set CONTEXUS_HOME to a folder outside any repository`);
}

/**
 * The folder kept for one account, for this user of the machine only (0700): it holds the text of the documents, their
 * history and the sign-in, and another account on the machine has no business reading any of it. A folder made by an
 * earlier version is set to the same. On Windows there are no such modes: the folder is given a list of its own with
 * this user, the system and the administrators on it and nothing taken over from the folder above, so that a folder
 * outside the user's profile (CONTEXUS_HOME) is as private as one inside it. Every file in it, also one SQLite makes
 * beside the store while it writes, takes that list.
 */
export function privateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') { privateDirWindows(dir); return; }
  try { chmodSync(dir, 0o700); } catch { /* not ours to change, or no modes here */ }
}

let ownSid: string | null | undefined;
function privateDirWindows(dir: string): void {
  try {
    const sys = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    if (ownSid === undefined) {
      const out = execFileSync(join(sys, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      ownSid = /"(S-1-[0-9-]+)"/.exec(out)?.[1] ?? null;
    }
    if (!ownSid) return;
    // S-1-5-18 is the system, S-1-5-32-544 the administrators: neither can be kept out of a file on this machine anyway.
    execFileSync(join(sys, 'icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${ownSid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'],
      { windowsHide: true, stdio: 'ignore' });
  } catch { /* a disk that keeps no such lists, or a folder that is not ours to change */ }
}

/** The same for a file in it (0600). */
export function privateFile(path: string): void {
  try { if (existsSync(path)) chmodSync(path, 0o600); } catch { /* as above */ }
}
