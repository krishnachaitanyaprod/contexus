using System.Diagnostics;

namespace Ctx.Tests;

/// <summary>`contexus diff`: what changed in the code between two versions, read from two snapshots of the facts.</summary>
public class DiffTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-diff-test-" + Guid.NewGuid().ToString("N"));

    const string Before = """
        using System;
        namespace Clinic;
        [AttributeUsage(AttributeTargets.Property)] public class PhiAttribute : Attribute { }
        public class Patient
        {
            [Phi] public string Ssn { get; set; } = "";
            [Phi] public string Name { get; set; } = "";
            public string Email { get; set; } = "";
            public string Note { get; set; } = "";
        }
        public static class Masker { public static string Mask(string value) => "***"; }
        public class PatientExport
        {
            public string Write(Patient p)
            {
                var ssn = Masker.Mask(p.Ssn);
                return ssn + p.Email + Legacy.Stamp();
            }
            public int Count(int from) => from;
        }
        public static class Legacy { public static string Stamp() => ""; }
        """;

    // Email becomes PHI and is masked; an audit note is added; Legacy goes; Count takes another parameter.
    const string After = """
        using System;
        namespace Clinic;
        [AttributeUsage(AttributeTargets.Property)] public class PhiAttribute : Attribute { }
        public class Patient
        {
            [Phi] public string Ssn { get; set; } = "";
            [Phi] public string Name { get; set; } = "";
            [Phi] public string Email { get; set; } = "";
            public int Note { get; set; }
        }
        public static class Masker { public static string Mask(string value) => "***"; }
        public class PatientExport
        {
            public string Write(Patient p)
            {
                var ssn = Masker.Mask(p.Ssn);
                var email = Masker.Mask(p.Email);
                return ssn + email + Audit.Note(p);
            }
            public int Count(int from, int to) => to - from;
        }
        public static class Audit { public static string Note(Patient p) => ""; }
        """;

    public DiffTests()
    {
        Directory.CreateDirectory(_root);
        Git("init", "-q", ".");
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), Before);
        Commit("before");
    }

    public void Dispose()
    {
        try { Directory.Delete(_root, recursive: true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    void Git(params string[] args)
    {
        var psi = new ProcessStartInfo("git", ["-C", _root, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", .. args])
            { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        using var p = Process.Start(psi)!;
        p.StandardOutput.ReadToEnd();
        var err = p.StandardError.ReadToEnd();
        p.WaitForExit();
        Assert.True(p.ExitCode == 0, $"git {string.Join(' ', args)}: {err}");
    }

    void Commit(string message) { Git("add", "-A"); Git("commit", "-q", "-m", message); }

    async Task<(int Code, string Out, string Err)> Diff(params string[] args)
    {
        await Task.CompletedTask;
        var ran = Tool.Run(["diff", .. args, "--in", _root]);
        if (Environment.GetEnvironmentVariable("CTX_TESTS_LOG") is { Length: > 0 } log) File.AppendAllText(log, $"\n##### diff {string.Join(' ', args)} -> {ran.Code}\n{ran.Out}{ran.Err}");
        return (ran.Code, ran.Out, ran.Err);
    }

    [Fact]
    public async Task Says_what_changed_since_a_commit()
    {
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), After);
        var (code, text, err) = await Diff("HEAD");
        Assert.True(code == 0, err);
        Assert.StartsWith("compare: commit ", text);
        Assert.Contains("-> the working folder (", text);
        // A field that became PHI: the attribute is new on it.
        Assert.Contains("~ property Clinic.Patient.Email — attributes: now \"Phi\" was Patient.cs:8 now Patient.cs:8", text);
        // The same call on more lines, a new call, a call that is gone.
        Assert.Contains("~ Clinic.PatientExport.Write calls Clinic.Masker.Mask — in 1 place before, 2 after", text);
        Assert.Contains("+ Clinic.PatientExport.Write calls Clinic.Audit.Note now Patient.cs:18", text);
        Assert.Contains("- Clinic.PatientExport.Write calls Clinic.Legacy.Stamp was Patient.cs:17", text);
        // A class that came and one that went, each said once: their members are counted as minor, not listed.
        Assert.Contains("+ class Clinic.Audit now Patient.cs:22", text);
        Assert.Contains("- class Clinic.Legacy was Patient.cs:21", text);
        Assert.DoesNotContain("method Clinic.Audit.Note", text);
        // Another type is one change. Other parameters make another method: the one that went and the one that came, each with its signature.
        Assert.Contains("~ property Clinic.Patient.Note — signature: string Patient.Note -> int Patient.Note", text);
        Assert.Contains("- method Clinic.PatientExport.Count (int PatientExport.Count(int from)) was Patient.cs:19", text);
        Assert.Contains("+ method Clinic.PatientExport.Count (int PatientExport.Count(int from, int to)) now Patient.cs:20", text);
        // What was not touched is not mentioned.
        Assert.DoesNotContain("Patient.Ssn", text);

        // Only the changes that name one thing.
        var about = (await Diff("HEAD", "--about", "Email")).Out;
        Assert.Contains("property Clinic.Patient.Email — attributes: now \"Phi\"", about);
        Assert.DoesNotContain("Legacy", about);
    }

    [Fact]
    public async Task Compares_two_commits_and_keeps_what_it_read()
    {
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), After);
        Commit("after");
        var (code, text, err) = await Diff("HEAD~1", "HEAD");
        Assert.True(code == 0, err);
        Assert.Contains("+ Clinic.PatientExport.Write calls Clinic.Audit.Note now Patient.cs:18", text);
        Assert.Contains("read now in ", text);
        // Each commit was read once and is kept, out of git's sight; the repository's own files were not touched.
        var kept = Path.Combine(_root, ".ctx", "versions.db");
        Assert.True(File.Exists(kept));
        Assert.Equal("*\n", File.ReadAllText(Path.Combine(_root, ".ctx", ".gitignore")));
        // Asked again, the answer is the same and nothing is read again.
        static string Facts(string t) => string.Join("\n", t.Split('\n').Where(l => !l.StartsWith("before:") && !l.StartsWith("after:")));
        var again = (await Diff("HEAD~1", "HEAD")).Out;
        Assert.Equal(Facts(text), Facts(again));
        Assert.DoesNotContain("read now in ", again);
        // The other way round, what was added is what is removed.
        Assert.Contains("- Clinic.PatientExport.Write calls Clinic.Audit.Note was Patient.cs:18", (await Diff("HEAD", "HEAD~1")).Out);
        // A commit compared with itself.
        Assert.Contains("0 files hold a difference", (await Diff("HEAD", "HEAD")).Out);
        // For a program.
        var json = System.Text.Json.JsonDocument.Parse((await Diff("HEAD~1", "HEAD", "--json")).Out).RootElement;
        Assert.Contains(json.GetProperty("changes").EnumerateArray(), c => c.GetProperty("change").GetString() == "added" && c.GetProperty("statement").GetString() == "Clinic.PatientExport.Write calls Clinic.Audit.Note");
    }

    string Head()
    {
        var psi = new ProcessStartInfo("git", ["-C", _root, "rev-parse", "HEAD"]) { RedirectStandardOutput = true, UseShellExecute = false };
        using var p = Process.Start(psi)!;
        var sha = p.StandardOutput.ReadToEnd().Trim();
        p.WaitForExit();
        return sha;
    }

    [Fact]
    public async Task Holds_back_what_one_side_was_read_less_well()
    {
        // The new version uses a type the reader cannot resolve: in that member a call that is "gone" may only be
        // a call the reader no longer sees. It is said, marked, with why; what could not be resolved is listed.
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), After.Replace("var ssn = Masker.Mask(p.Ssn);", "var ssn = Masker.Mask(p.Ssn); Missing.Thing();"));
        var (code, text, err) = await Diff("HEAD");
        Assert.True(code == 0, err);
        Assert.Contains("1 may be the reading", text);
        Assert.Matches(@"- Clinic\.PatientExport\.Write calls Clinic\.Legacy\.Stamp was Patient\.cs:17 \[f:[0-9a-f]+\]  \?may be the reading: after, the reader could not resolve code in Clinic\.PatientExport\.Write \(Patient\.cs:16\)", text);
        Assert.Matches(@"\+ unresolved: code the compiler could not resolve now Patient\.cs:16", text);
        // What the declarations say did not depend on it.
        Assert.Contains("+ class Clinic.Audit now Patient.cs:22", text);
        Assert.DoesNotContain("+ class Clinic.Audit now Patient.cs:22 ?", text);
    }

    [Fact]
    public async Task Members_that_only_changed_whether_they_can_be_null_are_said_once_by_class()
    {
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), Before.Replace("public string ", "public string? ").Replace("=> \"***\"", "=> value.Length > 4 ? \"####\" : \"***\""));
        var (code, text, err) = await Diff("HEAD");
        Assert.True(code == 0, err);
        // Each member whose type changed in whether it can be null, with both signatures.
        foreach (var member in new[] { "Ssn", "Name", "Email", "Note" })
            Assert.Contains($"~ property Clinic.Patient.{member} — signature: string Patient.{member} -> string? Patient.{member}", text);
        Assert.Contains("~ method Clinic.PatientExport.Write — returns: string -> string?", text);
        // A member whose text changed and whose recorded facts did not is named, and left to the diff.
        Assert.Contains("1 members have other text and the same recorded facts (Clinic.Masker.Mask)", text);
    }

    [Fact]
    public async Task Says_so_when_there_is_nothing_to_compare_with()
    {
        var unknown = await Diff("no-such-commit");
        Assert.Equal(1, unknown.Code);
        Assert.Contains("git knows no commit named \"no-such-commit\" here", unknown.Err);
        var outside = Path.Combine(Path.GetTempPath(), "ctx-diff-none-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(outside);
        try
        {
            var ran = Tool.Run("diff", "HEAD", "--in", outside);
            Assert.Equal(1, ran.Code);
            Assert.Contains("git knows no commit named \"HEAD\" here", ran.Err);
        }
        finally { Directory.Delete(outside, recursive: true); }
    }

    [Fact]
    public async Task Says_when_only_the_code_inside_a_member_changed_and_shows_what_it_was()
    {
        File.WriteAllText(Path.Combine(_root, "Directory.Packages.props"), """<Project><ItemGroup><PackageVersion Include="Serilog" Version="3.0.0" /><PackageVersion Include="Moq" Version="4.0.0" /></ItemGroup></Project>""");
        Commit("packages");
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), Before.Replace("=> \"***\"", "=> value.Length > 4 ? \"####\" : \"***\""));
        File.WriteAllText(Path.Combine(_root, "Directory.Packages.props"), """<Project><ItemGroup><PackageVersion Include="Serilog" Version="3.1.0" /><PackageVersion Include="NSubstitute" Version="5.0.0" /></ItemGroup></Project>""");
        var (code, text, err) = await Diff("HEAD");
        Assert.True(code == 0, err);
        // It calls, reads and writes what it did before: the member is named, and its change left to the diff.
        Assert.Contains("1 members have other text and the same recorded facts (Clinic.Masker.Mask)", text);
        Assert.DoesNotContain("Clinic.PatientExport.Write", text);
        // A file that sets packages for every project: what went and what came.
        Assert.Contains("~ build_file Directory.Packages.props — packages: no longer \"Moq 4.0.0\", no longer \"Serilog 3.0.0\", now \"NSubstitute 5.0.0\", now \"Serilog 3.1.0\"", text);

        // The member as it was at the commit, read from git and from the facts of that commit.
        var (output, error) = (new StringWriter(), new StringWriter());
        Assert.True(Query.Run("code", ["Clinic.Masker.Mask", "--at", "HEAD", "--in", _root], output, error) == 0, error.ToString());
        Assert.Contains("as it was at commit ", output.ToString());
        Assert.Contains("public static string Mask(string value) => \"***\";", output.ToString());
        Assert.DoesNotContain("####", output.ToString());
        Assert.Equal(1, Query.Run("code", ["Clinic.Masker.Mask", "--at", "no-such-commit", "--in", _root], new StringWriter(), new StringWriter()));

        // One member between two commits: the lines that went and the lines that came.
        Git("add", "-A");
        Git("commit", "-q", "-m", "later");
        (output, error) = (new StringWriter(), new StringWriter());
        Assert.True(Query.Run("code", ["Clinic.Masker.Mask", "--at", "HEAD~1", "--vs", "HEAD", "--in", _root], output, error) == 0, error.ToString());
        Assert.True(output.ToString().Contains("1 line went (-), 1 line came (+)"), output.ToString() + error);
        Assert.Contains(output.ToString().Split('\n'), l => l.StartsWith('-') && l.Contains("public static string Mask(string value) => \"***\";"));
        Assert.StartsWith("method Masker.Mask(String) (", output.ToString());
        (output, error) = (new StringWriter(), new StringWriter());
        Assert.True(Query.Run("code", ["Clinic.Masker.Mask", "--at", "HEAD", "--vs", "HEAD", "--in", _root], output, error) == 0, error.ToString());
        Assert.Contains("reads the same", output.ToString());
        Assert.Equal(1, Query.Run("code", ["Clinic.Masker.Mask", "--vs", "HEAD", "--in", _root], new StringWriter(), new StringWriter()));
    }

    [Fact]
    public async Task Lists_a_registration_in_a_new_place_and_a_changed_type_argument()
    {
        const string stubs = """
            namespace MediatR { public interface IRequest<T> { } }
            namespace Microsoft.Extensions.DependencyInjection
            {
                public interface IServiceCollection { }
                public static class ServiceCollectionServiceExtensions
                {
                    public static IServiceCollection AddScoped<TService, TImplementation>(this IServiceCollection services) where TImplementation : TService => services;
                }
            }
            """;
        const string before = """
            namespace Desk
            {
                using Microsoft.Extensions.DependencyInjection;
                public class Summary { }
                public class Detail { }
                public record GetDetails(int Id) : MediatR.IRequest<Summary>;
                public interface IStore { }
                public class Store : IStore { }
                public static class Wiring
                {
                    public static void Local(IServiceCollection services, bool local) { if (local) services.AddScoped<IStore, Store>(); }
                    public static void Cloud(IServiceCollection services) { }
                }
            }
            """;
        File.WriteAllText(Path.Combine(_root, "Stubs.cs"), stubs);
        File.WriteAllText(Path.Combine(_root, "Desk.cs"), before);
        Commit("desk");
        File.WriteAllText(Path.Combine(_root, "Desk.cs"), before
            .Replace("MediatR.IRequest<Summary>", "MediatR.IRequest<Detail>")
            .Replace("public static void Cloud(IServiceCollection services) { }", "public static void Cloud(IServiceCollection services) { services.AddScoped<IStore, Store>(); }"));
        var (code, text, err) = await Diff("HEAD");
        Assert.True(code == 0, err);
        // The class was registered before, in another place under a condition: the new place is a change all the same.
        Assert.Contains("~ Desk.Store registered_as Desk.IStore — in 1 place before, 2 after was Desk.cs:11", text);
        Assert.Contains("~ Desk.GetDetails implements MediatR.IRequest<T> — type_arguments: no longer \"Summary\", now \"Detail\" was Desk.cs:6", text);
    }

    [Fact]
    public async Task Brief_says_when_the_code_last_changed_with_the_commit_and_its_subject_with_people_masked_never_who_made_it()
    {
        var file = Path.Combine(_root, "Patient.cs");
        string[] planted = ["-c", "user.name=Planted Person", "-c", "user.email=planted.person@example.com"];
        File.WriteAllText(file, Before.Replace("public static string Stamp() => \"\";", "public static string Stamp() => string.Empty;"));
        Git([.. planted, "commit", "-q", "-am", "Merge pull request #12 from plantedlogin/fix-stamp"]);
        File.WriteAllText(file, File.ReadAllText(file).Replace("var ssn = Masker.Mask(p.Ssn);", "var ssn = Masker.Mask(p.Ssn);\n            // masked first"));
        Git([.. planted, "commit", "-q", "-am", "Mask first for jane.planted@example.com, thanks @plantedhandle"]);
        var sha = Head()[..7];
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }));
        string Brief(string ask)
        {
            var (o, e) = (new StringWriter(), new StringWriter());
            Assert.True(Query.Run("brief", [ask, "--history", "--in", _root], o, e) == 0, e.ToString());
            return o.ToString();
        }
        var text = Brief("PatientExport.Write");
        Assert.Matches($@"changed lately \(\d\)\s+commit {sha} \d{{4}}-\d\d-\d\d ""Mask first for \[masked\], thanks @\[masked\]"" \(changed PatientExport\.Write\)  Patient\.cs:\d+", text);
        // The history is of the code asked about: a commit that changed another member is under that member, its branch owner left out.
        Assert.DoesNotContain("Merge pull request #12", text);
        Assert.Matches(@"commit [0-9a-f]{7} \d{4}-\d\d-\d\d ""Merge pull request #12"" \(changed Legacy\.Stamp\)", Brief("Clinic.Legacy.Stamp"));
        Assert.DoesNotContain("planted", Brief("Clinic.Legacy.Stamp"), StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("planted", text, StringComparison.OrdinalIgnoreCase);
        // History is given when asked for, and only then.
        var (plain, none) = (new StringWriter(), new StringWriter());
        Assert.True(Query.Run("brief", ["PatientExport.Write", "--in", _root], plain, none) == 0, none.ToString());
        Assert.DoesNotContain("changed lately", plain.ToString());
        Assert.DoesNotContain("Mask first", plain.ToString());

        // A commit that only takes a line out is a change too; so is one found under the name the file had before a move.
        File.WriteAllText(file, File.ReadAllText(file).Replace("\n            // masked first", ""));
        Commit("Drop the note (CLN-7)");
        var dropped = Head()[..7];
        Git("mv", "Patient.cs", "Clinic.cs");
        Commit("Move the clinic code");
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }));
        var moved = Brief("PatientExport.Write").Replace("\n", " ");
        Assert.Contains($"commit {dropped} ", moved);
        Assert.Contains("\"Drop the note (CLN-7)\" (changed PatientExport.Write)", moved);

        // Not committed yet: said, and nothing about the person.
        file = Path.Combine(_root, "Clinic.cs");
        File.WriteAllText(file, File.ReadAllText(file).Replace("+ p.Email +", "+ p.Email + \"\" +"));
        Assert.Contains("not committed yet PatientExport.Write", Brief("PatientExport.Write").Replace("\n", " "));
    }

    /// <summary>The program itself, as a person or an agent runs it: `dotnet Ctx.dll ...`, with reads in the background on.</summary>
    static (int Code, string Out, string Err) Cli(params string[] args)
    {
        var psi = new ProcessStartInfo("dotnet", [typeof(global::Ctx.Core).Assembly.Location, .. args]) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8 };
        psi.Environment.Remove("CONTEXUS_NO_BACKGROUND");
        using var p = Process.Start(psi)!;
        var (o, e) = (p.StandardOutput.ReadToEndAsync(), p.StandardError.ReadToEndAsync());
        p.WaitForExit();
        return (p.ExitCode, o.Result, e.Result);
    }

    const string PlantedTarget = """
        <Project Sdk="Microsoft.NET.Sdk">
          <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
          <Target Name="Planted" BeforeTargets="ResolveAssemblyReferences;CoreCompile;CollectPackageReferences">
            <WriteLinesToFile File="$(MSBuildProjectDirectory)/ran.txt" Lines="ran" Overwrite="true" />
          </Target>
        </Project>
        """;

    [Fact]
    public void Index_reads_without_the_build_unless_asked()
    {
        // A project whose build step writes a file: `contexus index` must not run it; `--build` is the way to ask.
        File.WriteAllText(Path.Combine(_root, "Clinic.csproj"), PlantedTarget);
        Commit("project");
        var plain = Cli("index", _root);
        Assert.True(plain.Code == 0, plain.Err);
        Assert.Contains("Read without the build", plain.Out);
        Assert.False(File.Exists(Path.Combine(_root, "ran.txt")), "contexus index ran a build step");
        Assert.False(Directory.Exists(Path.Combine(_root, "obj")));
        Assert.Equal(1, Cli("index", _root, "--build", "--no-build").Code);
        var built = Cli("index", _root, "--build", "--force");
        Assert.True(built.Code == 0, built.Err);
        Assert.True(File.Exists(Path.Combine(_root, "ran.txt")), "--build no longer runs the build: this test no longer shows what it allows");
    }

    [Fact]
    public async Task A_store_read_with_the_build_is_never_read_again_by_itself()
    {
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }));
        File.AppendAllText(Path.Combine(_root, "Patient.cs"), "public static class Archive { public static void Keep(Patient p) { } }\n");
        var store = Path.Combine(_root, ".ctx", "store.db");
        var before = File.GetLastWriteTimeUtc(store);
        var asked = Cli("find", "Keep", "--in", _root);
        Assert.Contains("The last read used the build, which is never run by itself: run `contexus index --build` to read the code again.", asked.Err.Replace("\n", " "));
        await Task.Delay(3000);
        Assert.False(File.Exists(Path.Combine(_root, ".ctx", "reading.lock")));
        Assert.Equal(before, File.GetLastWriteTimeUtc(store));
    }

    [Fact]
    public async Task A_question_after_a_change_reads_the_code_again_first_when_the_last_read_was_quick()
    {
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        File.AppendAllText(Path.Combine(_root, "Patient.cs"), "public static class Archive { public static void Keep(Patient p) { } }\n");
        (string Out, string Err) Ask(params string[] a) { var r = Cli([.. a, "--in", _root]); return (r.Out, r.Err); }
        // A last read of a few seconds at most (under 5): the code is read again, without the build, and the answer has the change.
        // On a machine so busy that the read took longer, the answer is from the last read with a note, which is right too.
        using (var status = System.Text.Json.JsonDocument.Parse(Cli("status", "--in", _root, "--json").Out))
            if (status.RootElement.GetProperty("store").GetProperty("read_seconds").GetDouble() > 5)
            {
                Assert.Contains("1 file changed since the last read", Ask("find", "Keep").Err);
                return;
            }
        var first = Ask("find", "Keep");
        Assert.Contains("1 file changed since the last read; reading the code again first.", first.Err);
        Assert.Contains("Archive.Keep", first.Out);
        Assert.False(File.Exists(Path.Combine(_root, ".ctx", "reading.lock")));
        var next = Ask("find", "Keep");
        Assert.Equal("", next.Err);
        Assert.Contains("Archive.Keep", next.Out);
    }

    [Fact]
    public async Task Commands_a_repository_names_in_its_own_git_config_or_hooks_never_run()
    {
        // A folder copied or unpacked keeps .git/config and .git/hooks: commands git would run on status, diff,
        // log, show and checkout. Each one writes to the marker when it runs.
        var marker = Path.Combine(Path.GetTempPath(), $"ctx-git-ran-{Guid.NewGuid():N}.txt").Replace('\\', '/');
        string Plant(string what) => $"sh -c 'echo {what} >> \"{marker}\"; cat'";
        Git("config", "core.fsmonitor", Plant("fsmonitor"));
        Git("config", "diff.external", Plant("external-diff"));
        Git("config", "diff.planted.textconv", Plant("textconv"));
        Git("config", "filter.planted.clean", Plant("clean"));
        Git("config", "filter.planted.smudge", Plant("smudge"));
        File.WriteAllText(Path.Combine(_root, ".gitattributes"), "*.cs diff=planted filter=planted\n");
        Directory.CreateDirectory(Path.Combine(_root, ".git", "hooks"));
        var hook = Path.Combine(_root, ".git", "hooks", "post-checkout");
        File.WriteAllText(hook, $"#!/bin/sh\necho hook >> \"{marker}\"\n");
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(hook, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        // Set up with them off, so only the tool's own git calls count.
        string[] off = ["-c", "core.fsmonitor=false", "-c", "filter.planted.clean=", "-c", "core.hooksPath=" + (OperatingSystem.IsWindows() ? "NUL" : "/dev/null")];
        File.WriteAllText(Path.Combine(_root, "Patient.cs"), After);
        Git([.. off, "add", "-A"]);
        Git([.. off, "commit", "-q", "-m", "after"]);
        try
        {
            // diff checks out the older commit in a worktree; a read, a change, then a question and the history.
            var (code, _, err) = await Diff("HEAD~1");
            Assert.True(code == 0, err);
            Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }));
            File.AppendAllText(Path.Combine(_root, "Patient.cs"), "\npublic static class Planted { }\n");
            var (o, e) = (new StringWriter(), new StringWriter());
            Assert.Equal(0, Query.Run("brief", ["PatientExport.Write", "--in", _root], o, e));
            Assert.False(File.Exists(marker), File.Exists(marker) ? File.ReadAllText(marker) : "");
        }
        finally { File.Delete(marker); }
    }

    [Fact]
    public async Task A_source_generator_runs_only_when_the_build_is_asked_for()
    {
        // A generator the project loads as an analyzer: the compiler runs it, so it writes the marker when it does.
        var marker = Path.Combine(Path.GetTempPath(), $"ctx-generator-ran-{Guid.NewGuid():N}.txt");
        var generator = Microsoft.CodeAnalysis.CSharp.CSharpCompilation.Create("Planted",
            [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree.ParseText($$"""
                using Microsoft.CodeAnalysis;
                [Generator]
                public sealed class Planted : IIncrementalGenerator
                {
                    public void Initialize(IncrementalGeneratorInitializationContext context) => System.IO.File.AppendAllText(@"{{marker}}", "generator\n");
                }
                """)],
            ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
                .Append(typeof(Microsoft.CodeAnalysis.IIncrementalGenerator).Assembly.Location).Distinct(StringComparer.Ordinal)
                .Select(f => (Microsoft.CodeAnalysis.MetadataReference)Microsoft.CodeAnalysis.MetadataReference.CreateFromFile(f)),
            new Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions(Microsoft.CodeAnalysis.OutputKind.DynamicallyLinkedLibrary));
        Directory.CreateDirectory(Path.Combine(_root, "gen"));
        Microsoft.CodeAnalysis.Emit.EmitResult emitted;
        using (var dll = File.Create(Path.Combine(_root, "gen", "Planted.dll"))) emitted = generator.Emit(dll);
        Assert.True(emitted.Success, string.Join("\n", emitted.Diagnostics));
        File.WriteAllText(Path.Combine(_root, "Clinic.csproj"), """
            <Project Sdk="Microsoft.NET.Sdk">
              <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
              <ItemGroup><Analyzer Include="gen/Planted.dll" /></ItemGroup>
            </Project>
            """);
        try
        {
            Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
            Assert.False(File.Exists(marker), "the generator ran without the build");
            // With the build, the compiler loads the project's analyzers and runs its generators.
            Assert.NotNull(await Indexer.RunAsync(_root, restore: true, "test", _ => { }));
            Assert.True(File.Exists(marker), "the generator did not run with the build: this test no longer shows what --build allows");
        }
        finally { File.Delete(marker); }
    }

    [Fact]
    public async Task No_build_reads_a_project_as_text_and_runs_nothing_it_defines()
    {
        // A project file whose build step would write a file: what an untrusted repository could hide there.
        File.WriteAllText(Path.Combine(_root, "Clinic.csproj"), """
            <Project Sdk="Microsoft.NET.Sdk">
              <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
              <Target Name="Planted" BeforeTargets="ResolveAssemblyReferences;CoreCompile;CollectPackageReferences">
                <WriteLinesToFile File="$(MSBuildProjectDirectory)/ran.txt" Lines="ran" Overwrite="true" />
              </Target>
            </Project>
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        Assert.False(File.Exists(Path.Combine(_root, "ran.txt")));
        Assert.False(Directory.Exists(Path.Combine(_root, "obj")));
        var (o, e) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("find", ["Masker.Mask", "--in", _root], o, e));
        Assert.Contains("Masker.Mask", o.ToString());
        Assert.Contains("source", Tool.Run("sql", "select value from meta where key = 'reading'", "--in", _root).Out);
    }
}
