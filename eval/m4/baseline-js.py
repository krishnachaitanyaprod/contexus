#!/usr/bin/env python3
"""baseline-js.py <run-copy> <times> <out.json>: run docmost's server tests (jest) unchanged several times in the isolated
machine, and say which tests give the same result every time. A mutation result means something only for those."""
import json, os, re, subprocess, sys
run, times, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
# Another repository than docmost: MUT_JS_DIR (the folder the tests are run from, in the repository), MUT_JS_CMD (the
# command, writing jest's or vitest's JSON to /work/.jest.json), MUT_JS_MOUNTS (a file of docker mounts, or empty),
# MUT_JS_SOURCE (SQL: which files' functions are made to throw), MUT_JS_LIMIT (docker memory).
DIR = os.environ.get('MUT_JS_DIR', 'apps/server')
CMD = os.environ.get('MUT_JS_CMD', 'node_modules/.bin/jest --json --outputFile=/work/.jest.json --silent')
_m = os.environ.get('MUT_JS_MOUNTS', os.path.expanduser('~/Downloads/contexus-m1/isolated/w/audit/dm-mounts.txt'))
MOUNTS = [x for x in open(_m).read().split('\n') if x] if _m else []
SOURCE = os.environ.get('MUT_JS_SOURCE', "file like 'apps/server/src/%' and file not like '%.spec.ts' and file not like '%/migrations/%'")
EXTRA = sys.argv[4:]  # more arguments for jest, e.g. --runInBand
def norm(s): return re.sub(r'\s+', ' ', s.replace(' > ', ' ')).strip()
def tests():
    j = run + '/.jest.json'
    if os.path.exists(j): os.remove(j)
    p = subprocess.run(['docker', '--context', 'colima-ctxiso', 'run', '--rm', '--network=none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '5g',
        '-v', run + ':/work'] + MOUNTS + ['-e', 'HOME=/tmp', '-e', 'CI=1', '-e', 'NO_COLOR=1', '-w', '/work/' + DIR, 'node:25', 'sh', '-c',
        CMD + ' ' + ' '.join(EXTRA) + ' >/dev/null 2>&1'], capture_output=True, text=True)
    r = json.load(open(j)); res, dead = {}, {}
    for s in r['testResults']:
        f = s['name'].replace('/work/', '')
        if not s['assertionResults'] and s['status'] == 'failed': dead[f] = (s.get('message') or '')[:600]
        for a in s['assertionResults']: res[f + ' :: ' + norm(a['fullName'])] = a['status']
    return res, dead
runs = []
for i in range(times):
    res, dead = tests()
    runs.append({'results': res, 'dead': dead})
    print('run', i + 1, 'passed', sum(v == 'passed' for v in res.values()), 'failed', sum(v == 'failed' for v in res.values()), 'suites that did not run', len(dead), flush=True)
names = set().union(*[r['results'].keys() for r in runs])
stable = sorted(n for n in names if all(r['results'].get(n) == 'passed' for r in runs))
unstable = sorted(n for n in names if len({r['results'].get(n) for r in runs}) > 1)
json.dump({'times': times, 'jest_arguments': EXTRA, 'passed_every_time': len(stable), 'differs_between_runs': len(unstable), 'differs_sample': unstable[:20],
           'suites_that_did_not_run': [{f: m for f, m in r['dead'].items()} for r in runs], 'stable': stable}, open(out, 'w'), indent=1)
print('passed every time', len(stable), 'differs between runs', len(unstable))
