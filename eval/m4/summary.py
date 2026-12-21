#!/usr/bin/env python3
"""summary.py <mutation-net.json>...: recall (failing tests that were related), relevance (related tests that failed) and
unrelated results (related tests that did not fail), in all and by kind of relationship. Only test cases are counted:
test code that is not a test case (a helper) is given apart."""
import json, sys
for path in sys.argv[1:]:
    rows = [r for r in json.load(open(path)) if 'failed' in r]
    ran = max((r['ran'] for r in rows), default=0)
    print(path, '-', len(rows), 'methods made to throw,', ran, 'tests run each time')
    def line(label, rows):
        failed = sum(len(r['failed']) for r in rows)
        cases = [(r, t, k) for r in rows for t, k in r['said'].items() if '/' in k or k == 'inferred']
        said = len(cases); both = sum(t in r['failed'] for r, t, k in cases)
        helpers = sum(1 for r in rows for t, k in r['said'].items() if '/' not in k and k != 'inferred')
        print(f"  {label}: methods {len(rows)}, failing tests {failed}, related {said}, both {both}; recall {both / failed:.0%}" if failed else f"  {label}: methods {len(rows)}, failing tests 0, related {said}",
              f"relevance {both / said:.0%}, unrelated {said - both}" if said else 'relevance n/a', f"(test code that is not a test case, listed: {helpers})")
        kinds = {}
        for r, t, k in cases:
            c = kinds.setdefault(k, [0, 0]); c[0] += 1; c[1] += t in r['failed']
        for k in sorted(kinds): print(f"      {k}: related {kinds[k][0]}, failed {kinds[k][1]} ({kinds[k][1] / kinds[k][0]:.0%})")
    line('all', rows)
    whole = [r for r in rows if ran and len(r["failed"]) >= 0.5 * ran]
    line('without methods that fail most of the suite', [r for r in rows if r not in whole])
    none = [r for r in rows if not r['failed']]
    print('  methods with no failing test:', len(none), '; of them with tests related:', sum(1 for r in none if any('/' in k for k in r['said'].values())), ', tests related to them:', sum(sum('/' in k for k in r['said'].values()) for r in none))
    print('  methods with failing tests:', len(rows) - len(none), '; all of them related:', sum(1 for r in rows if r['failed'] and not r['failed_not_said']), '; none related:', sum(1 for r in rows if r['failed'] and r['failed_and_said'] == 0))
    for r in rows: print('     ', r['id'].split('/')[-1][:95], 'failed', len(r['failed']), 'related', len(r['said']), 'both', r['failed_and_said'])
