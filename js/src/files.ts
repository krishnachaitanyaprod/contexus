import { existsSync, realpathSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * A folder as the file system names it in full. On Windows a folder may be given by its short name
 * (`C:\Users\RUNNER~1`, as %TEMP% often is) while the .NET build names the same files by the long one: the two must be
 * one name, or files inside the repository would look outside it. Elsewhere the folder is as it was given.
 */
export function longPath(path: string): string {
  const full = resolve(path);
  if (process.platform !== 'win32' || !full.includes('~') || !existsSync(full)) return full;
  try { return realpathSync.native(full); } catch { return full; }
}

/**
 * A file written beside `out` put in its place. On Windows a file cannot be replaced while another program has it open
 * (a question being answered from the store, the MCP server between two answers): the replace is tried again for a
 * while, and only then is the error said.
 */
export function replaceFile(tmp: string, out: string): void {
  const busy = new Set(['EPERM', 'EBUSY', 'EACCES']);
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try { renameSync(tmp, out); return; } catch (e) {
      if (process.platform !== 'win32' || !busy.has((e as NodeJS.ErrnoException).code ?? '') || attempt >= 100) throw e;
      Atomics.wait(wait, 0, 0, 100);
    }
  }
}

/**
 * A map from a file's absolute name. On Windows the TypeScript compiler names a file with `/` (`C:/repo/a.ts`) while
 * node's path functions name it with `\` (`C:\repo\a.ts`): both are one key here, or a file stored under one name is
 * not found under the other (a Svelte or Vue page's script was never read, though its forms were).
 */
export class PathMap<V> extends Map<string, V> {
  constructor(private readonly windows = process.platform === 'win32') { super(); }
  private key(k: string): string { return this.windows ? k.replace(/\\/g, '/') : k; }
  override get(k: string): V | undefined { return super.get(this.key(k)); }
  override set(k: string, v: V): this { return super.set(this.key(k), v); }
  override has(k: string): boolean { return super.has(this.key(k)); }
  override delete(k: string): boolean { return super.delete(this.key(k)); }
}
