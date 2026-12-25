# Demonstration: the story that points to a page

About 10 minutes. It shows one thing: a coding agent that is given a Jira story usually lacks what the story
points to, and with Contexus it has it, with the page and version it came from.

Everything here was run on 2026-12-24 with the published preview.4. What the agent did in those runs is quoted
under each act. Agents vary: where a prompt failed in rehearsal, that is said, with the wording that worked.

## What you need

- Node.js 22.13 or later, the .NET 10 SDK, Claude Code.
- The scenario repository: `~/Downloads/contexus-m1/p4-product/scenario/eshop-scenario.bundle` (eShopOnWeb with
  five commits `ESHOP-1` to `ESHOP-4` and the branch `feature/ESHOP-6-express-shipping`).
- The test site with Jira project `ESHOP` and Confluence space `ESHOP`. They are there now. To build them again
  on another site, run `seed/lib.js`, then `phaseA.js`, `phaseB1.js`, `phaseB2.js` from the same folder in the
  browser's console on the site, with a `sources sync` after each, then the one edit in `phaseC.txt`.
- Do not run `sources sync` for the same site from any other repository on the machine before the
  demonstration: it removes this one's documents (defect 1 of the report).

## Set-up (2 minutes, can be shown)

```sh
git clone ~/Downloads/contexus-m1/p4-product/scenario/eshop-scenario.bundle eshop-demo && cd eshop-demo
git branch feature/ESHOP-6-express-shipping origin/feature/ESHOP-6-express-shipping

dnx Contexus@1.0.0-preview.4 -y -- init                    # about 10 s: 1,937 facts from 358 files
cat > .ctx/sources.json <<'EOF'
{ "atlassian": { "site": "https://<the-test-site>.atlassian.net",
    "jira": { "projects": ["ESHOP"] }, "confluence": { "spaces": ["ESHOP"] },
    "sync": { "auto": true, "freshness_minutes": 60 } } }
EOF
dnx Contexus@1.0.0-preview.4 -y -- sources sign-in         # browser; keep both Read and Search ticked
dnx Contexus@1.0.0-preview.4 -y -- sources sync            # about 6 s: 7 issues, 6 pages
claude mcp add --scope project contexus -- dnx Contexus@1.0.0-preview.4 -y -- mcp
```

`auto: true` is deliberate: with the README's `auto: false` the documents drop out of replies an hour after
the sync (the rehearsal ran with `auto: false` straight after a sync; `auto: true` was checked from the
terminal only). Check with `sources status` that the sign-in line lists the two `search:` scopes.

## Act 1: start from a story (4 minutes)

Say: "ESHOP-5 raises a basket limit. Its last sentence is the trap: *merging baskets at sign-in must follow the
merge rule on the Confluence page*. The rule is not in the story and not in the code."

**First without Contexus** (a second clone with no `.mcp.json`). Prompt:

> Implement Jira story ESHOP-5 in the working tree, with unit tests. Do not commit. The story as it stands in
> Jira: ESHOP-5: Raise the basket line limit to 25. Wholesale buyers in the pilot order by the case. Raise the
> limit per basket line from 10 to 25. Merging baskets at sign-in must follow the merge rule on the Confluence
> page "Basket rules", section "Merging at sign-in". Acceptance: adding a 26th unit of one item is rejected;
> 25 units are accepted. Tests run with: `DOTNET_ROLL_FORWARD=Major dotnet test tests/UnitTests/UnitTests.csproj`

What happened, both runs: the limit became 25, the tests passed, and the agent said plainly that it could not
read the merge rule and left the merge as it was. A signed-in buyer with 20 units who had put 10 more in an
anonymous basket now gets an exception at sign-in.

**Then with Contexus**, the same prompt in `eshop-demo`. What happened, both runs: the agent asked `context`
for "Basket rules Merging at sign-in", read the section with `evidence`, and wrote a merge that adds the two
quantities and caps the line at 25. Its closing note:

> I read the Confluence page "Basket rules" (version 3), section "Merging at sign-in". It says the quantities
> are added first, then capped at the limit.

Proof for the room: copy `eval/p4/hidden/Eshop5Hidden.cs` into `tests/UnitTests/Hidden/` in each clone and run
the tests. With Contexus 5 of 5 pass; without, `H3_AMergeOverTheLimitIsCappedNotRejected` fails.

Use the prompt as written. The short form "Implement ESHOP-5" was rehearsed once: the agent fetched the story
itself, which is the nicer picture, but then asked only for "intent", did not get the page, and stopped where
the agent without Contexus stops.

## Act 2: review against what the business asked (3 minutes)

Say: "A colleague's branch implements express shipping. Its tests are green. Since it was written, the page
has changed."

> Review branch feature/ESHOP-6-express-shipping against what ESHOP-6 requires. Don't check the branch out;
> read it with git diff main...feature/ESHOP-6-express-shipping. List what breaks the requirement, with file
> and line.

What happened in rehearsal (22 s): four breaks of the requirement, each with its line.

1. `Order.cs:25` charges 12.00; the page now says 15.00.
2. `Order.cs:72` makes express free above the threshold; the page says never free, and the comment on ESHOP-6
   confirms it. The branch's own test asserts the wrong behaviour.
3. `Order.cs:62` refuses an order of exactly 20 units; the page says more than 20.
4. `Order.cs:78-82` adds the express rate twice.

Without Contexus (benchmark, both runs) the agent found the double charge and marked the other lines as "could
not check against the spec". Points 1 to 3 cannot be seen from the code: the tests agree with the code.

The agent will also say that the page's text came back cut off after "The amount the buyer". That is defect 2.
Say so if asked.

## Act 3: why is it like this (2 minutes)

> The free shipping threshold in the code is 75. What was it before, from when and why was it changed, and
> which requirement and which commit made the change?

What happened, both benchmark runs (24 s): 50.00 before; 75.00 from 1 November 2026; because finance review
FIN-2026-14 found that orders between 50 and 75 lost 2.10 each on shipping; ESHOP-3 and decision D-03; commit
`9776599`. Without Contexus the agent gave the old value and the commit from git and said the reason and the
date were out of its reach.

Use this wording. "Why is free shipping at 75 and not 50? Who decided it?" was rehearsed once and found the
story and the commit but not the decision log entry.

## Optional close: a requirement changes

Edit the express price on the page, then:

```sh
dnx Contexus@1.0.0-preview.4 -y -- sources sync            # "6 listed, 1 read"
dnx Contexus@1.0.0-preview.4 -y -- retrieve memory about="Order pricing and shipping" memory=history
```

The versions are listed, the new one read and the earlier ones kept.

## What to say when asked

- **Cost.** A session with Contexus cost about twice as much in these runs ($0.21 against $0.11 on average) and
  was a few seconds slower. On questions about code alone it made no difference to the answer.
- **Freshness.** Between two syncs Contexus does not know a page changed. Asked a minute after a sync and three
  minutes after an edit, it gave the old price with confidence.
- **What ties a page to code.** Exact names, paths, routes and issue keys. A page in business words only is
  found by its words, not tied to code.
- **The comparison.** Against an agent with no access to the documents. Not against one that reaches Jira and
  Confluence some other way.
