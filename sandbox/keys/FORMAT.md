# Answer keys

An answer key lists what a right answer to a question must contain, and what it must not claim. Keys are written by reading
the project's source code, never from Contexus's output, so a mistake the tool makes can never become the expected answer.
`node sandbox/run.mjs keys` asks `contexus brief` each question and reports every missing fact and every wrong claim.

One file per project: `sandbox/keys/<project>.json`.

```json
{
  "project": "node-express-realworld",
  "commit": "30b68e1",
  "questions": [
    {
      "id": "node-express-realworld-1",
      "question": "What happens when someone deletes an article?",
      "ask": "DELETE /api/articles/{}",
      "must": [
        { "about": "route", "fact": "DELETE /api/articles/:slug is answered by the router handler", "names": ["DELETE /api/articles/{}"], "file": "src/app/routes/article/article.controller.ts", "line": 120 },
        { "about": "check", "fact": "auth.required rejects a request without a signed-in user", "names": ["auth.required", "required"], "file": "src/app/routes/auth.ts", "line": 20 },
        { "about": "table", "fact": "deletes rows from Article", "names": ["Article"], "file": "src/prisma/schema.prisma", "line": 30 }
      ],
      "mustNot": [
        { "fact": "it does not delete comments itself", "names": ["Comment"] }
      ]
    }
  ]
}
```

- `engine`: `"dotnet"` for a project the .NET tool reads (C#, F#, VB); left out, the JavaScript and TypeScript tool reads it.
- `ask`: exactly what is passed to `contexus brief`. A route is `VERB /full/path`, every variable part written `{}`, with any
  prefix the app adds (a global prefix, a router mounted under a path). Or a function or method name, as declared.
- `about`: `route` (what answers it), `sender` (a page or component in this repository that sends the request), `check` (code that
  decides whether the request may go on: sign-in, permission, ownership), `work` (the function that does the main work),
  `table` (a table it reads or changes, with `op`: `reads`, `adds`, `changes` or `deletes`), `setting` (an environment variable
  read on the way), `outside` (a call to a service outside this repository), `caller` (other code that runs the same work).
- `names`: any one of them showing in the answer counts. Use the names as written in the code; for a table, the model name and
  the table name if they differ.
- `file`, `line`: where the code proves the fact, relative to the project folder.
- `mustNot`: things the code does not support, or that are only decided when the app runs and so must not be stated as known.

## Other kinds of question

A question may have a `type`; left out, it is `route`, as above. Keys of the other types go in `<project>.scenarios.json`, so the
route numbers stay comparable from run to run.

- `table`: "What adds, changes and deletes rows in `orders`, and from where?" `ask` is the table as the code names it (the model
  name or the table name). Facts: `route` (a route whose handling changes the table: its `VERB /path` key only), `sender` (a page
  or a job that leads to that change), `work` (the function that writes the rows), `reader` (a function or route that reads
  them), `cascade` (a table whose rows the database deletes with these, or that deletes these), `relation` (a table it points
  to by a key).
- `change`: "If `X` changes, what else is affected?" `ask` is a function or method name, as declared. Facts: `caller` (code
  that calls it directly), `route` (a route whose handling reaches it), `sender` (a page, job, event or schedule that leads to
  it), `table` (a table it changes, with `op`). `mustNot`: same-named code elsewhere that does not reach it.
- `overview`: "What is this application, and what are its main parts?" `ask` is `""`: `contexus brief` with no name. Facts:
  `framework` (the web framework, as named in the code or package file: `Next.js`, `NestJS`, `ASP.NET Core`), `database` (the
  database library or engine: `Prisma`, `PostgreSQL`), `area` (a main part of the app, named by its route prefix such as
  `/api/websites`), `table` (one of the tables most of the app works with), `outside` (a service outside the repository it
  calls), `setting` (a setting it cannot start without).
