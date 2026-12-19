using Ctx;

namespace Ctx.Tests;

public class HelpTests
{
    [Fact]
    public void One_short_page_and_a_page_per_command_with_examples()
    {
        var main = new StringWriter();
        Assert.Equal(0, Help.Run(["--help"], main, new StringWriter()));
        Assert.Contains("contexus help <command>", main.ToString());
        foreach (var c in new[] { "index", "link", "find", "flow", "callers", "show", "code", "diff", "sql" })
        {
            StringWriter a = new(), b = new();
            Assert.Equal(0, Help.Run(["help", c], a, new StringWriter()));
            Assert.Equal(0, Help.Run([c, "x", "--help"], b, new StringWriter()));
            Assert.StartsWith($"Usage: contexus {c} ", a.ToString());
            Assert.Contains("\nExamples:\n", a.ToString().ReplaceLineEndings("\n"));
            Assert.Equal(a.ToString(), b.ToString());
        }
        Assert.Equal(1, Help.Run(["help", "nope"], new StringWriter(), new StringWriter()));
        Assert.Null(Help.Run(["find", "basket"], new StringWriter(), new StringWriter()));
    }
}
