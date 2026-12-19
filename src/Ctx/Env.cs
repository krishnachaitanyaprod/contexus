using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

namespace Ctx;

/// <summary>What the tool needs from the machine it runs on, found without assuming how .NET was installed.</summary>
public static class Env
{
    /// <summary>The folder .NET is installed in: the one this process runs from, so the SDK we call is
    /// the one that started us even when `dotnet` is not on PATH.</summary>
    public static string? DotnetRoot { get; } = FindRoot();

    public static string Dotnet { get; } = FindDotnet();

    static string Exe => OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet";

    static string? FindRoot()
    {
        // <root>/shared/Microsoft.NETCore.App/<version>/
        try
        {
            var dir = Path.GetFullPath(Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(), "..", "..", ".."));
            if (File.Exists(Path.Combine(dir, Exe))) return dir;
        }
        catch (Exception) { /* fall through to the environment */ }
        var env = Environment.GetEnvironmentVariable("DOTNET_ROOT");
        return !string.IsNullOrEmpty(env) && File.Exists(Path.Combine(env, Exe)) ? env : null;
    }

    static string FindDotnet()
    {
        var host = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH");
        if (!string.IsNullOrEmpty(host) && File.Exists(host)) return host;
        return DotnetRoot != null ? Path.Combine(DotnetRoot, Exe) : "dotnet";
    }

    /// <summary>Call once at start: the same output whatever the machine's language, and child processes
    /// (MSBuild, restore) find the same `dotnet` we run on.</summary>
    public static void Prepare()
    {
        CultureInfo.DefaultThreadCurrentCulture = CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.InvariantCulture;
        CultureInfo.CurrentCulture = CultureInfo.CurrentUICulture = CultureInfo.InvariantCulture;
        Environment.SetEnvironmentVariable("DOTNET_CLI_UI_LANGUAGE", "en");
        Environment.SetEnvironmentVariable("DOTNET_NOLOGO", "1");
        if (DotnetRoot == null) return;
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        if (!path.Split(Path.PathSeparator).Contains(DotnetRoot, StringComparer.OrdinalIgnoreCase))
            Environment.SetEnvironmentVariable("PATH", DotnetRoot + Path.PathSeparator + path);
    }

    /// <summary>Runs `dotnet` with the arguments; returns the exit code and all output, or null when it could not start.</summary>
    public static (int Code, string Output)? Run(string workingDir, TimeSpan timeout, params string[] arguments)
    {
        try
        {
            var psi = new ProcessStartInfo(Dotnet, arguments)
            {
                WorkingDirectory = workingDir, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false,
            };
            using var proc = Process.Start(psi)!;
            var stdout = proc.StandardOutput.ReadToEndAsync();
            var stderr = proc.StandardError.ReadToEndAsync();
            if (!proc.WaitForExit(timeout)) { proc.Kill(true); return (-1, "timed out"); }
            return (proc.ExitCode, stdout.Result + stderr.Result);
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or InvalidOperationException) { return null; }
    }
}

/// <summary>How long each phase of a run takes, written to stderr when CONTEXUS_TIMING=1.</summary>
public static class Timing
{
    static readonly bool On = Environment.GetEnvironmentVariable("CONTEXUS_TIMING") == "1";
    static readonly Stopwatch Watch = Stopwatch.StartNew();
    static TimeSpan _last;

    public static void Mark(string phase)
    {
        if (!On) return;
        var now = Watch.Elapsed;
        Console.Error.WriteLine($"[timing] {phase}: {(now - _last).TotalSeconds:F1}s (at {now.TotalSeconds:F1}s, {Environment.WorkingSet / 1048576} MB)");
        _last = now;
    }
}
