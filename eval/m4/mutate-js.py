#!/usr/bin/env python3
"""mutate-js.py <read-copy> <run-copy> <n> <out.json>: as mutate-net.py, for docmost's server (jest), in the isolated machine."""
import hashlib, json, os, re, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
read, run, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
ENV = dict(os.environ, CONTEXUS_NO_BACKGROUND='1', CONTEXUS_DOTNET='none')
CTX = ['node', os.path.join(ROOT, 'js/bin/contexus.js')]
MOUNTS = open(os.path.expanduser('~/Downloads/contexus-m1/isolated/w/audit/dm-mounts.txt')).read().split('\n')
MOUNTS = [x for x in MOUNTS if x]
def ctx(*a): return subprocess.run(CTX + list(a), cwd=read, env=ENV, capture_output=True, text=True).stdout
def norm(s): return re.sub(r'\s+', ' ', s.replace(' > ', ' ')).strip()
def tests():
    j = run + '/.jest.json'
    if os.path.exists(j): os.remove(j)
    subprocess.run(['docker', '--context', 'colima-ctxiso', 'run', '--rm', '--network=none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '5g',
        '-v', run + ':/work'] + MOUNTS + ['-e', 'HOME=/tmp', '-e', 'CI=1', '-e', 'NO_COLOR=1', '-w', '/work/apps/server', 'node:25', 'sh', '-c',
        'node_modules/.bin/jest --json --outputFile=/work/.jest.json --silent >/dev/null 2>&1'], capture_output=True, text=True)
    r = json.load(open(j)); ok, bad, dead = set(), set(), set()
    for s in r['testResults']:
        f = s['name'].replace('/work/', '')
        if not s['assertionResults'] and s['status'] == 'failed': dead.add(f)
        for a in s['assertionResults']:
            (ok if a['status'] == 'passed' else bad if a['status'] == 'failed' else set()).add((f, norm(a['fullName'])))
    return ok, bad, dead
base_ok, _, base_dead = tests()
print('baseline passing', len(base_ok), 'suites that do not run', len(base_dead), flush=True)
rows = json.loads(ctx('sql', "select id,name,file,line_start,line_end from entities where kind in ('method','function') and file like 'apps/server/src/%' and file not like '%.spec.ts' and file not like '%/migrations/%' and line_end>line_start+1", '--json'))
rows.sort(key=lambda r: hashlib.sha1(r['id'].encode()).hexdigest())
res = []
for r in rows:
    if len([x for x in res if 'failed' in x]) >= n: break
    path = os.path.join(run, r['file']); lines = open(path).read().split('\n'); a, b = r['line_start'], r['line_end']
    at = next((i for i in range(a - 1, min(b, a + 12)) if lines[i].rstrip().endswith('{') and not lines[i].rstrip().endswith('({')), None)
    if at is None: res.append({'id': r['id'], 'skipped': 'no body found'}); continue
    reply = json.loads(ctx('retrieve', 'impact', 'entity=' + r['id'], 'budget=200000', 'format=json') or '{}')
    said, said_files = {}, set()
    for i in reply.get('items', []):
        if i.get('relationship') and i.get('src'):
            m = re.search(r"test\('(.*)'\)$", i['src'], re.S)
            src_file = i.get('src_file') or i.get('file')
            said_files.add(src_file)
            said.setdefault((src_file, norm(m.group(1)) if m else i['src']), i['relationship'])
    old = '\n'.join(lines)
    open(path, 'w').write('\n'.join(lines[:at + 1] + ['throw new Error("mutant");'] + lines[at + 1:]))
    try: ok, bad, dead = tests()
    finally: open(path, 'w').write(old)
    failed = (base_ok - ok); newdead = dead - base_dead
    hit = [t for t in failed if t in said]; hit_file = [t for t in failed if t[0] in said_files]
    rel = {}
    for k in said.values(): rel[k] = rel.get(k, 0) + 1
    res.append({'id': r['id'], 'failed': len(failed), 'new_dead_suites': sorted(newdead), 'said': rel, 'failed_and_said': len(hit), 'failed_in_said_file': len(hit_file),
                'missed': sorted(set(t[0] for t in failed if t[0] not in said_files))[:5], 'said_sample': [list(k) for k in list(said)[:2]], 'failed_sample': [list(t) for t in list(failed)[:2]]})
    print(r['name'], res[-1]['failed'], rel, len(hit), len(hit_file), flush=True)
    json.dump(res, open(out, 'w'), indent=1)
json.dump(res, open(out, 'w'), indent=1)
