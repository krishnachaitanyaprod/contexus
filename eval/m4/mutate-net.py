#!/usr/bin/env python3
"""mutate-net.py <read-copy> <run-copy> <n> <out.json>
For n methods of the non-test code, chosen by the order of sha1(id) (not by hand): make the method throw, run the
project's tests in the isolated machine, and set the tests that fail beside the tests Contexus relates to it."""
import hashlib, json, os, re, subprocess, sys, glob, xml.etree.ElementTree as ET
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

read, run, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
ENV = dict(os.environ, CONTEXUS_NO_BACKGROUND='1', CONTEXUS_DOTNET=os.path.join(ROOT, 'src/Ctx/bin/Release/net8.0/Ctx.dll'))
CTX = ['node', os.path.join(ROOT, 'js/bin/contexus.js')]
# The package folder the run copy was restored against, and where the container sees it (another repository: set both).
NUGET = os.path.expanduser(os.environ.get('MUT_NUGET', '~/Downloads/contexus-m1/isolated/.nuget'))
NUGET_AT = os.environ.get('MUT_NUGET_AT', '/nuget')
SOURCE = os.environ.get('MUT_SOURCE_LIKE', 'src/%')
TEST = os.environ.get('MUT_TEST', 'dotnet test -p:NuGetAudit=false')

def ctx(*a):
    return subprocess.run(CTX + list(a), cwd=read, env=ENV, capture_output=True, text=True).stdout

rows = json.loads(ctx('sql', "select id,name,file,line_start,line_end from entities where kind='method' and file like '" + SOURCE + "' and line_end>line_start", '--json'))
rows = rows if isinstance(rows, list) else rows.get('rows', rows)
rows.sort(key=lambda r: hashlib.sha1(r['id'].encode()).hexdigest())
# A held-out sample: the methods after the first MUT_FROM of that order (the ones an earlier run took).
rows = rows[int(os.environ.get('MUT_FROM', '0')):]

def mutate(path, a, b):
    lines = open(path).read().split('\n')
    body = lines[a - 1:b]
    throw = '#pragma warning disable\nthrow new System.InvalidOperationException("mutant");'
    for i, l in enumerate(body):
        if '=>' in l and not any('{' in x for x in body[:i + 1]):
            head = l[:l.index('=>') + 2]
            return '\n'.join(lines[:a - 1 + i] + [head + ' throw new System.InvalidOperationException("mutant");'] + lines[b:])
        if l.strip() == '{':
            return '\n'.join(lines[:a + i] + [throw] + lines[a + i:])
    return None

def tests():
    for f in glob.glob(run + '/.tr/*.trx'): os.remove(f)
    p = subprocess.run(['docker', '--context', 'colima-ctxiso', 'run', '--rm', '--network=none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--memory', '5g', '-v', run + ':/work', '-v', NUGET + ':' + NUGET_AT + (':ro' if 'MUT_NUGET' in os.environ else ''), '-e', 'NUGET_PACKAGES=' + NUGET_AT, '-e', 'DOTNET_CLI_TELEMETRY_OPTOUT=1', '-e', 'DOTNET_NOLOGO=1',
        '-e', 'HOME=/tmp', '-w', '/work', 'mcr.microsoft.com/dotnet/sdk:8.0', 'sh', '-c',
        TEST + ' --logger "trx;LogFilePrefix=r" --results-directory /work/.tr 2>&1'], capture_output=True, text=True)
    if re.search(r'error CS|Build FAILED', p.stdout): return None, re.findall(r'error CS\d+[^\[]*', p.stdout)[:1]
    failed, total = set(), 0
    for f in glob.glob(run + '/.tr/*.trx'):
        for e in ET.parse(f).getroot().iter('{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}UnitTestResult'):
            total += 1
            if e.get('outcome') == 'Failed': failed.add(re.sub(r'\(.*$', '', e.get('testName')))
    return failed, total

res = []
for r in rows:
    if len([x for x in res if 'failed' in x]) >= n: break
    path = os.path.join(run, r['file'])
    if not os.path.exists(path): continue
    new = mutate(path, r['line_start'], r['line_end'])
    if new is None: res.append({'id': r['id'], 'skipped': 'no body found'}); continue
    reply = json.loads(ctx('retrieve', 'impact', 'entity=' + r['id'], 'budget=20000', 'format=json') or '{}')
    said = {}
    for i in reply.get('items', []):
        if i.get('relationship') and i.get('src'): said.setdefault(i['src'], i['relationship'] + ('/' + i['certainty'] if i.get('certainty') else ''))
    old = open(path).read()
    open(path, 'w').write(new)
    try: failed, total = tests()
    finally: open(path, 'w').write(old)
    if failed is None: res.append({'id': r['id'], 'skipped': 'mutant does not compile', 'why': total}); continue
    hit = sorted(t for t in failed if t in said)
    kinds = {}
    for t, k in said.items():
        c = kinds.setdefault(k, {'said': 0, 'failed': 0})
        c['said'] += 1; c['failed'] += t in failed
    row = {'id': r['id'], 'file': r['file'], 'line': r['line_start'], 'ran': total, 'failed': sorted(failed), 'said': said,
           'failed_and_said': len(hit), 'failed_not_said': sorted(failed - set(said)), 'said_not_failed': sorted(set(said) - failed),
           'by_kind': kinds, 'candidates': bool(reply.get('candidates')), 'not_shown': reply.get('not_shown')}
    res.append(row)
    print(r['name'], 'failed', len(failed), 'said', len(said), 'both', len(hit), flush=True)
    json.dump(res, open(out, 'w'), indent=1)
json.dump(res, open(out, 'w'), indent=1)
