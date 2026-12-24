#!/usr/bin/env bash
# install-check.sh [work folder]: the two packages as people get them. Packs both from this checkout, installs each
# alone and both together into a folder of their own (nothing global is touched), and asks each for a read of a small
# repository with C# and TypeScript. With OLD_NUPKG=<folder holding an earlier Contexus.*.nupkg> it also checks an
# upgrade: a store written by the earlier version is read again by this one, and says so; with OLD_NPM=<version, or the
# path of an earlier contexus-<version>.tgz> the same for the npm package, upgraded in place. It also installs both for the whole
# account (-g) under a home folder of its own, and checks that contexus finds the .NET reader there by itself.
# Needs Node.js, npm and the .NET SDK. Nothing is published and nothing but the package feeds is contacted.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
work="${1:-$(mktemp -d)}"; mkdir -p "$work"; work="$(cd "$work" && pwd)"
# Everything is made in a folder of this script's own inside it, emptied first: an install left by an earlier run is never the one checked.
work="$work/contexus-install-check"; rm -rf "$work"; mkdir -p "$work"
export CONTEXUS_NO_BACKGROUND=1 GIT_TERMINAL_PROMPT=0
say() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAILED: %s\n' "$1" >&2; exit 1; }
has() { grep -Eq -- "$2" <<<"$1" || { printf '%s\n' "$1" | tail -20 >&2; fail "$3"; }; }
exe=""; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) exe=".exe";; esac
# The .nupkg is a zip: unzip where there is one, else Python (Git Bash on Windows has no unzip).
if command -v unzip >/dev/null; then
  zipls() { unzip -Z1 "$1"; }
  zipx() { local z="$1" d="$2"; shift 2; unzip -q -o "$z" "$@" -d "$d"; }
else
  py="$(for p in python3 python; do "$p" -c 'import zipfile' >/dev/null 2>&1 && { echo "$p"; break; }; done)"
  [ -n "$py" ] || { echo 'FAILED: neither unzip nor Python is here to look inside the .nupkg' >&2; exit 1; }
  zipls() { "$py" -c 'import sys, zipfile; print("\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))' "$1"; }
  zipx() { "$py" -c 'import sys, zipfile, fnmatch; z = zipfile.ZipFile(sys.argv[1]); [z.extract(n, sys.argv[2]) for n in z.namelist() if any(fnmatch.fnmatch(n, p) for p in sys.argv[3:])]' "$@"; }
fi

say "pack"
(cd "$here/js" && npm ci --silent && npm run build --silent && npm pack --silent --pack-destination "$work" >/dev/null)
dotnet pack "$here/src/Ctx" -c Release -o "$work/out" --nologo -v q >/dev/null
version="$(node -p "require('$here/js/package.json').version" 2>/dev/null || node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version)" "$here/js/package.json")"
tgz="$(ls "$work"/contexus-*.tgz | head -1)"
[ -f "$work/out/Contexus.$version.nupkg" ] || fail "the two packages are not the same version ($version on npm; $(ls "$work/out"))"
echo "contexus $version: $(basename "$tgz"), Contexus.$version.nupkg"

say "what is in the packages"
tar -tzf "$tgz" | sed 's#^package/##' | sort > "$work/npm-files.txt"
zipls "$work/out/Contexus.$version.nupkg" | tr -d '\r' | sort > "$work/nupkg-files.txt"
for f in npm-files.txt nupkg-files.txt; do
  # Only what runs and its notices: no tests, evaluations, sandbox, sources of the reader, or anything from a home folder.
  bad="$(grep -Ei '(^|/)(test|tests|eval|bench|sandbox|fixtures|scripts|\.ctx|\.git|node_modules/\.bin)(/|$)|\.test\.|\.tsbuildinfo$|(^|/)src/.*\.ts$|(^|/)Ctx\.pdb$|/Users/|/home/' "$work/$f" || true)"
  [ -z "$bad" ] || { printf '%s\n' "$bad" | head -10 >&2; fail "$f holds files that do not belong in the package"; }
done
for need in LICENSE NOTICE README.md package.json bin/contexus.js dist/cli.js dist/build.json; do grep -qx "$need" "$work/npm-files.txt" || fail "the npm package lacks $need"; done
for need in 'tools/net8.0/any/Ctx.dll' 'tools/net10.0/any/Ctx.dll' 'tools/net8.0/any/core/dist/cli.js' 'tools/net10.0/any/core/bin/contexus.js' 'tools/net8.0/any/core/node_modules/typescript/lib/typescript.js'; do grep -qx "$need" "$work/nupkg-files.txt" || fail "the NuGet package lacks $need"; done
grep -qiE '^(LICENSE|LICENSE\.txt)$' "$work/nupkg-files.txt" || fail "the NuGet package lacks its licence"
# No file of either package names the folder it was built in.
mkdir -p "$work/unpacked" && tar -xzf "$tgz" -C "$work/unpacked" && zipx "$work/out/Contexus.$version.nupkg" "$work/unpacked/nupkg" 'tools/*/any/Ctx.dll' 'tools/*/any/core/dist/*'
if grep -rIl -- "$here" "$work/unpacked" >/dev/null 2>&1 || grep -rl -a -- "$here/src" "$work/unpacked/nupkg" >/dev/null 2>&1; then grep -rl -a -- "$here" "$work/unpacked" | head -5 >&2; fail "a packaged file names the folder it was built in"; fi
echo "npm: $(wc -l < "$work/npm-files.txt" | tr -d ' ') files, $(( $(wc -c < "$tgz") / 1024 )) KB; NuGet: $(wc -l < "$work/nupkg-files.txt" | tr -d ' ') files, $(( $(wc -c < "$work/out/Contexus.$version.nupkg") / 1024 )) KB"

say "install each into its own folder"
mkdir -p "$work/npm" && (cd "$work/npm" && npm init -y >/dev/null && npm install --silent "$tgz")
dotnet tool install --tool-path "$work/tools" --add-source "$work/out" Contexus --version "$version" >/dev/null
js="$work/npm/node_modules/.bin/contexus"; net="$work/tools/contexus-dotnet$exe"
[ -e "$net" ] || fail "the .NET tool did not install a command named contexus-dotnet"
[ ! -e "$work/tools/contexus$exe" ] || fail "the .NET tool still installs a command named contexus"

repo() {  # a small repository with C# and TypeScript, no git
  local d="$work/$1"; rm -rf "$d"; mkdir -p "$d/desk" "$d/api/src"
  printf '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>\n' > "$d/desk/Desk.csproj"
  printf 'var app = WebApplication.CreateBuilder(args).Build();\napp.MapGet("/api/reports/{id}", (string id) => Reports.One(id));\napp.Run();\npublic static class Reports { public static string One(string id) => id; }\n' > "$d/desk/Program.cs"
  printf '{ "name": "api", "dependencies": { "express": "4.19.2" } }\n' > "$d/api/package.json"
  printf "import express from 'express';\nconst app = express();\napp.get('/projects/:id', (req, res) => { res.json(load(req.params.id)); });\nexport function load(id: string) { return { id }; }\napp.listen(3000);\n" > "$d/api/src/app.ts"
  echo "$d"
}

say "npm alone: TypeScript read, C# said to be unread, in a folder with a space and letters outside ASCII"
d="$(repo 'npm alone ü')"
out="$(CONTEXUS_DOTNET=none "$js" index "$d")"; has "$out" 'Not read: the C# and Visual Basic code' "npm alone did not say the C# code is unread"
out="$(CONTEXUS_DOTNET=none "$js" --version)"; has "$out" "contexus $version" "npm --version"
out="$(CONTEXUS_DOTNET=none "$js" retrieve impact entity=load repo="$d")"; has "$out" 'app\.get' "npm alone: no answer about load"
# Set up as a person would: init, status, and the entry for an agent written once and the same when written again.
out="$(cd "$d" && CONTEXUS_DOTNET=none "$js" init --agent claude-code --agent codex)"; has "$out" 'added the server contexus for Claude Code' "init did not add the Claude Code entry"; has "$out" 'added the server contexus for Codex' "init did not add the Codex entry"
cp "$d/.mcp.json" "$work/mcp.before"; out="$(cd "$d" && CONTEXUS_DOTNET=none "$js" init --agent claude-code --agent codex)"; cmp -s "$d/.mcp.json" "$work/mcp.before" || fail "init run again changed .mcp.json"
out="$(cd "$d" && CONTEXUS_DOTNET=none "$js" status)"; has "$out" 'Next: +a question is answered from the context as it is' "status after init"
out="$(cd "$d" && printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"status","arguments":{}}}' | CONTEXUS_DOTNET=none "$js" mcp)"; has "$out" 'Context: ' "the MCP server did not answer status"

say "NuGet alone: both languages read by contexus-dotnet, in a folder with a space and letters outside ASCII"
d="$(repo 'nuget alone é')"
out="$("$net" index "$d")"; has "$out" '\.NET: +1 project read' "contexus-dotnet alone did not read the .NET project"; has "$out" 'JS/TS' "contexus-dotnet alone did not read the TypeScript"
out="$("$net" retrieve impact entity=Reports.One repo="$d")"; has "$out" 'GET /api/reports' "contexus-dotnet alone: no answer about Reports.One"
out="$("$net" doctor --in "$d" || true)"; has "$out" "$version" "doctor does not name the version"

say "both: contexus finds the .NET reader, and the store names both builds"
d="$(repo both)"
out="$(CONTEXUS_DOTNET="$net" "$js" index "$d")"; has "$out" '\.NET: +1 project read' "contexus with the .NET reader did not read the .NET project"
out="$(CONTEXUS_DOTNET="$net" "$js" sql "select value from meta where key = 'pipeline_version'" --in "$d")"; has "$out" "dotnet@$version.*js@$version" "the store does not name both builds"
out="$(CONTEXUS_DOTNET="$net" "$js" index "$d")"; has "$out" '^Nothing changed since the last read' "a second read with nothing changed read again"
# The other way round: the store one wrote is the other's too.
out="$("$net" index "$d")"; has "$out" 'Nothing changed since the last read|Reading again' "contexus-dotnet on a store contexus wrote"

say "documents: both packages carry the readers, hold no site, account or token, and say who is signed in without the network"
for need in dist/knowledge/jira.js dist/knowledge/confluence.js dist/knowledge/correlate.js dist/knowledge/mcp.js dist/knowledge/auth.js; do
  grep -qx "$need" "$work/npm-files.txt" || fail "the npm package lacks $need"
  grep -qx "tools/net8.0/any/core/$need" "$work/nupkg-files.txt" || fail "the NuGet package lacks core/$need"
done
# No Atlassian site but the one address of Atlassian's own server, nothing shaped like a token, and no file of a home folder.
sites="$(grep -rIhoE '[A-Za-z0-9-]+\.atlassian\.(net|com)' "$work/unpacked" | sort -u | grep -vx 'mcp.atlassian.com' || true)"
[ -z "$sites" ] || { printf '%s\n' "$sites" >&2; fail "a packaged file names an Atlassian site"; }
if grep -rIlE 'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|ATATT[A-Za-z0-9_=-]{20,}' "$work/unpacked" >/dev/null 2>&1; then fail "a packaged file holds something shaped like a token"; fi
if grep -Eq '(^|/)(tokens\.json|client\.json|knowledge\.db|sources\.json)$' "$work/npm-files.txt" "$work/nupkg-files.txt"; then fail "a package holds a file of a knowledge store or a sources.json"; fi
d="$(repo documents)"; export CONTEXUS_HOME="$work/home-documents"
CONTEXUS_DOTNET=none "$js" index "$d" >/dev/null
printf '{ "atlassian": { "site": "https://example.atlassian.net", "jira": { "projects": ["ORD"] } } }\n' > "$d/.ctx/sources.json"
for tool in "$js" "$net"; do
  out="$(CONTEXUS_DOTNET=none "$tool" sources status --in "$d")"; has "$out" 'Signed in: no one' "sources status through $(basename "$tool")"; has "$out" 'Readers: Jira issues' "sources status does not name the readers"
  out="$(CONTEXUS_DOTNET=none "$tool" sources sync --in "$d" 2>&1 || true)"; has "$out" 'no identity is signed in' "sources sync with no one signed in did not stop"
  out="$(CONTEXUS_DOTNET=none "$tool" retrieve impact entity=load repo="$d")"; has "$out" 'documents: example\.atlassian\.net: no identity is signed in' "a reply does not say documents are not answered"; has "$out" 'app\.get' "with documents configured and no one signed in the code is not answered"
done
out="$(cd "$d" && printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"impact","arguments":{"entity":"load"}}}' | CONTEXUS_DOTNET=none "$js" mcp)"; has "$out" 'no identity is signed in' "the MCP server does not say documents are not answered"
[ ! -e "$CONTEXUS_HOME" ] || [ -z "$(find "$CONTEXUS_HOME" -type f 2>/dev/null)" ] || fail "asking with no one signed in wrote a file under the knowledge home"
unset CONTEXUS_HOME

# The tests that sign in, renew, sync, lose access and ask with documents, run through each installed program in place
# of this checkout's: a stand-in on this machine answers for Atlassian, so nothing of it reaches the network.
if [ -z "$exe" ]; then
  say "documents through the installed programs: sign-in, renewal, sync, lost access and questions, against a stand-in"
  for tool in "$js" "$net"; do
    CONTEXUS_TEST_COMMAND="$tool" node --test "$here/js/test/connect.test.js" "$here/js/test/memory.test.js" > "$work/documents-test.log" 2>&1 || { tail -40 "$work/documents-test.log" >&2; fail "the document tests do not pass through $(basename "$tool")"; }
  done
fi

if [ -n "${OLD_NUPKG:-}" ]; then
  old="$(ls "$OLD_NUPKG"/Contexus.*.nupkg | sort | tail -1)"; oldv="$(basename "$old" .nupkg)"; oldv="${oldv#Contexus.}"
  say "upgrade from $oldv"
  dotnet tool install --tool-path "$work/old" --add-source "$OLD_NUPKG" Contexus --version "$oldv" >/dev/null
  d="$(repo upgrade)"
  # The .NET tool's command was contexus up to preview.1 and is contexus-dotnet since.
  oldtool="$work/old/contexus-dotnet$exe"; [ -e "$oldtool" ] || oldtool="$work/old/contexus$exe"
  "$oldtool" index "$d" >/dev/null || fail "the earlier version could not read the repository"
  out="$("$net" index "$d")"; has "$out" '\.NET: +1 project read' "after the upgrade the code was not read again"; has "$out" 'Reading again: the context here was written by' "the read after the upgrade does not say why"
  out="$("$net" sql "select value from meta where key = 'pipeline_version'" --in "$d")"; has "$out" "dotnet@$version" "after the upgrade the store is not this version's"
  out="$("$net" retrieve impact entity=Reports.One repo="$d")"; has "$out" 'GET /api/reports' "after the upgrade: no answer"
fi

if [ -n "${OLD_NPM:-}" ]; then
  # A version to fetch from the registry, or the path of an earlier contexus-<version>.tgz (a version never published).
  oldnpm="contexus@$OLD_NPM"; oldnpmv="$OLD_NPM"
  if [ -f "$OLD_NPM" ]; then oldnpm="$OLD_NPM"; oldnpmv="$(basename "$OLD_NPM" .tgz)"; oldnpmv="${oldnpmv#contexus-}"; fi
  say "npm upgrade from $oldnpmv, in place"
  mkdir -p "$work/npm-upgrade" && (cd "$work/npm-upgrade" && npm init -y >/dev/null && npm install --silent "$oldnpm")
  up="$work/npm-upgrade/node_modules/.bin/contexus"; d="$(repo 'npm upgrade')"
  out="$(CONTEXUS_DOTNET=none "$up" --version)"; has "$out" "$oldnpmv" "the earlier npm package is not the one installed"
  CONTEXUS_DOTNET=none "$up" index "$d" >/dev/null || fail "the earlier npm version could not read the repository"
  (cd "$work/npm-upgrade" && npm install --silent "$tgz")
  out="$(CONTEXUS_DOTNET=none "$up" --version)"; has "$out" "contexus $version" "after npm install the command is not this version"
  out="$(CONTEXUS_DOTNET=none "$up" index "$d")"; has "$out" 'Reading again: the context here was written by' "the read after the npm upgrade does not say why"
  out="$(CONTEXUS_DOTNET=none "$up" retrieve impact entity=load repo="$d")"; has "$out" 'app\.get' "after the npm upgrade: no answer"
  out="$(cd "$d" && CONTEXUS_DOTNET=none "$up" status)"; has "$out" 'Next: +a question is answered from the context as it is' "status after the npm upgrade"
fi

say "installed for the whole account: npm install -g and dotnet tool install -g, in a home folder of this check's own"
# The real installers and the real places they use, under a home folder made here: nothing of the person's own is touched.
home="$work/home"; mkdir -p "$home" "$work/global"; homen="$home"; prefix="$work/global"
[ -z "$exe" ] || { homen="$(cygpath -w "$home")"; prefix="$(cygpath -w "$work/global")"; }
(
  unset CONTEXUS_DOTNET CONTEXUS_CORE
  export HOME="$homen" USERPROFILE="$homen" DOTNET_CLI_HOME="$homen" npm_config_prefix="$prefix" DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
  npm install -g --silent "$tgz"
  dotnet tool install -g --add-source "$work/out" Contexus --version "$version" >/dev/null
  [ -e "$home/.dotnet/tools/contexus-dotnet$exe" ] || fail "dotnet tool install -g did not put contexus-dotnet in the home folder's .dotnet/tools"
  if [ -n "$exe" ]; then PATH="$work/global:$home/.dotnet/tools:$PATH"; else PATH="$work/global/bin:$home/.dotnet/tools:$PATH"; fi
  # Both on the path at once: each name is one program.
  out="$(contexus --version)"; has "$out" "^contexus $version" "contexus on the path is not the npm package"
  out="$(contexus-dotnet --version)"; has "$out" "^contexus-dotnet $version" "contexus-dotnet on the path is not the .NET tool"
  # Nothing names the reader: contexus finds it where dotnet tool install -g put it.
  d="$(repo 'whole account')"
  out="$(contexus index "$d")"; has "$out" '\.NET: +1 project read' "contexus did not find the .NET reader installed with -g"
  out="$(contexus sql "select value from meta where key = 'pipeline_version'" --in "$d")"; has "$out" "dotnet@$version.*js@$version" "the store read with the -g reader does not name both builds"
  out="$(contexus retrieve impact entity=Reports.One repo="$d")"; has "$out" 'GET /api/reports' "with the -g reader: no answer about Reports.One"
  out="$(cd "$d" && printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"status","arguments":{}}}' | contexus mcp)"; has "$out" 'Context: ' "the MCP server started from the path did not answer status"
) || exit 1

printf '\nAll install checks passed (%s).\n' "$version"
