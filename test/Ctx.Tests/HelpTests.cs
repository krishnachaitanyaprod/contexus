using Ctx;

namespace Ctx.Tests;

public class HelpTests
{
    [Fact]
    public void One_short_page_and_a_page_per_command_with_examples()
    {
        // The help is the core's: the .NET tool prints it for every command but its own.
        var main = Tool.Run("--help");
        Assert.Equal(0, main.Code);
        Assert.Contains("contexus help <command>", main.Out);
        foreach (var c in new[] { "index", "link", "find", "flow", "callers", "show", "code", "diff", "doctor", "brief", "sql" })
        {
            var (a, b) = (Tool.Run("help", c), Tool.Run(c, "x", "--help"));
            Assert.Equal((0, 0), (a.Code, b.Code));
            Assert.StartsWith($"Usage: contexus {c} ", a.Out);
            Assert.Contains("\nExamples:\n", a.Out.ReplaceLineEndings("\n"));
            Assert.Equal(a.Out, b.Out);
        }
        Assert.Equal(1, Tool.Run("help", "nope").Code);
        Assert.Contains("--build", Tool.Run("help", "index").Out);
    }
}
