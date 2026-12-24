using Ctx;

namespace Ctx.Tests;

// .sql files read as text, settings kept only when they cannot be personal, and database files never opened.
public class SqlTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-sql-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    Facts Read(params (string Path, string Text)[] files)
    {
        foreach (var (path, text) in files)
        {
            var full = Path.Combine(_root, path);
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllText(full, text);
        }
        var facts = new Facts();
        Infra.Read(_root, facts);
        SqlFiles.Read(_root, facts);
        return facts;
    }

    static IEnumerable<(string Src, string Rel, string Dst, Edge Edge)> Links(Facts f) =>
        f.Edges.Values.Select(e => (f.Entities[e.Src].Name, e.Rel, f.Entities[e.Dst].Name, e));

    [Fact]
    public void A_Postgres_migration_whose_comment_names_a_backticked_table_keeps_its_quoted_names()
    {
        var f = Read(("prisma/migrations/04_team/migration.sql", "/*\n  Warnings:\n  - You are about to drop the `team_website` table.\n*/\n-- AlterTable\nALTER TABLE \"team\" ADD COLUMN     \"deleted_at\" TIMESTAMPTZ(6);\n"));
        Assert.Contains(f.Entities.Values, e => e.Kind == "db_table" && e.Name == "team");
        Assert.DoesNotContain(f.Entities.Values, e => e.Kind == "db_table" && string.IsNullOrWhiteSpace(e.Name));
    }

    // GHSA-r5w3-c3gf-w53h: a list that holds itself, used as a key, ended the process (a stack overflow nothing can
    // catch) with YamlDotNet before 18.1.2. A repository is read as found, so its files are not trusted to be kind.
    [Fact]
    public void A_YAML_file_whose_key_is_a_list_holding_itself_does_not_end_the_read()
    {
        var f = Read(
            ("bad/docker-compose.yml", "services:\n  web:\n    image: nginx\n? &a [*a]\n: x\n"),
            ("good/docker-compose.yml", "services:\n  api:\n    image: nginx\n"));
        Assert.Contains(f.Entities.Keys, id => id == "infra:compose:good/docker-compose.yml#api");
    }

    [Fact]
    public void Tables_relations_and_procedures_come_from_SQL_Server_scripts()
    {
        var f = Read(
            ("src/Sql/dbo/Tables/Organization.sql", "CREATE TABLE [dbo].[Organization] (\n    [Id] UNIQUEIDENTIFIER NOT NULL,\n    [Name] NVARCHAR (50) NULL,\n    CONSTRAINT [PK_Organization] PRIMARY KEY CLUSTERED ([Id] ASC)\n);\nGO\n"),
            ("src/Sql/dbo/Tables/Cipher.sql", "CREATE TABLE [dbo].[Cipher] (\n    [Id] UNIQUEIDENTIFIER NOT NULL,\n    [OrganizationId] UNIQUEIDENTIFIER NULL,\n    CONSTRAINT [FK_Cipher_Organization] FOREIGN KEY ([OrganizationId]) REFERENCES [dbo].[Organization] ([Id]) ON DELETE CASCADE\n);\n"),
            ("src/Sql/dbo/Stored Procedures/Cipher_Delete.sql", "CREATE PROCEDURE [dbo].[Cipher_Delete]\n    @Id UNIQUEIDENTIFIER\nAS\nBEGIN\n    SET NOCOUNT ON\n    DELETE C FROM [dbo].[Cipher] C WHERE C.[Id] = @Id\n    EXEC [dbo].[User_BumpAccountRevisionDate] @Id\nEND\nGO\n"));
        var cipher = f.Entities["db:table:cipher"];
        Assert.Equal("src/Sql/dbo/Tables/Cipher.sql", cipher.File);
        Assert.Contains("Id UNIQUEIDENTIFIER not null", (List<string>)cipher.Attrs["columns"]!);
        Assert.Contains("Id UNIQUEIDENTIFIER primary key", (List<string>)f.Entities["db:table:organization"].Attrs["columns"]!);
        var rel = Assert.Single(Links(f), l => l.Rel == "relates_to");
        Assert.Equal(("Cipher", "Organization", "Cascade", "OrganizationId"), (rel.Src, rel.Dst, rel.Edge.Attrs["on_delete"], rel.Edge.Attrs["property"]));
        // The alias C stands for the table Cipher.
        var delete = Assert.Single(Links(f), l => l.Src == "Cipher_Delete" && l.Rel == "writes_table");
        Assert.Equal(("Cipher", "delete"), (delete.Dst, delete.Edge.Attrs["op"]));
        Assert.Contains(Links(f), l => l.Src == "Cipher_Delete" && l.Rel == "calls_procedure" && l.Dst == "User_BumpAccountRevisionDate");
    }

    [Fact]
    public void Migrations_apply_in_order_and_down_files_are_left_out()
    {
        var f = Read(
            ("db/migrations/2_rename.sql", "ALTER TABLE accounts RENAME COLUMN mail TO email;\nALTER TABLE posts ADD COLUMN author_id int REFERENCES accounts(id) ON DELETE SET NULL;"),
            ("db/migrations/10_drop.sql", "ALTER TABLE accounts DROP COLUMN nickname;"),
            ("db/migrations/1_init.sql", "CREATE TABLE accounts (id serial PRIMARY KEY, mail text NOT NULL, nickname text);\nCREATE TABLE posts (id serial PRIMARY KEY, created timestamp with time zone);"),
            ("db/migrations/1_init.down.sql", "DROP TABLE accounts;"));
        var columns = (List<string>)f.Entities["db:table:accounts"].Attrs["columns"]!;
        Assert.Equal(["id serial primary key", "email text not null"], columns);
        Assert.Contains("created timestamp with time zone", (List<string>)f.Entities["db:table:posts"].Attrs["columns"]!);
        var rel = Assert.Single(Links(f), l => l.Rel == "relates_to");
        Assert.Equal(("posts", "accounts", "SetNull"), (rel.Src, rel.Dst, rel.Edge.Attrs["on_delete"]));
    }

    [Fact]
    public void Triggers_name_the_table_they_watch_and_what_they_change()
    {
        var f = Read(("schema.sql", """
            CREATE TABLE orders (id int PRIMARY KEY);
            CREATE FUNCTION log_order() RETURNS trigger AS $$
            BEGIN
              INSERT INTO order_log (order_id) VALUES (NEW.id);
              RETURN NEW;
            END $$ LANGUAGE plpgsql;
            CREATE TRIGGER orders_audit AFTER INSERT OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION log_order();
            """));
        var watch = Assert.Single(Links(f), l => l.Rel == "watches_table");
        Assert.Equal(("orders_audit", "orders"), (watch.Src, watch.Dst));
        Assert.Equal(["insert", "delete"], (List<string>)watch.Edge.Attrs["events"]!);
        Assert.Contains(Links(f), l => l.Src == "orders_audit" && l.Rel == "calls_procedure" && l.Dst == "log_order");
        Assert.Contains(Links(f), l => l.Src == "log_order" && l.Rel == "writes_table" && l.Dst == "order_log");
    }

    [Fact]
    public void A_seed_script_says_which_tables_it_fills_and_never_the_values()
    {
        var f = Read(("db/seed.sql", "INSERT INTO patients (name, ssn) VALUES ('Jane Roe', '900-12-3456');\nCOPY visits (id, note) FROM stdin;\n1\tback pain\n\\.\n"));
        Assert.Equal(["patients", "visits"], Links(f).Where(l => l.Src == "seed.sql" && l.Rel == "writes_table").Select(l => l.Dst).Order(StringComparer.Ordinal).ToList());
        var all = string.Join("\n", f.Entities.Values.Select(e => e.Name + string.Join(",", e.Attrs.Values)).Concat(f.Edges.Values.SelectMany(e => e.Attrs.Values.Select(v => v?.ToString()))));
        Assert.DoesNotContain("Jane", all);
        Assert.DoesNotContain("900-12", all);
        Assert.DoesNotContain("back pain", all);
    }

    [Fact]
    public void A_view_read_like_a_table_is_the_view()
    {
        var f = Read(
            ("Views/CipherView.sql", "CREATE VIEW [dbo].[CipherView]\nAS\nSELECT * FROM [dbo].[Cipher]\nGO\n"),
            ("Procs/Cipher_ReadById.sql", "CREATE PROCEDURE [dbo].[Cipher_ReadById] @Id UNIQUEIDENTIFIER AS\nBEGIN\n  SELECT * FROM [dbo].[CipherView] WHERE [Id] = @Id\nEND\nGO\n"));
        Assert.DoesNotContain(f.Entities.Values, e => e.Kind == "db_table" && e.Name == "CipherView");
        Assert.Contains(Links(f), l => l.Src == "Cipher_ReadById" && l.Rel == "reads_table" && l.Dst == "CipherView" && f.Entities[l.Edge.Dst].Kind == "db_view");
        Assert.Contains(Links(f), l => l.Src == "CipherView" && l.Rel == "reads_table" && l.Dst == "Cipher");
    }

    [Fact]
    public void An_alias_after_OUTPUT_INTO_is_still_the_table()
    {
        var f = Read(("p.sql", "CREATE PROCEDURE P AS\nBEGIN\n  UPDATE OU SET OU.[Status] = 2 OUTPUT INSERTED.[Id] INTO @Ids FROM [dbo].[OrganizationUser] OU INNER JOIN @Users U ON U.Id = OU.Id\nEND\nGO\n"));
        var write = Assert.Single(Links(f), l => l.Src == "P" && l.Rel == "writes_table");
        Assert.Equal("OrganizationUser", write.Dst);
        Assert.DoesNotContain(f.Entities.Values, e => e.Kind == "db_table" && (e.Name.StartsWith('@') || e.Name == "OU"));
    }

    [Fact]
    public void SQL_built_while_it_runs_is_a_gap()
    {
        var f = Read(("p.sql", "CREATE PROCEDURE Search @t nvarchar(50) AS\nBEGIN\n  EXEC sp_executesql @sql\nEND\nGO\n"));
        Assert.Contains(f.Gaps.Values, g => g.Reason.Contains("builds SQL while it runs", StringComparison.Ordinal));
    }

    [Fact]
    public void Database_files_are_named_and_never_opened()
    {
        var f = Read(("data/clinic.sqlite", "not a database"), ("App_Data/shop.mdf", "x"));
        var gap = Assert.Single(f.Gaps.Values, g => g.Reason.StartsWith("database files", StringComparison.Ordinal));
        Assert.Contains("never opened", gap.Reason);
        Assert.DoesNotContain(f.Files.Keys, k => k.EndsWith(".sqlite", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("Logging:LogLevel:Default", "Information", "Information")]
    [InlineData("Features:Beta", "true", "true")]
    [InlineData("Jobs:Cleanup", "0 3 * * *", "0 3 * * *")]
    [InlineData("Admin:Name", "Jane Roe", null)]
    [InlineData("DemoPatient:Mrn", "MRN-0048213", null)]
    [InlineData("Support:Phone", "5550142", null)]
    [InlineData("Banner:Text", "Welcome to the clinic portal", null)]
    public void A_setting_value_is_kept_only_when_it_cannot_be_personal(string name, string value, string? kept) =>
        Assert.Equal(kept, Redact.Setting(name, value));
}
