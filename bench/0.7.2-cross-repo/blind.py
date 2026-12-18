#!/usr/bin/env python3
"""Pair the tool's and the source reader's answers as A and B, at random per question, for blind grading.
The graders get the question, the key and the two answer texts only; which is which stays in blind-map.json."""
import json, secrets, sys, os

S = "/private/tmp/claude-501/s/380637835605/scratchpad"
key = {q["id"]: q for q in json.load(open(f"{S}/key-cross-repo.json"))}
mp = f"{S}/run072x/blind-map.json"
mapping = {int(k): v for k, v in json.load(open(mp)).items()} if os.path.exists(mp) else {}
for name in sys.argv[1:]:
    tool = {a["id"]: a["answer"] for a in json.load(open(f"{S}/run072x/answers-tool-{name}.json"))}
    src = {a["id"]: a["answer"] for a in json.load(open(f"{S}/run072x/answers-source-{name}.json"))}
    qs = [q for q in json.load(open(f"{S}/run072x/questions-{name}.json"))]
    out = []
    for q in qs:
        i = q["id"]
        k = key[i]
        tool_is_a = secrets.randbelow(2) == 0
        a, b = (tool.get(i, ""), src.get(i, "")) if tool_is_a else (src.get(i, ""), tool.get(i, ""))
        mapping[i] = {"A": "tool" if tool_is_a else "source", "B": "source" if tool_is_a else "tool"}
        out.append({"id": i, "asked_from": q["asked_from"], "question": q["question"],
                    "key": {"answer": k["answer"], "must_name": k["must_name"], "evidence": k["evidence"]},
                    "A": a or "(no answer)", "B": b or "(no answer)"})
    json.dump(out, open(f"{S}/grade072x/input-{name}.json", "w"), indent=1)
    print(name, len(out), "questions;", sum(1 for q in out if q["A"] == "(no answer)" or q["B"] == "(no answer)"), "with an answer missing")
json.dump(mapping, open(mp, "w"), indent=1)
print("tool is A in", sum(1 for m in mapping.values() if m["A"] == "tool"), "of", len(mapping))
