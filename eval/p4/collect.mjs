// Reads every run's record: node collect.mjs  -> runs/summary.json, and grading/<id>.md with the arm's name left out.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
const W = process.env.P4_WORK || path.join(os.homedir(), 'Downloads/contexus-m1/p4-product'), R = path.join(W, 'runs'), G = path.join(W, 'grading');
fs.mkdirSync(G, { recursive: true });
const rows = [], map = {};
for (const d of fs.readdirSync(R).sort()) {
  const f = path.join(R, d, 'stream.jsonl'); if (!fs.existsSync(f) || !fs.existsSync(path.join(R, d, 'meta.json'))) continue;
  const meta = JSON.parse(fs.readFileSync(path.join(R, d, 'meta.json'), 'utf8'));
  if (meta.n === '0') continue;
  const ev = fs.readFileSync(f, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return {}; } });
  const calls = {}, sizes = {}, names = {}; let requests = 0, inFresh = 0, inWrite = 0, inRead = 0, outTok = 0; const seen = new Set();
  for (const e of ev) {
    if (e.type === 'assistant') {
      const id = e.message.id; if (!seen.has(id)) { seen.add(id); requests++; const u = e.message.usage || {};
        inFresh += u.input_tokens || 0; inWrite += u.cache_creation_input_tokens || 0; inRead += u.cache_read_input_tokens || 0; outTok += u.output_tokens || 0; }
      for (const c of e.message.content) if (c.type === 'tool_use') { const k = c.name.startsWith('mcp__contexus__') ? 'contexus:' + c.name.slice(15) : c.name; calls[k] = (calls[k] || 0) + 1; names[c.id] = k; }
    }
    if (e.type === 'user' && Array.isArray(e.message?.content)) for (const c of e.message.content) if (c.type === 'tool_result') {
      const k = names[c.tool_use_id] || '?'; const t = typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text || '').join('');
      sizes[k] = (sizes[k] || 0) + t.length; }
  }
  const res = ev.find(e => e.type === 'result') || {};
  const u = res.usage || {};
  const ctxCalls = Object.entries(calls).filter(([k]) => k.startsWith('contexus:')).reduce((a, [, v]) => a + v, 0);
  const ctxChars = Object.entries(sizes).filter(([k]) => k.startsWith('contexus:')).reduce((a, [, v]) => a + v, 0);
  const otherChars = Object.entries(sizes).filter(([k]) => !k.startsWith('contexus:')).reduce((a, [, v]) => a + v, 0);
  rows.push({ run: d, task: meta.task, arm: meta.arm, n: meta.n, wall_s: Math.round(meta.wall_ms / 1000), turns: res.num_turns, requests,
    input_all: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), input_fresh: u.input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0, cache_read: u.cache_read_input_tokens || 0,
    output: u.output_tokens || 0, cost_usd: res.total_cost_usd, calls, contexus_calls: ctxCalls, contexus_reply_chars: ctxChars, other_reply_chars: otherChars,
    init_s: meta.init_ms ? Math.round(meta.init_ms / 100) / 10 : undefined, hidden_tests: meta.hidden_tests, own_tests: meta.own_tests, error: res.is_error || meta.timed_out || undefined });
  const id = meta.task + '-' + crypto.createHash('sha1').update('p4' + d).digest('hex').slice(0, 6); map[id] = d;
  fs.writeFileSync(path.join(G, id + '.md'), (res.result || '(no final message)') + '\n');
}
fs.writeFileSync(path.join(R, 'summary.json'), JSON.stringify(rows, null, 1)); fs.writeFileSync(path.join(W, 'grading-map.json'), JSON.stringify(map, null, 1));
for (const r of rows) console.log([r.run.padEnd(16), String(r.wall_s).padStart(4) + 's', 'req ' + String(r.requests).padStart(2), 'in ' + String(r.input_all).padStart(7), 'out ' + String(r.output).padStart(5), '$' + (r.cost_usd || 0).toFixed(3), 'ctx ' + r.contexus_calls + '/' + r.contexus_reply_chars, 'other ' + r.other_reply_chars, r.hidden_tests ? '| ' + r.hidden_tests.split('\n').pop() : ''].join('  '));
