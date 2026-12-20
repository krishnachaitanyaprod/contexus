// Splits the cost of agent sessions from their records.
//   node eval/m3/tokens.mjs <folder of session records> <pattern of run names> [fixed first request] [added after first tool call]
// Per run: requests; input the model was sent over all requests; how much of that is the fixed start of a
// session; the rest (task); output; tool replies by kind; and a cost that does not depend on what happened to
// be cached: every token is written once (1.25), read again on each later request (0.1), output is 5.
import fs from 'fs';
const [dir, pat, F1arg, Jarg] = process.argv.slice(2);
const re = new RegExp(pat || '.');
const KINDS = ['contexus', 'git', 'search', 'read', 'check', 'other'];
const kindOf = (name, cmd) =>
  name === 'Read' ? 'read' : name === 'Grep' || name === 'Glob' ? 'search'
  : name !== 'Bash' ? 'other'
  : /contexus\.js|\bretrieve\b/.test(cmd) ? 'contexus'
  : /(^|[\s;&|(/])check(\.sh)?\s/.test(cmd) ? 'check'
  : /(^|[\s;&|(])git\s/.test(cmd) ? 'git'
  : /(^|[\s;&|(])(grep|rg|find|ls)\s/.test(cmd) ? 'search'
  : /(^|[\s;&|(])(cat|sed|head|tail|awk|nl|wc)\s/.test(cmd) ? 'read' : 'other';
const cost = (ins, outs) => ins.reduce((a, x, i) => {
  const prev = i ? ins[i - 1] : 0;
  return a + (x >= prev ? 1.25 * (x - prev) + 0.1 * prev : 1.25 * x);
}, 0) + 5 * outs.reduce((a, b) => a + b, 0);

const rows = [];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.meta.json'))) {
  const meta = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
  if (!re.test(meta.description || '')) continue;
  const lines = fs.readFileSync(`${dir}/${f.replace('.meta.json', '.jsonl')}`, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const calls = new Map(), uses = new Map(), cmds = [];
  const chars = Object.fromEntries(KINDS.map(k => [k, 0])), n = Object.fromEntries(KINDS.map(k => [k, 0]));
  let prompt = 0, t0, t1;
  for (const l of lines) {
    if (l.timestamp) { t0 ??= l.timestamp; t1 = l.timestamp; }
    const m = l.message; if (!m) continue;
    if (l.type === 'user' && typeof m.content === 'string' && !l.isMeta && !prompt) prompt = m.content.length;
    if (l.type === 'assistant') {
      calls.set(m.id, m.usage);
      for (const c of m.content || []) if (c.type === 'tool_use') {
        const cmd = c.name === 'Bash' ? (c.input.command || '') : '';
        uses.set(c.id, kindOf(c.name, cmd)); if (cmd) cmds.push(cmd);
      }
    }
    if (l.type === 'user' && Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_result') {
      const k = uses.get(c.tool_use_id) || 'other';
      chars[k] += typeof c.content === 'string' ? c.content.length : (c.content || []).reduce((a, x) => a + (x.text || '').length, 0);
      n[k]++;
    }
  }
  const u = [...calls.values()];
  const ins = u.map(x => x.input_tokens + x.cache_creation_input_tokens + x.cache_read_input_tokens), outs = u.map(x => x.output_tokens);
  const F1 = F1arg ? +F1arg : ins[0] - Math.round(prompt / 3.6), J = Jarg ? +Jarg : 6000;
  const fixed = ins.map((_, i) => i ? F1 + J : F1);
  const taskIns = ins.map((x, i) => Math.max(0, x - fixed[i]));
  const sum = a => a.reduce((x, y) => x + y, 0);
  rows.push({
    run: meta.description, requests: u.length, last_request: ins.at(-1) + outs.at(-1),
    input_all: sum(ins), input_fixed: sum(fixed), input_task: sum(taskIns), output: sum(outs),
    cost_all: Math.round(cost(ins, outs)), cost_task: Math.round(cost(taskIns, outs)),
    seconds: Math.round((new Date(t1) - new Date(t0)) / 1000), replies: n, reply_chars: chars, prompt_chars: prompt, commands: cmds,
  });
}
rows.sort((a, b) => a.run.localeCompare(b.run));
if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 1));
else {
  console.log('| Run | Requests | Last request | Input, all requests | of it fixed | of it task | Output | Cost | Cost, task only | Replies: Contexus / git / search / read / check (count, characters) |');
  console.log('|---|--:|--:|--:|--:|--:|--:|--:|--:|---|');
  for (const r of rows) console.log(`| ${r.run} | ${r.requests} | ${r.last_request} | ${r.input_all} | ${r.input_fixed} | ${r.input_task} | ${r.output} | ${r.cost_all} | ${r.cost_task} | ${['contexus', 'git', 'search', 'read', 'check'].map(k => `${r.replies[k]}, ${r.reply_chars[k]}`).join(' / ')} |`);
}
