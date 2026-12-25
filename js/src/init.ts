// `contexus init`: a repository made ready in one step. It reads the code as `index` does, makes the list of other
// services to fill in, and says how a coding agent is given the context. A file outside .ctx/ is written only when
// an agent is named, only its own entry is added, and what is there is left as it is: run twice, it gives the same.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const Agents = ['claude-code', 'codex'] as const;
export type Agent = typeof Agents[number];
export interface Entry { command: string; args: string[] }
export type Outcome = 'written' | 'already there' | 'left as it is' | 'to run';
export interface Registered { agent: Agent; file: string | null; outcome: Outcome; say: string }

/** How an agent starts the server: the command this was run as, for the folder the agent is started in. */
export function entry(command: string, version = '', here = ''): Entry { const s = started(command, version, here); return { command: s.command, args: [...s.args, 'mcp'] }; }

/**
 * How this was started, so that what is written for an agent starts the same thing. Run without an install (npx,
 * pnpm dlx, yarn dlx, bunx; dnx for the .NET tool) there is no `contexus` on the PATH afterwards: the entry then
 * names that runner and this version. `here` is where this file is; `typed` is the same as one line for a person.
 */
export function started(command: string, version: string, here: string): { command: string; args: string[]; typed: string; installed: boolean } {
  const path = here.replace(/\\/g, '/');
  const pinned = version && version !== '0.0.0' ? `@${version}` : '';
  const run = (c: string, args: string[]) => ({ command: c, args, typed: [c, ...args].join(' '), installed: false });
  if (command === 'contexus-dotnet' && /\/\.nuget\/packages\//i.test(path) && !/\/\.store\//.test(path)) return run('dnx', [`Contexus${pinned}`, '-y', '--']);
  if (/\/_npx\//.test(path)) return run('npx', ['-y', `contexus${pinned}`]);
  if (/\/dlx-[^/]*\//.test(path) && /pnpm/i.test(path + (process.env.npm_config_user_agent ?? ''))) return run('pnpm', ['dlx', `contexus${pinned}`]);
  if (/\/(dlx-|xfs-)[^/]*\//.test(path)) return run('yarn', ['dlx', `contexus${pinned}`]);
  if (/\/bunx-[^/]*\//.test(path)) return run('bunx', [`contexus${pinned}`]);
  return { command, args: [], typed: command, installed: true };
}

/** The entry as each kind of agent's file holds it: for a person to paste where no agent is named. */
export function generic(e: Entry): string {
  return JSON.stringify({ mcpServers: { contexus: e } }, null, 2);
}

const toml = (e: Entry) => `[mcp_servers.contexus]\ncommand = ${JSON.stringify(e.command)}\nargs = [${e.args.map(a => JSON.stringify(a)).join(', ')}]\n`;

/** Claude Code: the project's own .mcp.json, which is meant for git. For every project of a person it has a command of its own, which is named and not run. */
function claude(root: string, e: Entry, global: boolean): Registered {
  if (global) return { agent: 'claude-code', file: null, outcome: 'to run', say: `For every project on this machine, run: claude mcp add --scope user contexus -- ${e.command} ${e.args.join(' ')}` };
  const file = join(root, '.mcp.json');
  let doc: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const read = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (typeof read !== 'object' || read === null || Array.isArray(read)) throw new Error('not an object');
      doc = read as Record<string, unknown>;
    } catch { return { agent: 'claude-code', file, outcome: 'left as it is', say: `${file} is not JSON this can add to: it was left as it is. Add this to it by hand:\n${generic(e)}` }; }
  }
  const servers = doc.mcpServers;
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers)))
    return { agent: 'claude-code', file, outcome: 'left as it is', say: `${file} has an mcpServers that is not a list of servers: it was left as it is.` };
  const had = (servers as Record<string, unknown> | undefined)?.contexus;
  if (had !== undefined) {
    const same = JSON.stringify(had) === JSON.stringify(e);
    return { agent: 'claude-code', file, outcome: same ? 'already there' : 'left as it is',
      say: same ? `${file} already starts Contexus for Claude Code.` : `${file} already has a server named contexus, set another way: it was left as it is. This would be:\n${JSON.stringify(e)}` };
  }
  doc.mcpServers = { ...(servers as Record<string, unknown> | undefined ?? {}), contexus: e };
  writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  return { agent: 'claude-code', file, outcome: 'written', say: `${file}: added the server contexus for Claude Code (the other entries are as they were). It is meant for git; Claude Code asks each person once before it starts a project's server.` };
}

/** Codex: .codex/config.toml of the project (read for a project Codex trusts), or the person's own with --global. Its table is added at the end, never changed. */
function codex(root: string, e: Entry, global: boolean): Registered {
  const file = global ? join(homedir(), '.codex', 'config.toml') : join(root, '.codex', 'config.toml');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (/^\s*\[\s*mcp_servers\s*\.\s*"?contexus"?\s*[\].]/m.test(text) || /^\s*mcp_servers\s*\.\s*"?contexus"?\s*[.=]/m.test(text) || /^\s*mcp_servers\s*=\s*\{[^\n]*\bcontexus\b/m.test(text)) {
    const same = text.includes(toml(e).trim());
    return { agent: 'codex', file, outcome: same ? 'already there' : 'left as it is',
      say: same ? `${file} already starts Contexus for Codex.` : `${file} already has a server named contexus, set another way: it was left as it is. This would be:\n${toml(e)}` };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text + (text.length === 0 || text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n') + toml(e));
  return { agent: 'codex', file, outcome: 'written', say: `${file}: added the server contexus for Codex at the end (what was there is as it was).${global ? '' : ' Codex reads a project\'s own file once the project is trusted.'}` };
}

export function register(root: string, agent: Agent, e: Entry, global: boolean): Registered {
  return agent === 'claude-code' ? claude(root, e, global) : codex(root, e, global);
}
