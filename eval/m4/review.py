#!/usr/bin/env python3
"""review.py <repo copy> <n> <out.json> [nuget cache]
For the last n changes on the main line that touch code: put the copy at the change, read it, and ask for the
review context against the commit before (compare from=, context diff=). Nothing of the project is built or run.
Set beside what the change itself touched: its code files, and the test files its author edited with it."""
import json, os, re, subprocess, sys, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

repo, n, out = os.path.abspath(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
ENV = dict(os.environ, CONTEXUS_NO_BACKGROUND='1')
if len(sys.argv) > 4: ENV['NUGET_PACKAGES'] = sys.argv[4]
ENV.setdefault('CONTEXUS_DOTNET', os.path.join(ROOT, 'src/Ctx/bin/Release/net8.0/Ctx.dll'))
CTX = ['node', os.path.join(ROOT, 'js/bin/contexus.js')]
CODE = re.compile(r'\.(cs|ts|tsx|js|jsx|mjs|cjs)$')
TEST = re.compile(r'(^|/)(tests?|__tests__|e2e)/|\.(spec|test)\.[jt]sx?$|Tests?\.cs$|(^|/)[^/]*Tests?[^/]*/', re.I)

def git(*a): return subprocess.run(['git', '-C', repo] + list(a), capture_output=True, text=True).stdout
def ctx(*a):
    t = time.time(); p = subprocess.run(CTX + list(a), cwd=repo, env=ENV, capture_output=True, text=True)
    return p.stdout, round(time.time() - t, 1), p.returncode
def js(s):
    try: return json.loads(s)
    except Exception: return {}

start = git('rev-parse', 'HEAD').strip()
rows = []
try:
    for line in git('log', '--first-parent', '--format=%H %P', '-n', '300').split('\n'):
        if len(rows) >= n or not line.strip(): break
        sha, *parents = line.split()
        if not parents: continue
        parent = parents[0]
        st = [l.split('\t') for l in git('diff', '--name-status', '--no-renames', parent, sha).split('\n') if l]
        code = [(s, p) for s, p in st if CODE.search(p) and not re.search(r'(^|/)(node_modules|bin|obj|dist|Migrations)/', p)]
        src = [p for s, p in code if not TEST.search(p) and s != 'D']
        tests_edited = [p for s, p in code if TEST.search(p) and s == 'M']
        tests_added = [p for s, p in code if TEST.search(p) and s == 'A']
        if not src or len(code) > 30: continue
        git('checkout', '-q', '--detach', sha)
        _, t_index, rc = ctx('index', '.')
        if rc != 0: continue
        cmp_s, t_cmp, _ = ctx('retrieve', 'compare', 'from=' + parent, 'format=json')
        cmp_ = js(cmp_s)
        dflt_s, t_ctx, _ = ctx('retrieve', 'context', 'diff=' + parent, 'format=json')
        dflt = js(dflt_s)
        text, _, _ = ctx('retrieve', 'context', 'diff=' + parent)
        full = js(ctx('retrieve', 'context', 'diff=' + parent, 'budget=200000', 'format=json')[0])
        cited = {i.get('file') for i in full.get('items', []) if i.get('file')}
        cmp_files = set()
        for c in cmp_.get('changes', []) if isinstance(cmp_.get('changes'), list) else []:
            for k in ('before', 'after'):
                if isinstance(c.get(k), dict) and c[k].get('file'): cmp_files.add(c[k]['file'])
        tests_full = [i for i in full.get('items', []) if i.get('section') == 'tests']
        test_files = {i.get('file') for i in tests_full}
        rel = {}
        for i in tests_full: rel[i.get('relationship')] = rel.get(i.get('relationship'), 0) + 1
        notes = dflt.get('notes', [])
        rows.append({
            'sha': sha[:10], 'subject': git('log', '-1', '--format=%s', sha).strip()[:70],
            'src_changed': len(src), 'src_in_compare': len([p for p in src if p in cmp_files]), 'src_in_context': len([p for p in src if p in cited]),
            'tests_edited': len(tests_edited), 'tests_edited_listed': len([p for p in tests_edited if p in test_files]),
            'tests_added': len(tests_added), 'tests_added_listed': len([p for p in tests_added if p in test_files]),
            'edited_not_listed': [p for p in tests_edited if p not in test_files][:6],
            'tests_related': rel, 'tests_total': (full.get('totals') or {}).get('tests', 0),
            'tests_shown_default': len([i for i in dflt.get('items', []) if i.get('section') == 'tests']),
            'tests_cut_default': (dflt.get('not_shown') or {}).get('tests', 0),
            'notes': len(notes), 'no_test_notes': len([x for x in notes if x.startswith('No test in the store')]),
            'not_placed': next((x[:60] for x in notes if 'could not be placed' in x), None),
            'reply_chars_default': len(text), 'compare_totals': {k: sum(v[x] for x in ('added', 'removed', 'changed')) for k, v in (cmp_.get('totals') or {}).items()},
            'seconds': {'index': t_index, 'compare': t_cmp, 'context': t_ctx}})
        print(rows[-1]['sha'], rows[-1]['subject'], rows[-1]['seconds'], flush=True)
        json.dump(rows, open(out, 'w'), indent=1)
finally:
    git('checkout', '-q', start)
json.dump(rows, open(out, 'w'), indent=1)
