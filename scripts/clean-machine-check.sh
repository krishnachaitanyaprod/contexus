#!/usr/bin/env bash
# clean-machine-check.sh <work folder of install-check.sh>: the two packages on machines that have nothing else.
# Each package is installed in a container that has only its own runtime, with the network on for the install alone;
# everything after runs with the network off. Needs docker (DOCKER_CONTEXT is honoured) and the packages that
# scripts/install-check.sh left in <work folder>/contexus-install-check.
#   node image, no .NET:  npm install, init, a question, the MCP server; C# is said to be unread.
#   .NET SDK image, no Node.js: the tool installs and says its version; a read says Node.js is needed, and how.
set -euo pipefail
work="$(cd "${1:?the work folder given to install-check.sh}/contexus-install-check" && pwd)"
tgz="$(ls "$work"/contexus-*.tgz | head -1)"; nupkg="$(ls "$work"/out/Contexus.*.nupkg | head -1)"
version="$(basename "$nupkg" .nupkg)"; version="${version#Contexus.}"
node_image="${NODE_IMAGE:-node:24}"; sdk_image="${SDK_IMAGE:-mcr.microsoft.com/dotnet/sdk:10.0}"
say() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAILED: %s\n' "$1" >&2; exit 1; }
has() { grep -Eq -- "$2" <<<"$1" || { printf '%s\n' "$1" | tail -20 >&2; fail "$3"; }; }
clean="$work/clean"; rm -rf "$clean"; mkdir -p "$clean/npm" "$clean/tools" "$clean/repo/desk" "$clean/repo/api/src"
cp "$tgz" "$clean/contexus.tgz"; cp "$nupkg" "$clean/"
printf '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n' > "$clean/repo/desk/Desk.csproj"
printf 'var app = WebApplication.CreateBuilder(args).Build();\napp.MapGet("/api/reports/{id}", (string id) => id);\napp.Run();\n' > "$clean/repo/desk/Program.cs"
printf '{ "name": "api", "dependencies": { "express": "4.19.2" } }\n' > "$clean/repo/api/package.json"
printf "import express from 'express';\nconst app = express();\napp.get('/projects/:id', (req, res) => { res.json(load(req.params.id)); });\nexport function load(id: string) { return { id }; }\n" > "$clean/repo/api/src/app.ts"
# As the owner of the work folder: a root with every capability dropped cannot write into a folder of another user.
run() { local net="$1" image="$2"; shift 2; docker run --rm $net --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges -v "$clean:/w" -e HOME=/tmp -e CI=1 -e CONTEXUS_NO_BACKGROUND=1 -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e DOTNET_NOLOGO=1 -w /w "$image" sh -c "$*" 2>&1; }

say "a machine with Node.js and no .NET ($node_image)"
run "" "$node_image" 'cd npm && npm init -y >/dev/null && npm install --silent /w/contexus.tgz' >/dev/null || fail "npm install"
out="$(run --network=none "$node_image" 'command -v dotnet || echo no-dotnet; cd repo && /w/npm/node_modules/.bin/contexus init && /w/npm/node_modules/.bin/contexus status && /w/npm/node_modules/.bin/contexus retrieve impact entity=load')"
has "$out" 'no-dotnet' "the image has .NET"; has "$out" 'Not read: the C# and Visual Basic code here, because the \.NET reader was not found' "C# not said to be unread"
has "$out" '"mcpServers"' "init did not print the entry"; has "$out" 'Next: +a question is answered from the context as it is' "status"; has "$out" 'app\.get' "no answer with the network off"
out="$(run --network=none "$node_image" "cd repo && printf '%s\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"impact\",\"arguments\":{\"entity\":\"load\"}}}' | /w/npm/node_modules/.bin/contexus mcp")"
has "$out" 'app\.get' "the MCP server did not answer with the network off"

say "a machine with the .NET SDK and no Node.js ($sdk_image)"
run "" "$sdk_image" "dotnet tool install --tool-path /w/tools --add-source /w Contexus --version $version" >/dev/null || fail "dotnet tool install"
out="$(run --network=none "$sdk_image" 'command -v node || echo no-node; /w/tools/contexus-dotnet --version; rm -rf /w/repo/.ctx; /w/tools/contexus-dotnet index /w/repo; echo "exit $?"')"
has "$out" 'no-node' "the image has Node.js"; has "$out" "contexus-dotnet $version" "the tool does not say its version"
has "$out" 'Node\.js was not found\. Reading \.NET code needs only the \.NET SDK' "the tool does not say Node.js is needed"; has "$out" 'exit 2' "the tool did not stop"

printf '\nBoth clean-machine checks passed (%s).\n' "$version"
