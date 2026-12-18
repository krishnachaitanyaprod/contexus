#!/usr/bin/env python3
"""Copy eShop and eShopModernizedNTier into one folder per service, side by side,
the way a team with one repository per service would have them checked out.
Only paths change: the shared libraries are copied into each repository that uses them,
WebApp keeps its own copy of basket.proto, and the app host names its sibling folders."""
import os, re, shutil, sys

HOME = os.path.expanduser("~")
ESHOP = f"{HOME}/Downloads/dotnet-bench/eShop-src/eShop"
NTIER = f"{HOME}/Downloads/dotnet-bench/eShopModernizing/eShopModernizedNTier"
OUT = f"{HOME}/Downloads/dotnet-bench/repos"

SKIP = shutil.ignore_patterns("bin", "obj", ".ctx", ".vs", "node_modules")
ROOT_FILES = ["Directory.Build.props", "Directory.Build.targets", "Directory.Packages.props",
              "global.json", "nuget.config", ".editorconfig", ".gitignore", ".gitattributes"]

SHARED = {"eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "IntegrationEventLogEF", "Shared"}

ESHOP_REPOS = {
    "webapp":            (["WebApp", "WebAppComponents", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "Shared"], []),
    "basket":            (["Basket.API", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "Shared"], ["Basket.UnitTests", "Basket.FunctionalTests"]),
    "catalog":           (["Catalog.API", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "IntegrationEventLogEF", "Shared"], ["Catalog.FunctionalTests"]),
    "ordering":          (["Ordering.API", "Ordering.Domain", "Ordering.Infrastructure", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "IntegrationEventLogEF", "Shared"], ["Ordering.UnitTests", "Ordering.FunctionalTests", "Shared"]),
    "order-processor":   (["OrderProcessor", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "Shared"], []),
    "payment-processor": (["PaymentProcessor", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "Shared"], []),
    "identity":          (["Identity.API", "eShop.ServiceDefaults", "Shared"], []),
    "webhooks":          (["Webhooks.API", "eShop.ServiceDefaults", "EventBus", "EventBusRabbitMQ", "IntegrationEventLogEF", "Shared"], ["Webhooks.FunctionalTests"]),
    "webhook-client":    (["WebhookClient", "eShop.ServiceDefaults"], []),
    "platform":          (["eShop.AppHost"], ["eShop.AppHost.UnitTests", "Shared"]),
}
# where each project the app host starts now lives, seen from platform/src/eShop.AppHost
HOSTED = {"Identity.API": "identity", "Basket.API": "basket", "Catalog.API": "catalog",
          "Ordering.API": "ordering", "OrderProcessor": "order-processor",
          "PaymentProcessor": "payment-processor", "Webhooks.API": "webhooks",
          "WebhookClient": "webhook-client", "WebApp": "webapp"}


def slnx(repo, src, tests):
    lines = ["<Solution>", '  <Folder Name="/src/">']
    for p in src:
        if p != "Shared":
            lines.append(f'    <Project Path="src/{p}/{p}.csproj" />')
    lines.append("  </Folder>")
    real = [t for t in tests if t != "Shared"]
    if real:
        lines.append('  <Folder Name="/tests/">')
        for t in real:
            lines.append(f'    <Project Path="tests/{t}/{t}.csproj" />')
        lines.append("  </Folder>")
    lines.append("</Solution>")
    return "\n".join(lines) + "\n"


def edit(path, old, new, count=1):
    s = open(path, encoding="utf-8-sig").read()
    if s.count(old) != count:
        sys.exit(f"{path}: expected {count} of {old!r}, found {s.count(old)}")
    open(path, "w", encoding="utf-8").write(s.replace(old, new))


def eshop():
    for repo, (src, tests) in ESHOP_REPOS.items():
        d = f"{OUT}/eshop/{repo}"
        os.makedirs(d)
        for f in ROOT_FILES:
            if os.path.exists(f"{ESHOP}/{f}"):
                shutil.copy2(f"{ESHOP}/{f}", f"{d}/{f}")
        for p in src:
            shutil.copytree(f"{ESHOP}/src/{p}", f"{d}/src/{p}", ignore=SKIP)
        if tests:
            os.makedirs(f"{d}/tests")
            shutil.copy2(f"{ESHOP}/tests/Directory.Build.props", f"{d}/tests/Directory.Build.props")
            for t in tests:
                shutil.copytree(f"{ESHOP}/tests/{t}", f"{d}/tests/{t}", ignore=SKIP)
        open(f"{d}/{repo}.slnx", "w").write(slnx(repo, src, tests))

    # WebApp keeps its own copy of the basket contract
    w = f"{OUT}/eshop/webapp/src/WebApp"
    os.makedirs(f"{w}/Protos")
    shutil.copy2(f"{ESHOP}/src/Basket.API/Proto/basket.proto", f"{w}/Protos/basket.proto")
    edit(f"{w}/WebApp.csproj", r'Include="..\Basket.API\Proto\basket.proto"', r'Include="Protos\basket.proto"')

    # the app host starts projects from the sibling repositories
    host = f"{OUT}/eshop/platform/src/eShop.AppHost/AppHost.cs"
    for proj, repo in HOSTED.items():
        edit(host, f'"../{proj}"', f'"../../../{repo}/src/{proj}"')

    # the test helper looks for the solution file by name
    for repo in ("ordering", "platform"):
        edit(f"{OUT}/eshop/{repo}/tests/Shared/RepositoryPaths.cs", '"eShop.slnx"', f'"{repo}.slnx"')


def sln_without(text, name):
    m = re.search(r'Project\("\{[^}]+\}"\) = "' + re.escape(name) + r'", "[^"]+", "\{([^}]+)\}"\r?\nEndProject\r?\n', text)
    if not m:
        sys.exit(f"no project {name} in the solution")
    guid = m.group(1)
    text = text.replace(m.group(0), "")
    return "".join(l for l in text.splitlines(keepends=True) if guid not in l)


def ntier():
    sln = open(f"{NTIER}/eShopModernizedNTier.sln", encoding="utf-8-sig").read()
    svc = f"{OUT}/ntier/catalog-wcf-service"
    os.makedirs(f"{svc}/src")
    shutil.copytree(f"{NTIER}/src/eShopWCFService", f"{svc}/src/eShopWCFService", ignore=SKIP)
    for f in ("docker-compose.yml", "docker-compose.override.yml", "docker-compose.dcproj"):
        shutil.copy2(f"{NTIER}/{f}", f"{svc}/{f}")
    open(f"{svc}/eShopWCFService.sln", "w", encoding="utf-8").write(sln_without(sln, "eShopWinForms"))

    cli = f"{OUT}/ntier/catalog-winforms"
    os.makedirs(f"{cli}/src")
    shutil.copytree(f"{NTIER}/src/eShopWinForms", f"{cli}/src/eShopWinForms", ignore=SKIP)
    one = sln_without(sln_without(sln, "eShopWCFService"), "docker-compose")
    open(f"{cli}/eShopWinForms.sln", "w", encoding="utf-8").write(one)


if os.path.exists(OUT):
    sys.exit(f"{OUT} exists; remove it first")
eshop()
ntier()
print("done")
