using System.Diagnostics;

namespace Ctx;

/// <summary>
/// Everything after reading the code is one implementation, the same for every language: the store put together from
/// each reader's part, the pages, the links, the answers and the history. It is the JavaScript package, run with
/// Node.js. This tool reads .NET code (harvest) and hands every other command to it, naming itself as the .NET reader.
/// </summary>
public static class Core
{
    public const string NodeNeeded = "22.13";

    /// <summary>
    /// The core's entry file: where the person put it (CONTEXUS_CORE: the file or the package folder), the copy that
    /// comes with this tool, or, for a build inside a checkout, the checkout's own. Never a file of the repository read.
    /// </summary>
    public static string? Entry()
    {
        static string? In(string folder)
        {
            var bin = Path.Combine(folder, "bin", "contexus.js");
            return File.Exists(bin) && File.Exists(Path.Combine(folder, "dist", "cli.js")) ? bin : null;
        }
        var named = Environment.GetEnvironmentVariable("CONTEXUS_CORE");
        if (!string.IsNullOrEmpty(named)) return File.Exists(named) ? Path.GetFullPath(named) : Directory.Exists(named) ? In(Path.GetFullPath(named)) : null;
        if (In(Path.Combine(AppContext.BaseDirectory, "core")) is { } bundled) return bundled;
        // The installed package carries one copy for all its builds: tools/core, two folders above tools/<framework>/any.
        if (In(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "core"))) is { } shared) return shared;
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "src", "Ctx", "Ctx.csproj")) && In(Path.Combine(dir.FullName, "js")) is { } checkout) return checkout;
        return null;
    }

    /// <summary>How this program is started again, for the core to run as the .NET reader: the dll, or the program itself.</summary>
    public static string Self()
    {
        var dll = Path.Combine(AppContext.BaseDirectory, "Ctx.dll");
        return File.Exists(dll) ? dll : Environment.ProcessPath ?? dll;
    }

    /// <summary>Runs the command in the core with this terminal's input and output, and gives its exit code.</summary>
    public static int Run(IReadOnlyList<string> args, TextWriter error)
    {
        if (Entry() is not { } entry)
        {
            error.WriteLine("contexus-dotnet: the part of the tool that works from the store was not found beside this program. Install it again (dotnet tool update -g Contexus), or set CONTEXUS_CORE to the folder of the contexus package.");
            return 2;
        }
        var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("CONTEXUS_NODE") is { Length: > 0 } node ? node : "node") { UseShellExecute = false };
        start.ArgumentList.Add(entry);
        foreach (var a in args) start.ArgumentList.Add(a);
        // The reader the core runs for .NET code is this build, so the store names the build that answered.
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("CONTEXUS_DOTNET"))) start.Environment["CONTEXUS_DOTNET"] = Self();
        start.Environment["CONTEXUS_COMMAND"] = "contexus-dotnet";
        try
        {
            using var p = Process.Start(start)!;
            p.WaitForExit();
            return p.ExitCode;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            error.WriteLine($"contexus-dotnet: Node.js was not found. Reading .NET code needs only the .NET SDK; the store, the pages and the answers are made by the part of the tool that runs on Node.js {NodeNeeded} or newer (https://nodejs.org). With it installed, run the command again.");
            return 2;
        }
    }
}
