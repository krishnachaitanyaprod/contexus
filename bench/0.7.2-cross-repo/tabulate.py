import json, sys, collections, os
D = os.path.dirname(os.path.abspath(__file__))
m = json.load(open(f"{D}/blind-map.json"))
key = {str(q["id"]): q for q in json.load(open(f"{D}/../key-cross-repo.json"))}
files = ["grades-ntier.json", "grades-eshop-1.json", "grades-eshop-2.json"]
rows = []
for f in files:
    p = f"{D}/{f}"
    if not os.path.exists(p):
        print("missing", f); continue
    for e in json.load(open(p)):
        i = str(e["id"])
        g = {m[i][s]: e[s]["grade"] for s in ("A", "B")}
        rows.append((i, key[i]["kind"], g["tool"], g["source"]))
rows.sort()
tot = {"tool": collections.Counter(), "source": collections.Counter()}
bykind = collections.defaultdict(lambda: {"tool": collections.Counter(), "source": collections.Counter()})
print("id\tkind\ttool\tsource")
for i, k, t, s in rows:
    print(f"{i}\t{k}\t{t}\t{s}")
    tot["tool"][t] += 1; tot["source"][s] += 1
    bykind[k]["tool"][t] += 1; bykind[k]["source"][s] += 1
print()
for meth in ("tool", "source"):
    print(meth, dict(tot[meth]))
print()
for k, v in sorted(bykind.items()):
    print(k, "tool", dict(v["tool"]), "source", dict(v["source"]))
# tool calls per question from the logs
calls = collections.Counter(); chars = collections.Counter()
for setname in ("eshop", "ntier"):
    for line in open(f"{D}/calls-{setname}.tsv"):
        q, n, repo, cmd = line.rstrip("\n").split("\t", 3)
        calls[q] += 1; chars[q] += int(n)
print()
print("id\tcalls\treply_tokens(chars/4)")
for i, *_ in rows:
    print(f"{i}\t{calls[i]}\t{chars[i]//4}")
print("general(0)", calls["0"], chars["0"] // 4)
