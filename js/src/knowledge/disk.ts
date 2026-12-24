// Whether the disk the knowledge store is on is encrypted. Atlassian's security requirements ask for full-disk
// encryption wherever its data is kept outside Atlassian; Contexus does not encrypt the store itself, so it says
// at sign-in when it cannot see the disk is encrypted. A check, not a guarantee: 'unknown' when it cannot tell.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, parse } from 'node:path';

export type Encryption = 'on' | 'off' | 'unknown';

const ask = (cmd: string, args: string[]) => {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); }
  catch (e) { const out = (e as { stdout?: string }).stdout; return typeof out === 'string' ? out.trim() : null; }
};

/** The nearest folder of `path` that exists, so a store not yet made is checked on the disk it will be made on. */
function existing(path: string): string {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  return p;
}

export function encryption(path: string): Encryption {
  const set = process.env.CONTEXUS_DISK_ENCRYPTION; // for tests
  if (set === 'on' || set === 'off' || set === 'unknown') return set;
  if (process.platform === 'darwin') {
    // FileVault covers the data volume the user's folders are on.
    const r = ask('fdesetup', ['isactive']);
    return r === 'true' ? 'on' : r === 'false' ? 'off' : 'unknown';
  }
  if (process.platform === 'win32') {
    // Readable without being an administrator, unlike manage-bde. 1 and 6 = on; 0 (cannot be), 2, 4 (decrypting) and
    // 5 (suspended) = not protecting the data; 3 (encrypting) and anything else = cannot tell yet.
    const drive = parse(existing(path)).root.replace(/\\$/, '');
    if (!/^[A-Za-z]:$/.test(drive)) return 'unknown';
    const r = ask('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(New-Object -ComObject Shell.Application).NameSpace('${drive}\\').Self.ExtendedProperty('System.Volume.BitLockerProtection')`]);
    return r === '1' || r === '6' ? 'on' : r !== null && ['0', '2', '4', '5'].includes(r) ? 'off' : 'unknown';
  }
  // Linux: the device the folder is on, and every device under it; dm-crypt (LUKS) anywhere in that chain counts.
  const src = ask('findmnt', ['-no', 'SOURCE', '--target', existing(path)]);
  if (!src || !src.startsWith('/dev/')) return 'unknown';
  const types = ask('lsblk', ['-sno', 'TYPE', src.replace(/\[.*\]$/, '')]);
  if (types === null || types === '') return 'unknown';
  return types.split(/\s+/).includes('crypt') ? 'on' : 'off';
}

/** What sign-in says about it; null when the disk is encrypted. */
export function warning(path: string): string | null {
  const e = encryption(path);
  if (e === 'on') return null;
  const what = process.platform === 'darwin' ? 'FileVault' : process.platform === 'win32' ? 'BitLocker' : 'full-disk encryption (LUKS)';
  return e === 'off'
    ? `Warning: this disk is not encrypted. Documents read from Atlassian are kept in ${path}, a plain file; Atlassian asks for full-disk encryption wherever its data is kept. Turn on ${what}.`
    : `Note: Contexus could not tell whether this disk is encrypted. Documents read from Atlassian are kept in ${path}, a plain file; Atlassian asks for full-disk encryption wherever its data is kept.`;
}
