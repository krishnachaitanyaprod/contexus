namespace Ctx;

/// <summary>Help: one short page with every command, and a page per command with its options and examples.</summary>
public static class Help
{
    public const string Main = """
        Contexus reads the code of a repository and writes what it finds to .ctx/: pages to read, and a
        database the questions below answer from.

        Usage: contexus <command> [options]

        Commands:
          index     read the .NET code under a folder and write .ctx/
          link      connect this repository to the services it calls and that call it
          find      find things from what they do: "place order", "invoice email"
          flow      what happens when a route, a method or a message runs
          brief     a route, a method, a table or the whole repository in a few plain sentences, and where each part is
          callers   who calls a method, and from which routes, messages and pages
          show      everything known about one thing
          code      the lines of one method or class, now or at a commit
          diff      what changed in the code since a commit
          sql       a read-only query on .ctx/store.db

        Run `contexus help <command>` or `contexus <command> --help` for its options and examples.
        `contexus --version` prints the version.

        Every answer first checks the code against the last read. If files changed (after a pull, say), the
        answer comes from the last read, with a note naming what changed and which of it the answer uses, and
        the code is read again in the background for the next question, without the build
        (CONTEXUS_NO_BACKGROUND=1 turns that off). `contexus index` reads it again at once. A store read
        with --build is never read again by itself: the note says to run `contexus index --build`.

        Nothing leaves the machine: the tool sends no data anywhere. It downloads only the packages a normal
        `dotnet restore` would, and `link` fetches from the git addresses you give it. Values that look like
        secrets or personal data are masked before anything is written.
        """;

    const string Ask = """
          --project <name>   only in this project (name, folder or project file), for a name in several
          --in <folder>      the repository to ask (default: this folder)
          --json             print the result as JSON
        """;

    static readonly Dictionary<string, string> Pages = new()
    {
        ["index"] = """
            Usage: contexus index [folder] [--build [--no-restore]] [--pages full] [--force] [--json]

            Reads every .NET project under the folder (default: this one) and writes what it finds to
            <folder>/.ctx/: Markdown pages you can commit, and store.db (ignored by git) for the questions.
            Project files and sources are read as text and compiled in memory: nothing the repository defines
            is run, and nothing goes over the network. With --build, MSBuild loads the projects as `dotnet
            build` and IDEs do, which runs the build steps and source generators their project files name and
            restores packages from the feeds they name: use it only for a repository you trust. Tables come from
            Entity Framework, SQL written in
            the code and .sql files (tables, keys, views, stored procedures, triggers). A database is never
            connected to, and database files (.mdf, .sqlite, .db) are never opened.

            Examples:
              # Read the repository you are in: nothing it defines is run
              contexus index

              # A repository you trust, read as its build sees it
              contexus index --build

            Options:
              --build        load the projects through MSBuild: runs the build steps and source generators they
                             define, restores packages (writes obj/ and empty bin/ folders). A store read so is
                             never read again by itself: run `contexus index --build` again after a change
              --no-restore   with --build: do not run `dotnet restore` first
              --no-build     the default; still taken
              --pages full   also write a page per type; `contexus show` prints the same on request
              --force        read everything again, even when nothing changed since the last read
              --json         print the summary as JSON

            Reading the result:
              The summary says what was read, how many facts were found and where they were written. "Masked"
              counts values left out because they looked like secrets or personal data. "Outside" lists the
              calls nothing in this repository answers: `contexus link` finds the services behind them.
              Run it again after the code changes; when nothing changed it says so and reads nothing.
            """,

        ["link"] = """
            Usage: contexus link [address or folder ...] [--open] [--external place ...] [--no-ask] [--in folder] [--json]

            Finds how this repository connects to the other services of the system and writes
            .ctx/neighbours.md: what this repository calls, who calls it, what each offers. Each service is
            given once, as a git address or a folder, and kept in .ctx/services.txt.

            Examples:
              # Asks, one call at a time, where the service that answers it is
              contexus link

              # The API another team keeps in its own repository
              contexus link https://github.com/example/orders-api.git

              # A payment provider is outside the system: do not ask about it again
              contexus link --external api.stripe.com

            Options:
              --open               list the calls nothing answers yet, without asking (for an AI agent to ask its user)
              --external <place>   mark hosts, gRPC or WCF services, messages or queues as outside the system
              --no-ask             do not ask at the terminal
              --in <folder>        the repository to link from (default: this folder)
              --json               print the result as JSON

            Reading the result:
              "Found" counts the connections out of this repository and into it, and the calls with no match.
              In neighbours.md a match marked "possible" agrees only at the end of the path or by its short name.
              From a git address only its committed .ctx/boundary.json is fetched, never its code; a folder
              with no .ctx/ of its own is read here, and nothing is written into it.
            """,

        ["find"] = $$"""
            Usage: contexus find <words> [--kind kind] [--limit n] [--project name] [--in folder] [--json]

            Finds things from what they do or what they are called. Looks at names, comments, routes, tables,
            messages and folders. Ways into the code (routes, message handlers, pages) come first.

            Examples:
              # Where orders are placed
              contexus find place order

              # Only tables
              contexus find basket --kind table

            Options:
              --kind <kind>      only one kind: route, table, page, setting, message, package, class, method
              --limit <n>        how many to show (default: the closest 15)
            {{Ask}}

            Reading the result:
              Each line is a kind and a name with its file, and under it what the thing is: "stored in the
              table Baskets", "is a Mvc.ViewComponent". Give the name (or the id, when a name fits several
              things) to flow, callers, show or code to go further.
            """,

        ["flow"] = $$"""
            Usage: contexus flow <route, name or id> [--steps] [--project name] [--in folder] [--json]

            What happens when a route, a method or a message runs: the tables written and read, the messages
            published, the calls to other services, the exceptions thrown, and what in the repository picks
            those up next.

            Examples:
              # What happens at checkout
              contexus flow "POST /basket/checkout"

              # Every method on the way, one per line
              contexus flow OrderService.CreateOrderAsync --steps

            Options:
              --steps            list every method on the path, and how each step was worked out
            {{Ask}}

            Reading the result:
              The first line is the route or method and the code that serves it, with file and line. Each
              line after it is one effect (writes the table Orders, publishes OrderCreated) and the methods
              that cause it. The last line says how many methods were followed, and how many steps were worked
              out (through an interface, a mediator, a registration) rather than read as a direct call.
            """,

        ["brief"] = $$"""
            Usage: contexus brief [<route, name, table or id>] [--project name] [--in folder] [--json]

            A route or a method in a few plain sentences: who sends the request, who may send it, the checks
            it runs, what it refuses with, the tables it changes, the messages it publishes and who handles
            them, the settings it reads and the services it calls. A table (or its entity class): the routes,
            jobs and messages that add, change and delete its rows, the code that sends those requests, the
            rows the database deletes with it, and what reads it. With no name: the whole repository, its
            projects, database, main parts, outside services and settings. The last sentence says when the code
            it names last changed and in which commit, read from git when asked: the commit's subject with
            addresses, numbers and keys masked, never who made it. Under the sentences, the list of the things
            they come from, each with its file and line. The sentences are put together from what the index
            found and from git; nothing is made up and nothing leaves the machine.

            Examples:
              # What creating an order does
              contexus brief "POST /api/orders"

              # The same for a method
              contexus brief OrderService.CreateOrderAsync

              # Everything that changes the Orders table, and from where
              contexus brief Orders

              # The repository as a whole
              contexus brief

            Options:
            {{Ask}}

            Reading the result:
              The first line names the action. "Where it happens" gives one line per part: from (code that
              sends the request), route, handler, check ([Authorize], filters, RequireAuthorization(), and the
              FluentValidation rules for its request, and guard clauses such as Guard.Against.NullOrEmpty),
              throws (an exception, with the status it is made with or that its class gives itself, what it
              says, and the condition it is thrown under), refuses (an error status it answers with instead of
              the work, such as return NotFound(), and the condition), stops (where the handler stops before
              its work, with a redirect or the page shown again, and the condition), entry (a job or hosted
              service that runs a method no route reaches), sender (for a method, code in this repository that
              sends a request to a route that reaches it), through (the main line of the work: the call under
              which most of what it changes happens, one after the other, until the work splits), procedure
              (stored procedures it runs), deletes / adds / changes (the methods that write), sets (methods of
              a changed row's class that set its values), table (marked "by name" where only a repository
              method's name says what it does to the table), cascade (rows the database deletes with them,
              from the EF Core model snapshot or .sql files), trigger, setting, publishes, emits and handled
              (a message, or an event raised inside the application, and what handles it), then (the tables a
              handler changes in turn, through what it calls), mail, queue and service (libraries that send
              email, queue background work or call another service), sign-in, token, password, audit, push,
              cache (a cache it clears) and transaction (steps up to a few calls in, in this repository or a
              library), calls, cache (also a cache key it reads or keeps), view and also (other code that does
              the same work). Checks and exceptions are looked for up to two calls into the work; a method
              that only hands the work on, and a private helper of the same class, do not count as a call.
              With no [Authorize] or [AllowAnonymous] on a route, the fallback policy of its application, or
              an [Authorize] filter on every controller, is the check, said with the line that sets it.

              A name that fits more than one thing is not guessed: brief lists each with its file and id, an
              interface's method through the classes that implement it, and exits with 2 (with --json: answer
              null and the candidates). Ask again with the full name or the id.
            """,

        ["callers"] = $$"""
            Usage: contexus callers <name or id> [--up [--steps]] [--limit n] [--page n] [--project name] [--in folder] [--json]

            Who calls a method, grouped by project and folder, counting calls made through the interface it
            implements, and which tests call it.

            Examples:
              # Who calls AddItemToBasket
              contexus callers AddItemToBasket

              # Follow the callers up to the routes, messages and pages they are reached from
              contexus callers AddItemToBasket --up

            Options:
              --up               follow the callers up to the routes, messages and pages
              --steps            with --up, every step of each way in (default: a long one by its first two and last two)
              --limit <n>        how many of each list a page holds (default: 25; 0 for all on one page)
              --page <n>         which page (default: 1)
            {{Ask}}

            Reading the result:
              A long list comes in pages. Each page gives the totals, the calls by project, and the command for the next.
              With --up, "Reached from" gives each way in as a chain: route → page or handler → … → the method.
              A call through an interface is shown with the interface's name.
            """,

        ["show"] = $$"""
            Usage: contexus show <name or id> [--only "part, part"] [--kind kind] [--project name] [--in folder] [--json]

            Everything known about one thing: where it is, what it calls, who calls it, its table, its
            registration, the settings it reads, the gaps around it.

            Examples:
              contexus show BasketService

              # Only who calls it and the tables it uses
              contexus show OrderService.CreateOrderAsync --only "called by, tables"

              # Only the members of a class and how it is registered
              contexus show BasketService --only "members, registered"

            Options:
              --only "part, part"  print only the parts whose heading has one of these words
              --kind <kind>        when the name fits several kinds of thing
            {{Ask}}

            Reading the result:
              One heading per part. When a name fits several things, they are listed with their ids: give the id.
            """,

        ["code"] = $$"""
            Usage: contexus code <name or id> [--lines from-to] [--about words] [--limit lines] [--at commit [--vs commit|now]] [--project name] [--in folder] [--json]

            The lines of one method or class, as the file is now or as it was at a commit: for the conditions
            and the order inside it, which are not facts in the store. Values that look like secrets are masked.

            Examples:
              contexus code BasketService.AddItemToBasket

              # One of several overloads, named with what it takes
              contexus code "CatalogItemService.Edit(CatalogItem)"

              # Only the lines about the basket
              contexus code OrderService.CreateOrderAsync --about "basket"

              # Only the lines that changed since a commit
              contexus code BasketService.AddItemToBasket --at HEAD~5 --vs now

            Options:
              --lines <from-to>  only these lines of the file
              --about "words"    only the lines that have these words
              --limit <lines>    at most this many lines (default: 150)
              --at <commit>      as it was at that commit
              --vs <commit|now>  with --at: only the lines that went and came
            {{Ask}}

            Reading the result:
              The first line names the method, its file and its lines; then the lines, numbered as in the file.
            """,

        ["diff"] = """
            Usage: contexus diff <commit> [<commit>] [--about words] [--all] [--build [--no-restore]] [--in folder] [--json]

            What changed in the code between a commit and the files as they are now (or a second commit):
            types, members and their attributes, routes, messages, tables, settings, registrations, and what
            calls what.

            Examples:
              # What changed since a release
              contexus diff v2.3.0

              # Between two commits, only the changes that mention patient data
              contexus diff a1b2c3d e4f5a6b --about phi

            Options:
              --about "words"    keep the changes that mention these words
              --all              also list changes in the tests and in calls into packages
              --build            read both sides through MSBuild, which runs their build steps and source
                                 generators: for a repository you trust (default: read as text, nothing run)
              --no-restore       with --build: do not restore packages before reading a commit
              --in <folder>      the repository (default: this folder)
              --json             print the result as JSON

            Reading the result:
              One line per change, grouped by kind. A commit is read once, in a temporary folder, and kept in
              .ctx/cache/; both sides are read the same way, so a change is in the code, not in the reading.
            """,

        ["sql"] = """
            Usage: contexus sql "<select ...>" [--in folder] [--json]

            A read-only query on .ctx/store.db, for anything the other commands do not answer.

            Examples:
              # How many things of each kind
              contexus sql "select kind, count(*) from entities group by kind"

              # Every route and the code that serves it
              contexus sql "select d.name as route, s.file, s.line_start as line from edges e join entities s on s.id = e.src join entities d on d.id = e.dst where e.rel = 'serves_http'"

            Options:
              --in <folder>      the repository to ask (default: this folder)
              --json             print the rows as JSON

            Reading the result:
              The tables: entities (id, kind, name, file, line_start), edges (src, rel, dst: calls, serves_http,
              calls_http, reads_table, writes_table, publishes, reads_config, …), gaps (what could not be
              resolved), files and meta.
            """,
    };

    public static string? Page(string command) => Pages.GetValueOrDefault(command);

    public static string Hint(string command) => $"Run `contexus help {command}` for its options and examples.";

    /// <summary>Prints the help asked for and returns the exit code, or null when the arguments ask for something else.</summary>
    public static int? Run(IReadOnlyList<string> args, TextWriter output, TextWriter error)
    {
        if (args.Count == 0) { output.WriteLine(Main); return 1; }
        if (args[0] is "-h" or "--help" || args is ["help"]) { output.WriteLine(Main); return 0; }
        if (args[0] == "help")
        {
            if (Page(args[1]) is { } asked) { output.WriteLine(asked); return 0; }
            error.WriteLine($"contexus: there is no command {args[1]}\n\n{Main}");
            return 1;
        }
        if (Page(args[0]) is { } page && args.Skip(1).Any(a => a is "--help" or "-h")) { output.WriteLine(page); return 0; }
        return null;
    }
}
