# The held-out misses of g22, by cause (2026-12-22)

The held-out route keys (8 projects the fixes were never made on, 33 questions, 267 facts) found 179 facts in run g22
(67%), so 88 were missed. This folder records where each miss came from. Run g34 (2026-12-19) found 189 of the same
267 (71%): 76 of the 88 were still missed, and 2 facts it missed were found in g22.

`misses.json` lists the 88, each with its question, the key's names, file and line, whether g34 still missed it, and its
cause. `classify.mjs` writes it from the graded results in the sandbox folder (`results/g22-keys`, `results/g34-keys`),
which stay outside the repository, as the sandbox's README says.

## How each was traced

1. Each fact's names were looked up in the project's store, the one the sandbox holds from g34 (read by
   1.0.0-preview.2). The store had code for nearly all of them, so a miss was almost never a file left unread.
2. Each question was asked again with this checkout's build against that same store. Nothing was read again (`status`
   said a question is answered from the last read). A fact counts as answered now when one of its names is in the text
   of an answer that says what the request does. A list of candidates answers nothing. This is a check of the answers,
   not a graded run: the grader reads the JSON answer, not the text.
3. A fact still missed was followed through the store from the route or function asked about. Where a path of facts
   led to its code, the answer had it within reach and did not show it (retrieval). Where none did, the project's
   source said why. The link may be one the reader does not record (harvesting), or a link between two things both in
   the store that is not made (correlation). The code may use a form the reader does not read (unsupported), or the
   fact may not be in the source code at all.

## Causes

| Cause | Facts | What it is |
|---|--:|---|
| answered now | 33 | Answered from the same store by today's build: retrieval improved after g22 |
| harvesting | 29 | 24 on Wiki.js: `app.register(import('./users.ts'), { prefix: '/users' })` loses the prefix, so the routes are stored as `DELETE /{}` and no question reaches them (most facts below them also need the handlers' calls through the global `WIKI.models`). 3 on cal.com: `handler.bind(this)(...)` is not recorded. 2 on cal.com: a call of a function re-exported under another name from a workspace package is not recorded (less certain) |
| retrieval | 12 | In the store and reachable from what was asked, not in the answer: a second caller of the same function, settings and columns further down, a job's delay set where the job is queued, middleware on the route above a function, a cascade |
| correlation | 9 | Settings reached through a configuration object (2), Mongoose `pre('save')` hooks (2), an authorization handler for a policy registered through dependency injection (1), a front end sending through the repository's own helper (1), an Effect service layer (1), a task named by a string in a schedule table (1), a global configuration object filled at run time (1) |
| unsupported | 4 | next-safe-action checks attached in a builder chain (3), a schedule in `vercel.json` (1) |
| not in the source | 1 | Rows written inside ASP.NET Core Identity (`AddToRoleAsync`) |

Each cause is seen in more than one project except the Fastify prefix, Effect and next-safe-action. Retrieval and
settings through configuration objects are seen in both languages.

## The two wrong claims

- jellyfin-2 ("it creates no API key", name `ApiKeys`): not a defect. The answer says the route reads the `ApiKeys`
  table, which it does (`AuthorizationContext.cs:195` looks the token up there). The grader counts the name.
- btcpayserver-4 (`UpdateStoreUserRole`): not in today's answer from the same store.

## The correctness issue found, and fixed for preview.3

`brief DELETE /_api/users/{}` on Wiki.js walked `DELETE /:groupId/users/:userId` (removing a member from a group),
because that route was read without its prefix and its `{}` was taken for `_api`. The answer said "partial", and still
gave the other route's steps. The g22 grader counted the route fact found for the three Wiki.js route questions, so
67% was about 3 facts too high.

Since 2026-12-22 a route read without its prefix fits a request only where it takes no word of the request for one
of its values; a value in the request (a number, a UUID, a long hexadecimal id) still fills one, and the route is
then answered marked as a partial match, not a confirmed one. A request that no
route fits otherwise is given the routes that fit it in part, as candidates. The candidates come with a note that their
prefix was not read and that which one answers is not known, and no code is walked (`js/test/routes-partial.test.js`).

## Left for preview.4

The retrieval, harvesting and correlation causes above, without raising the answers' budgets across the board. Each
goes the usual way: a sandbox check that fails first, then the fix, then held-out keys of projects not looked at.

## Sensitive data

The files here hold facts about public open-source projects, with their file names and lines. They hold no
answers' text, no store contents, no paths of this machine and no values of settings. Checked before they were
added: no home folder, user name, e-mail address, token or key in them.
