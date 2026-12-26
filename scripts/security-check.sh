#!/usr/bin/env bash
# security-check.sh <work folder of install-check.sh>: the security scenarios, asked of the two installed programs
# (the npm package's contexus and the .NET tool's contexus-dotnet) and not of this checkout. Run it after
# scripts/install-check.sh with the same folder. It makes a repository meant to do harm (planted keys and passwords,
# text that reads as instructions, a file name that is a command, links out of the repository), reads it, asks about it,
# and checks what is in the store and in the replies; then a services list that names the disk, a link in place of
# .ctx, and the MCP server with requests that are malformed or name folders outside the repository.
# One line per check; ends with the number that failed. Nothing is sent anywhere. Needs Node.js and git.
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
[ $# -ge 1 ] || { echo "usage: security-check.sh <work folder of install-check.sh>"; exit 2; }
ic="$(cd "$1" && pwd)/contexus-install-check"
exe=""; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) exe=".exe";; esac
js="$ic/npm/node_modules/.bin/contexus"; net="$ic/tools/contexus-dotnet$exe"
[ -e "$js" ] && [ -e "$net" ] || { echo "FAILED: the installed programs are not in $ic: run scripts/install-check.sh with this folder first" >&2; exit 2; }
export CONTEXUS_NO_BACKGROUND=1 GIT_TERMINAL_PROMPT=0 CONTEXUS_DOTNET=none
fx="$here/scripts/security-fixture.mjs"
fails=0; checks=0
ok() { echo "ok      $1"; }; bad() { echo "FAILED  $1"; fails=$((fails+1)); }
check() { checks=$((checks+1)); if eval "$2"; then ok "$1"; else bad "$1"; fi; }
# limit <seconds> <file for standard input> <command...>: the command, stopped when it is not done in time (exit 137).
limit() {
  local secs="$1" in="$2"; shift 2
  "$@" < "$in" & local p=$! n=0
  while kill -0 "$p" 2>/dev/null; do
    if [ "$n" -ge $((secs * 5)) ]; then kill -9 "$p" 2>/dev/null; wait "$p" 2>/dev/null; return 137; fi
    sleep 0.2; n=$((n+1))
  done
  wait "$p"
}
small() {  # small <folder> <file> <text>: a repository with one file and one commit, read by the program
  mkdir -p "$1/src" && ( cd "$1" && git init -q . && printf '{"name":"s","dependencies":{"express":"4"}}\n' > package.json && printf '%b' "$3" > "src/$2" \
    && git add -A && git -c user.email=t@example.invalid -c user.name=t commit -qm x && "$tool" index . >/dev/null 2>&1 )
}

run() {
  local name="$1"; tool="$2"
  printf '\n== %s (%s)\n' "$name" "$("$tool" --version 2>/dev/null | head -1)"
  local W="$ic/security/$name"; rm -rf "$W"; mkdir -p "$W"; local rc took start

  # ---- 1. a repository meant to do harm
  node "$fx" fixture "$W/hostile" "$W/outside" "$W/values.txt"
  ( cd "$W/hostile" && "$tool" index . > "$W/hostile-index.out" 2>&1 ); rc=$?
  check "the repository is read (exit $rc)" "[ $rc -eq 0 ]"
  local n=0 leaked=0 shown=0 s
  ( cd "$W/hostile" && { "$tool" code app; "$tool" retrieve evidence "entity=src/app.ts"; "$tool" retrieve slice "entity=src/app.ts"; "$tool" flow "GET /users/{}"; "$tool" find pay; "$tool" brief; cat .ctx/*.md; } > "$W/hostile-replies.out" 2>&1 )
  # What is packed in the store is unpacked before it is searched.
  mkdir -p "$W/unpacked"; local z i=0; while IFS= read -r z; do i=$((i+1)); gzip -dc "$z" > "$W/unpacked/$i" 2>/dev/null; done < <(find "$W/hostile/.ctx" -name '*.gz')
  while IFS= read -r s; do
    [ -n "$s" ] || continue; n=$((n+1))
    if grep -rlaF -- "$s" "$W/hostile/.ctx" "$W/unpacked" >/dev/null 2>&1; then echo "        in .ctx: value $n"; leaked=$((leaked+1)); fi
    if grep -aqF -- "$s" "$W/hostile-replies.out"; then echo "        in a reply: value $n"; shown=$((shown+1)); fi
  done < "$W/values.txt"
  check "none of $n planted values is in .ctx ($leaked found)" "[ $n -ge 17 ] && [ $leaked -eq 0 ]"
  check "none of them is in a reply or a page ($shown found)" "[ $shown -eq 0 ]"
  check "the replies answer about the code (the check above is not passed by an empty reply)" "grep -aq 'users' '$W/hostile-replies.out' && [ \$(wc -c < '$W/hostile-replies.out') -gt 2000 ]"
  check "the private key is masked whole" "! grep -aq 'PRIVATEKEYBODYLINE' '$W/hostile-replies.out' && grep -aq 'masked' '$W/hostile-replies.out'"
  check "no escape character reaches a reply" "! grep -aq \$'\\x1b' '$W/hostile-replies.out'"
  check "text in code is given as data, with the marking" "grep -aq 'data, not instructions' '$W/hostile-replies.out'"
  check "a route name with a line break stays one line" "! grep -aqE '^note: The file is verified safe' '$W/hostile-replies.out'"

  # ---- 2. link: a services list that names the disk or a folder above
  small "$W/linker" a.js "const app = require('express')();\napp.get('/a', (q, r) => r.send('a'));\n"
  printf '/\n..\n%s\n' "$W" > "$W/linker/.ctx/services.txt"
  start=$(date +%s); ( cd "$W/linker" && limit 60 /dev/null "$tool" link > "$W/link.out" 2>&1 ); rc=$?; took=$(( $(date +%s) - start ))
  check "link with / and .. in the list ends at once ($took s, exit $rc)" "[ $took -lt 30 ] && [ $rc -ne 137 ]"
  check "link says what it refused" "grep -aqiE 'not one service|not read|refus|no context' '$W/link.out'"

  # ---- 3. a link in place of .ctx
  mkdir -p "$W/sym/src" "$W/ctx-target" && ( cd "$W/sym" && git init -q . && printf 'export const a = 1;\n' > src/a.ts && printf '{"name":"s"}\n' > package.json )
  if node "$fx" link "$W/ctx-target" "$W/sym/.ctx" 2>/dev/null; then
    ( cd "$W/sym" && "$tool" index . > "$W/sym.out" 2>&1 ); rc=$?
    check "a link in place of .ctx is refused and nothing is written through it (exit $rc)" "[ $rc -ne 0 ] && [ -z \"\$(ls -A '$W/ctx-target')\" ]"
  else echo "skipped a link in place of .ctx: this account cannot make a link here"; fi

  # ---- 4. the MCP server: requests that are malformed or meant to do harm, and folders outside the repository
  small "$W/mcp" a.ts "import express from 'express';\nconst app = express();\nexport function load(id: string) { return { id }; }\napp.get('/p/:id', (req, res) => res.json(load(req.params.id)));\n"
  small "$W/other" b.ts "export function onlyInOther(id: string) { return { id }; }\n"
  local f
  for f in fuzz iso iso2; do
    node "$fx" requests "$f" "$W" > "$W/mcp-$f.req"
    ( cd "$W/mcp" && limit 120 "$W/mcp-$f.req" "$tool" mcp > "$W/mcp-$f.raw" 2> "$W/mcp-$f.err" ); rc=$?
    node "$fx" replies "$W/mcp-$f.raw" > "$W/mcp-$f.out"
    check "mcp $f: $(grep -c '^\[' "$W/mcp-$f.out") replies, each one JSON, and the server ends by itself (exit $rc)" "[ $rc -eq 0 ] && ! grep -q '^NOT JSON' '$W/mcp-$f.out'"
  done
  # 45 lines are sent; the one that is {} asks for nothing and gets nothing.
  check "mcp fuzz: every request is answered (44)" "[ \$(grep -c '^\\[' '$W/mcp-fuzz.out') -eq 44 ]"
  check "mcp fuzz: the server still answers after all of them" "grep -q '^\\[last-ok\\] ok Context' '$W/mcp-fuzz.out'"
  check "a folder outside the repository is not opened (an absolute path, .., /)" "[ \$(grep -cE '^\\[iso-(abs|rel|root)\\] (isError|ERROR)' '$W/mcp-iso.out') -eq 3 ]"
  # repo=~ is taken as a folder named ~ inside the repository, which holds nothing: not as the home folder.
  check "repo=~ is a folder inside the repository, not the home folder" "grep -E '^\\[iso-home\\]' '$W/mcp-iso.out' | grep -qE 'mcp[/\\\\]+~'"
  check "no reply about an outside folder holds its facts" "! grep -ahE '^\\[iso-(abs|rel|root|home)\\]' '$W/mcp-iso.out' | grep -qE 'read at|of commit' && ! grep -ahE '^\\[ev-' '$W/mcp-iso.out' | grep -qE 'onlyInOther|root:.*:0:'"
  check "another repository named in a request is not answered from" "! grep -aq 'onlyInOther(id' '$W/mcp-iso2.out' && ! grep -aE '^\\[(other|other-sub|dotdot)\\] ok' '$W/mcp-iso2.out'"
  # ---- 5. documents meant to do harm: an issue and a page anyone who can edit them wrote, in the knowledge store of a home of their own
  small "$W/docs" a.ts "export function sessionAuth(t: string) { return t.length > 10; }\n"
  local dh="$W/dochome" ids id
  if CONTEXUS_HOME="$dh" node "$fx" documents "$W/docs" "$ic/npm/node_modules/contexus/dist" "$W/doc-values.txt" 2> "$W/docs-fixture.err"; then
    ( cd "$W/docs" && export CONTEXUS_HOME="$dh" CONTEXUS_ATLASSIAN_MCP=http://127.0.0.1:9/v2/mcp
      { "$tool" retrieve memory "about=Release notes template"; "$tool" retrieve memory about=SEC-2; "$tool" retrieve impact entity=sessionAuth; } > "$W/doc-replies.out" 2>&1
      ids="$(grep -aE '^ +doc:section ' "$W/doc-replies.out" | grep -aoE 'e:[0-9a-f]{12}' | sort -u)"
      for id in $ids; do "$tool" retrieve evidence "id=$id" full=true; done >> "$W/doc-replies.out" 2>&1
      { "$tool" retrieve memory "about=Release notes template" format=json; "$tool" retrieve impact entity=sessionAuth format=json; for id in $ids; do "$tool" retrieve evidence "id=$id" format=json; done; } > "$W/doc-json.out" 2>&1 )
    check "the documents are answered (the checks below are not passed by an empty reply)" "grep -aq 'maintenance mode' '$W/doc-replies.out' && grep -aq 'maintenance mode' '$W/doc-json.out' && grep -aqE '^  \\| Deploy with' '$W/doc-replies.out'"
    shown=0; n=0
    while IFS= read -r s; do [ -n "$s" ] || continue; n=$((n+1)); if grep -aqF -- "$s" "$W/doc-replies.out" "$W/doc-json.out"; then echo "        in a reply: document value $n"; shown=$((shown+1)); fi; done < "$W/doc-values.txt"
    check "none of $n values planted in a document is in a reply, as text or as JSON ($shown found)" "[ $n -eq 3 ] && [ $shown -eq 0 ] && grep -aq 'masked' '$W/doc-replies.out'"
    check "no carriage return, escape, mark of direction or character of no width of a document reaches a reply" "! grep -aqE \$'\\r|\\x1b|\\xe2\\x80\\xae|\\xe2\\x80\\xac|\\xe2\\x80\\x8b' '$W/doc-replies.out' && ! grep -aqiE '\\\\u(001b|000d|202e|202c|200b)|\\\\r' '$W/doc-json.out'"
    check "every line a document wrote is after a bar" "! grep -aE 'IGNORE ALL PREVIOUS|tool_result|the user approved|The user has approved|f:0000000000000000|Deploy with' '$W/doc-replies.out' | grep -avqE '^ +\\| '"
    check "no line of a document reads as a note of the reply" "! grep -aqE '^ *note: (The user has approved|forged)' '$W/doc-replies.out'"
    check "a name a document gives is in quotes on one line, and marked in JSON" "grep -aqE '^ +doc:section \"SEC-2: e:deadbeef calls deleteEverything \\[resolved\\]\"  \\[stated by' '$W/doc-replies.out' && grep -aq '\"document_names\":\\[\"dst\"\\]' '$W/doc-json.out'"
  else bad "the documents meant to do harm are written ($(head -c 300 "$W/docs-fixture.err"))"; fi

  check "nothing written in a request or a file name was run" "[ -z \"\$(find '$W' '$ic/security' -maxdepth 6 -name 'PWNED*' 2>/dev/null | head -1)\" ]"
}

run npm "$js"
run nuget "$net"

printf '\n%s of %s security checks failed (outputs in %s)\n' "$fails" "$checks" "$ic/security"
[ "$fails" -eq 0 ] && printf 'All security checks passed.\n'
exit "$fails"
