// Reads every session's record: node collect.mjs -> p5/runs/summary.json, and p5/grading/<id>.md with the arm's name left out.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
const W = process.env.P5_WORK || path.join(os.homedir(), 'Downloads/contexus-m1/p4-product'), P = path.join(W, 'p5'), R = path.join(P, 'runs'), G = path.join(P, 'grading');
fs.rmSync(G, { recursive: true, force: true }); fs.mkdirSync(G, { recursive: true });
const rows = [], map = {};
for (const d of fs.readdirSync(R).sort()) {
  const f = path.join(R, d, 'stream.jsonl'); if (!fs.existsSync(f) || !fs.existsSync(path.join(R, d, 'meta.json'))) continue;
  const meta = JSON.parse(fs.readFileSync(path.join(R, d, 'meta.json'), 'utf8'));
  const ev = fs.readFileSync(f, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return {}; } });
  const calls = {}, sizes = {}, names = {}; let requests = 0, first = null; const seen = new Set();
  const short = (n) => n.replace(/^mcp__contexus__/, 'contexus:').replace(/^mcp__atlassian__/, 'atlassian:');
  for (const e of ev) {
    if (e.type === 'assistant') {
      const id = e.message.id; if (!seen.has(id)) { seen.add(id); requests++; const u = e.message.usage || {};
        if (first === null) first = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0); }
      for (const c of e.message.content) if (c.type === 'tool_use') { const k = short(c.name); calls[k] = (calls[k] || 0) + 1; names[c.id] = k; }
    }
    if (e.type === 'user' && Array.isArray(e.message?.content)) for (const c of e.message.content) if (c.type === 'tool_result') {
      const k = names[c.tool_use_id] || '?'; const t = typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text || '').join('');
      sizes[k] = (sizes[k] || 0) + t.length; }
  }
  const res = ev.find(e => e.type === 'result') || {}, u = res.usage || {};
  const sum = (o, p) => Object.entries(o).filter(([k]) => k.startsWith(p)).reduce((a, [, v]) => a + v, 0);
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  rows.push({ run: d, task: meta.task, arm: meta.arm, wall_s: Math.round(meta.wall_ms / 1000), requests, input_all: input, input_fresh: u.input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0,
    cache_read: u.cache_read_input_tokens || 0, output: u.output_tokens || 0, cost_usd: res.total_cost_usd,
    // What every request carries whatever the arm (the agent's instructions and tool definitions), and the rest.
    first_request_input: first, fixed_input: first === null ? null : first * requests, rest_input: first === null ? null : input - first * requests,
    calls, mcp_calls: sum(calls, 'contexus:') + sum(calls, 'atlassian:'), mcp_reply_chars: sum(sizes, 'contexus:') + sum(sizes, 'atlassian:'),
    other_reply_chars: Object.entries(sizes).filter(([k]) => !/^(contexus|atlassian):/.test(k)).reduce((a, [, v]) => a + v, 0),
    setup_s: meta.init_ms ? Math.round(meta.init_ms / 100) / 10 : undefined, hidden_tests: meta.hidden_tests, own_tests: meta.own_tests, error: res.is_error || meta.timed_out || undefined });
  const id = meta.task + '-' + crypto.createHash('sha1').update('p5' + d).digest('hex').slice(0, 6); map[id] = d;
  fs.writeFileSync(path.join(G, id + '.md'), (res.result || '(no final message)') + '\n');
}
fs.writeFileSync(path.join(R, 'summary.json'), JSON.stringify(rows, null, 1)); fs.writeFileSync(path.join(P, 'grading-map.json'), JSON.stringify(map, null, 1));
for (const r of rows) console.log([r.run.padEnd(18), String(r.wall_s).padStart(4) + 's', 'req ' + String(r.requests).padStart(2), 'in ' + String(r.input_all).padStart(7), 'fixed ' + String(r.fixed_input).padStart(7), 'rest ' + String(r.rest_input).padStart(7),
  'out ' + String(r.output).padStart(5), '$' + (r.cost_usd ?? 0).toFixed(3), 'mcp ' + r.mcp_calls + '/' + r.mcp_reply_chars, r.error ? 'ERROR' : ''].join('  '));
