#!/usr/bin/env python3
"""mutate-js.py <read-copy> <run-copy> <n> <out.json>: as mutate-net.py, for docmost's server (jest), in the isolated machine."""
import hashlib, json, os, re, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
read, run, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
ENV = dict(os.environ, CONTEXUS_NO_BACKGROUND='1', CONTEXUS_DOTNET='none')
CTX = ['node', os.path.join(ROOT, 'js/bin/contexus.js')]
# Another repository than docmost: MUT_JS_DIR (the folder the tests are run from, in the repository), MUT_JS_CMD (the
# command, writing jest's or vitest's JSON to /work/.jest.json), MUT_JS_MOUNTS (a file of docker mounts, or empty),
# MUT_JS_SOURCE (SQL: which files' functions are made to throw), MUT_JS_LIMIT (docker memory).
DIR = os.environ.get('MUT_JS_DIR', 'apps/server')
CMD = os.environ.get('MUT_JS_CMD', 'node_modules/.bin/jest --json --outputFile=/work/.jest.json --silent')
_m = os.environ.get('MUT_JS_MOUNTS', os.path.expanduser('~/Downloads/contexus-m1/isolated/w/audit/dm-mounts.txt'))
MOUNTS = [x for x in open(_m).read().split('\n') if x] if _m else []
SOURCE = os.environ.get('MUT_JS_SOURCE', "file like 'apps/server/src/%' and file not like '%.spec.ts' and file not like '%/migrations/%'")
def ctx(*a): return subprocess.run(CTX + list(a), cwd=read, env=ENV, capture_output=True, text=True).stdout
def norm(s): return re.sub(r'\s+', ' ', s.replace(' > ', ' ')).strip()
def tests():
    j = run + '/.jest.json'
    if os.path.exists(j): os.remove(j)
    subprocess.run(['docker', '--context', 'colima-ctxiso', 'run', '--rm', '--network=none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '5g',
        '-v', run + ':/work'] + MOUNTS + ['-e', 'HOME=/tmp', '-e', 'CI=1', '-e', 'NO_COLOR=1', '-w', '/work/' + DIR, 'node:25', 'sh', '-c',
        CMD + ' >/dev/null 2>&1'], capture_output=True, text=True)
    r = json.load(open(j)); ok, bad, dead = set(), set(), set()
    for s in r['testResults']:
        f = s['name'].replace('/work/', '')
        if not s['assertionResults'] and s['status'] == 'failed': dead.add(f)
        for a in s['assertionResults']:
            (ok if a['status'] == 'passed' else bad if a['status'] == 'failed' else set()).add((f, norm(a['fullName'])))
    return ok, bad, dead
base_ok, _, base_dead = tests()
# Only tests that pass every time the unchanged code is run count (baseline-js.py): a test that fails by itself now and then says nothing.
if len(sys.argv) > 5:
    stable = {tuple(x.split(' :: ', 1)) for x in json.load(open(sys.argv[5]))['stable']}
    base_ok = {t for t in base_ok if t in stable}
print('baseline passing', len(base_ok), 'suites that do not run', len(base_dead), flush=True)
rows = json.loads(ctx('sql', "select id,name,file,line_start,line_end from entities where kind in ('method','function') and " + SOURCE + " and line_end>line_start+1", '--json'))
rows.sort(key=lambda r: hashlib.sha1(r['id'].encode()).hexdigest())
case_files = {}
for c in json.loads(ctx('sql', "select name, file from entities where attrs like '%\"test_case\":true%'", '--json')): case_files.setdefault(c['name'], []).append(c['file'])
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
            # The file the test case is in: the fact's own line may be in a helper or a set-up file.
            homes = case_files.get(i['src'], [])
            src_file = i.get('file') if i.get('file') in homes or not homes else homes[0] if len(homes) == 1 else i.get('file')
            said_files.add(src_file)
            if i.get('section') == 'tests' and m: said.setdefault((src_file, norm(m.group(1))), i['relationship'] + ('/' + i['certainty'] if i.get('certainty') else ''))
    old = '\n'.join(lines)
    open(path, 'w').write('\n'.join(lines[:at + 1] + ['throw new Error("mutant");'] + lines[at + 1:]))
    try: ok, bad, dead = tests()
    finally: open(path, 'w').write(old)
    newdead = dead - base_dead
    # A suite that did not compile this time was not run: its tests are not counted as failing (docmost's suites that
    # import the package that is not built compile in one run and not in the next).
    failed = {t for t in (base_ok - ok) if t[0] not in dead}
    # Only a test that runs and passes unchanged can be seen to fail: the others said are counted apart.
    not_runnable = {t: k for t, k in said.items() if t not in base_ok or t[0] in dead}
    said = {t: k for t, k in said.items() if t not in not_runnable}
    hit = [t for t in failed if t in said]; hit_file = [t for t in failed if t[0] in said_files]
    rel = {}
    for k in said.values(): rel[k] = rel.get(k, 0) + 1
    kinds = {}
    for t, k in said.items():
        c = kinds.setdefault(k, {'said': 0, 'failed': 0}); c['said'] += 1; c['failed'] += t in failed
    res.append({'id': r['id'], 'failed': len(failed), 'by_kind': kinds, 'said_cases': len(said), 'said_that_do_not_run_or_are_not_stable': len(not_runnable), 'suites_not_run_this_time': len(dead), 'said_and_failed': sum(t in failed for t in said), 'tests_that_pass_unchanged': len(base_ok), 'new_dead_suites': sorted(newdead), 'said': rel, 'failed_and_said': len(hit), 'failed_in_said_file': len(hit_file),
                'missed': sorted(set(t[0] for t in failed if t[0] not in said_files))[:5], 'said_sample': [list(k) for k in list(said)[:2]], 'failed_sample': [list(t) for t in list(failed)[:2]]})
    print(r['name'], res[-1]['failed'], rel, len(hit), len(hit_file), flush=True)
    json.dump(res, open(out, 'w'), indent=1)
json.dump(res, open(out, 'w'), indent=1)
