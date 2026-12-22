#!/usr/bin/env bash
# install-check.sh [work folder]: the two packages as people get them. Packs both from this checkout, installs each
# alone and both together into a folder of their own (nothing global is touched), and asks each for a read of a small
# repository with C# and TypeScript. With OLD_NUPKG=<folder holding an earlier Contexus.*.nupkg> it also checks an
# upgrade: a store written by the earlier version is read again by this one, and says so.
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

say "pack"
(cd "$here/js" && npm ci --silent && npm run build --silent && npm pack --silent --pack-destination "$work" >/dev/null)
dotnet pack "$here/src/Ctx" -c Release -o "$work/out" --nologo -v q >/dev/null
version="$(node -p "require('$here/js/package.json').version" 2>/dev/null || node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version)" "$here/js/package.json")"
tgz="$(ls "$work"/contexus-*.tgz | head -1)"
[ -f "$work/out/Contexus.$version.nupkg" ] || fail "the two packages are not the same version ($version on npm; $(ls "$work/out"))"
echo "contexus $version: $(basename "$tgz"), Contexus.$version.nupkg"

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

say "npm alone: TypeScript read, C# said to be unread"
d="$(repo npm-alone)"
out="$(CONTEXUS_DOTNET=none "$js" index "$d")"; has "$out" 'Not read: the C# and Visual Basic code' "npm alone did not say the C# code is unread"
out="$(CONTEXUS_DOTNET=none "$js" --version)"; has "$out" "contexus $version" "npm --version"
out="$(CONTEXUS_DOTNET=none "$js" retrieve impact entity=load repo="$d")"; has "$out" 'app\.get' "npm alone: no answer about load"

say "NuGet alone: both languages read by contexus-dotnet"
d="$(repo nuget-alone)"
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

if [ -n "${OLD_NUPKG:-}" ]; then
  old="$(ls "$OLD_NUPKG"/Contexus.*.nupkg | sort | tail -1)"; oldv="$(basename "$old" .nupkg)"; oldv="${oldv#Contexus.}"
  say "upgrade from $oldv"
  dotnet tool install --tool-path "$work/old" --add-source "$OLD_NUPKG" Contexus --version "$oldv" >/dev/null
  d="$(repo upgrade)"
  "$work/old/contexus$exe" index "$d" >/dev/null || fail "the earlier version could not read the repository"
  out="$("$net" index "$d")"; has "$out" '\.NET: +1 project read' "after the upgrade the code was not read again"; has "$out" 'Reading again: the context here was written by' "the read after the upgrade does not say why"
  out="$("$net" sql "select value from meta where key = 'pipeline_version'" --in "$d")"; has "$out" "dotnet@$version" "after the upgrade the store is not this version's"
  out="$("$net" retrieve impact entity=Reports.One repo="$d")"; has "$out" 'GET /api/reports' "after the upgrade: no answer"
fi

printf '\nAll install checks passed (%s).\n' "$version"
