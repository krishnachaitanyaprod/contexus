#!/usr/bin/env python3
"""dependents.py <store.db>: for each file read, how many files have a fact that leads into it, directly and through others."""
import sqlite3,sys,collections,statistics
db=sqlite3.connect(sys.argv[1])
f=dict(db.execute("select id,file from entities where file is not null"))
files=[r[0] for r in db.execute("select path from files")]
# file A depends on file B: any source fact from something in A to something in B (imports, calls, creates, inherits, ...)
rev=collections.defaultdict(set); imp=collections.defaultdict(set)
for s,d,rel,ev in db.execute("select src,dst,rel,evidence_file from edges where origin is null or origin<>'derived'"):
    a=ev or f.get(s); b=f.get(d)
    if a and b and a!=b:
        rev[b].add(a)
        if rel=='imports': imp[b].add(a)
def closure(g,x):
    seen={x};st=[x]
    while st:
        for y in g.get(st.pop(),()):
            if y not in seen: seen.add(y);st.append(y)
    return len(seen)
for name,g in (('imports only',imp),('any fact',rev)):
    c=sorted(closure(g,x) for x in files); n=len(c)
    print(name,'files',n,'median',c[n//2],'mean',round(statistics.mean(c)),'p75',c[3*n//4],'p90',c[9*n//10],'max',c[-1],'alone',sum(1 for v in c if v==1), 'over half',sum(1 for v in c if v>n/2))
    d=sorted(len(g.get(x,()))+1 for x in files); print('  direct only: median',d[n//2],'mean',round(statistics.mean(d),1),'p90',d[9*n//10],'max',d[-1])
