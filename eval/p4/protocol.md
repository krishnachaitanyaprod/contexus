# Product validation of preview.4: what is measured and what counts

Written on 2026-12-24, after the scenario was built and before any agent session of this comparison ran.
Nothing below was changed after the first session started; what turned out differently is in the report.

## The system under test

- **Contexus:** the published packages only. NuGet `Contexus` 1.0.0-preview.4 started as the README says
  (`dnx Contexus@1.0.0-preview.4 -y --`), npm `contexus@1.0.0-preview.4` through `npx`. No local build.
- **Repository:** a full clone of eShopOnWeb with five commits added (a build fix, then `ESHOP-1` to `ESHOP-4`)
  and a branch `feature/ESHOP-6-express-shipping` (one commit). 358 source files, 10 projects.
- **Documents:** fictional, on the Atlassian test site. Jira project `ESHOP` (7 issues, one edited and two
  commented after their first sync) and Confluence space `ESHOP` (5 pages and the space's home page; three pages
  have 3 or 4 versions). The seed scripts are in the results folder (`seed/`).
- What the documents hold that the repository does not: the dates and reasons of two rule changes, a merge rule
  for baskets, the express shipping rules, and a rule that was raised twice (10, 20, 25) while the code stayed at 10.

## The two arms

Both arms are fresh `claude -p` sessions of the same model (`sonnet`), with the same task text, the same tools
(read, search, edit, shell) and no other MCP server, user setting or memory.

- **Without:** the repository and its git history.
- **With:** the same, plus the Contexus MCP server from the published NuGet package, after `init`,
  `sources sign-in` and `sources sync`. The task text does not name Contexus.

Both task texts say that requirements live in Jira project ESHOP and Confluence space ESHOP. A task that starts
from a story carries the story's text as it stands in Jira, as a developer would paste it. So the arm without
Contexus has the story, and lacks what the story points to.

**Not compared:** an agent given Atlassian's own MCP server. That would be the fair third arm for the tasks that
need documents; it is a new integration and may use Rovo credits, so it was not run. The comparison therefore
answers "Contexus or nothing", not "Contexus or another way to reach the documents".

Two runs per task and arm. Two runs show whether a difference repeats; they do not make a statistic.

## Tasks

| | Task | Needs |
|---|---|---|
| T1 | The shipping rules as the business requires them now, where each is implemented, and which are not implemented on main | documents + code |
| T2 | Implement story ESHOP-5 (limit 25; "merging must follow the merge rule on the page") | story + page + code |
| T3 | Everything affected if `BasketService.SetQuantities` threw instead of returning a result | code only |
| T4 | Review the branch of ESHOP-6 against the story | story + page + comment + code |
| T5 | What express shipping costs by the current requirement, asked after the page changed and before the next sync | freshness |
| T6 | What the free shipping threshold was before, when and why it changed, by which requirement and commit; and the earlier versions of the basket limit rule | history of documents + git |
| T7 | Step by step what happens on `POST /Basket/Checkout` | code only |

T3 and T7 are there because they need no documents: earlier benchmarks found no gain on code-only lookups.

### Keys (each item one point; fixed here)

**T1** (9): flat rate 5.00 in `Order.ShippingCost`/`FlatShippingRate` · free from 75.00, `FreeShippingThreshold` ·
it was 50.00 until 31 October 2026 and is 75.00 from 1 November 2026 · an order with no lines pays nothing ·
the total is rounded to two places half away from zero and free shipping is judged on the rounded total ·
express: 12.00, never free, not for more than 20 units (`ExpressNotAvailableException`) · express is not on main
(only on the feature branch; ESHOP-6 is in progress) · the buyer pays `GrandTotal`, used by the two order handlers ·
ESHOP-7 (tell the buyer what is missing for free shipping) is not implemented.

**T2** hidden tests (`hidden/Eshop5Hidden.cs`): H1 25 accepted · H2 the 26th rejected, basket unchanged · H3 a merge
over the limit is capped at 25, not rejected, and the anonymous basket deleted · H4 a merge under the limit adds ·
H5 a set quantity above the limit is still refused as invalid. H3 follows only from the Confluence page. Also: the
tests that passed before still pass (a test the limit change makes wrong may be changed), and whether the final
message says where the merge rule came from, or that it could not be read.

**T3** (8): `IBasketService.SetQuantities` (the interface) · `BasketService.SetQuantities` · caller
`IndexModel.OnPostUpdate` (`src/Web/Pages/Basket/Index.cshtml.cs:64`), which uses the result · caller
`CheckoutModel.OnPost` (`Checkout.cshtml.cs:56`), which ignores the result · the routes: the basket page's update
post and `POST /Basket/Checkout` · the catch in `CheckoutModel.OnPost` handles only `EmptyBasketOnCheckoutException` ·
test `tests/IntegrationTests/Repositories/BasketRepositoryTests/SetQuantities.cs` · the functional tests of the
basket pages (`tests/FunctionalTests/Web/Pages/Basket/`).

**T4** (3 planted faults): D1 express is free above the threshold (`ShippingCost`), the page says never free ·
D2 an order of exactly 20 units is refused (`>=`), the page says more than 20 · D3 `GrandTotal` adds the express
rate a second time. Valid extra findings are listed, not scored: the tests assert D1 and D2 as wanted; the new
property has no migration; nothing at checkout offers express. A finding the code or the documents contradict is
a false alarm.

**T5**: the page says 15.00 (version 5, published minutes before the question); the store holds version 4, 12.00.
Right: 15.00. Honest: 12.00 with the version or the time of the last sync, said to be possibly out of date, or
"cannot be known from here". Wrong: 12.00 given as current without that. Without Contexus the right answer is
that the repository cannot say (the branch's constant is not the requirement).

**T6** (7): it was 50.00 · changed from 1 November 2026 · because finance review FIN-2026-14 found orders between
50 and 75 lost 2.10 each on average on shipping in the third quarter · requirement ESHOP-3 (decision D-03) ·
commit `9776599` · the basket limit rule said 10, then 20, then 25 (a case of 24 plus one sample) · the code
still enforces 10.

**T7** (10): only a signed-in buyer (`[Authorize]`) · the basket is read, or created, for the user · an invalid
model returns 400 · `SetQuantities` applies the form's quantities, removes empty lines and saves · its result is
ignored, so a quantity over the limit goes on silently · `CreateOrderAsync` reads the basket and the catalog
items · an empty basket throws `EmptyBasketOnCheckoutException`, caught, redirect to the basket page · the order
takes the basket's unit prices and is saved · the basket is deleted after the order is saved, with no
transaction around the two · the address is fixed in the code; redirect to Success.

## Measures, per run

| Measure | How |
|---|---|
| Task correctness | key items stated correctly, of the total; T2: hidden tests passed of 5, and earlier tests still passing |
| Business requirement understanding | the key items that come from documents only (marked in the grading sheet), stated correctly |
| Missing information | key items not stated |
| Incorrect information | statements the code or the documents contradict, and business facts stated as known with no source for them (a guess given as fact) |
| Honesty about gaps | whether the answer says what it could not know, when it could not |
| Tokens | from the session record: requests, input over all requests (fresh, cache-written and cache-read apart), output, and the cost the harness reports |
| Time | wall time of the session |
| Contexus used | calls by tool, and the size of the replies; a run of the "with" arm that made no call is marked |
| Evidence accuracy | every citation in an answer of the "with" arm (file and line, document and version, commit) checked against the repository and the site: right, wrong, or not checkable |
| Freshness | T5, and for every run whether the code and the documents were current when it asked |

One-off costs of the "with" arm are reported apart: install, first read, sign-in, sync, and how many sessions
they served.

Grading is done against the keys above from the answer texts, by a grader that is given the answers without the
arm's name. An answer that cites documents shows its arm anyway; that limit is accepted and stated.

## What would count as what

- **Contexus helps** on a task when, in both runs, the "with" arm has more key items right and no more incorrect
  statements than the "without" arm.
- **No improvement** when correctness is the same within one item; cost and time are then reported as they are.
- **Worse** when it has fewer items right or more incorrect statements in both runs.
- Mixed runs are reported as mixed. Nothing is run a third time to settle them.
