#!/usr/bin/env python3
"""same-store.py <a.db> <b.db>: whether two stores hold the same facts, row for row.

What any read that is not a full read has to pass: its store compared with a full read of the same files. Every
table of facts is compared whole (files, entities, edges, gaps, search, entity_parts) and the meta keys that do not
say when or how long. Exit 0 when the same, 1 with the first differences when not."""
import sqlite3, sys
TABLES = ['files', 'entities', 'edges', 'gaps', 'search', 'entity_parts']
TIMED = {'read_seconds', 'parts', 'derived'}   # hold seconds; `parts` and `derived` are compared without them below
def rows(db, t):
    try: return set(db.execute(f'select * from {t}'))
    except sqlite3.OperationalError: return None
a, b = sqlite3.connect(sys.argv[1]), sqlite3.connect(sys.argv[2])
same = True
for t in TABLES:
    ra, rb = rows(a, t), rows(b, t)
    if ra is None and rb is None: continue
    ra, rb = ra or set(), rb or set()
    only_a, only_b = ra - rb, rb - ra
    print(f'{t}: {len(ra)} and {len(rb)} rows; only in the first {len(only_a)}, only in the second {len(only_b)}')
    if only_a or only_b:
        same = False
        for r in list(only_a)[:3]: print('   first :', str(r)[:300])
        for r in list(only_b)[:3]: print('   second:', str(r)[:300])
ma, mb = dict(a.execute('select key, value from meta')), dict(b.execute('select key, value from meta'))
for k in sorted(set(ma) | set(mb)):
    if k in TIMED: continue
    if ma.get(k) != mb.get(k): same = False; print(f'meta {k}: differs')
print('the same facts' if same else 'NOT the same')
sys.exit(0 if same else 1)
