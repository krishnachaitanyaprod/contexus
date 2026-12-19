// SQL read as text, with no database: tables, columns, keys and relations from CREATE and ALTER, the tables that
// views, procedures, functions and triggers use, and the tables a script fills. Strings, comments and data rows are
// blanked before anything is read, so no value in the SQL can become a fact.

export interface SqlColumn { name: string; type: string; primary?: boolean; notNull?: boolean; unique?: boolean }
export interface SqlRelation { table: string; columns: string[]; parent: string; onDelete: string | null; constraint: string | null; file: string; line: number }
export interface SqlTable { name: string; schema: string | null; columns: SqlColumn[]; file: string; line: number }
export interface SqlUse { what: 'reads' | 'writes' | 'calls'; name: string; op?: string }
export interface SqlRoutine {
  kind: 'view' | 'procedure' | 'function' | 'trigger'; name: string; file: string; line: number; uses: SqlUse[];
  on?: string; events?: string[]; runs?: string; dynamic?: boolean;
}
export interface SqlSchema {
  tables: Map<string, SqlTable>;          // by lower-case name
  relations: SqlRelation[];
  routines: SqlRoutine[];
  fills: { file: string; line: number; table: string; op: string }[];
  gaps: { file: string; line: number; reason: string }[];
}

const DefaultSchemas = new Set(['dbo', 'public', 'main']);
const NotAlias = /^(where|on|set|inner|left|right|full|cross|join|group|order|limit|values|select|using|with|returning|output|when|union|having|window|default|as|natural|outer|for|lateral|offset|fetch|from|into|apply|pivot|unpivot|tablesample|go|begin|end|declare|if|else|insert|update|delete|merge|exec|execute|option|except|intersect|top)$/;
const NotTables = new Set(['select', 'set', 'where', 'values', 'dual', 'openjson', 'unnest', 'lateral', 'only', 'if', 'exists', 'as', 'on',
  'into', 'table', 'from', 'join', 'update', 'using', 'with', 'sp_executesql', 'inserted', 'deleted', 'new', 'old', 'excluded', 'stdin', 'stdout', 'generate_series', 'json_each',
  'jsonb_array_elements', 'json_array_elements', 'string_split', 'jsonb_to_recordset', 'json_table', 'information_schema', 'pg_catalog', 'sys', 'function', 'procedure']);

/** A name without quotes and without the default schema: [dbo].[Orders] -> Orders, "app"."user" -> app.user. */
export function sqlName(raw: string): { name: string; schema: string | null } {
  const parts = raw.split('.').map(p => p.trim().replace(/^[[\]"`]+|[[\]"`]+$/g, '')).filter(p => p.length > 0);
  const name = parts[parts.length - 1] ?? '';
  const schema = parts.length > 1 ? parts[parts.length - 2] : null;
  return { name, schema: schema && !DefaultSchemas.has(schema.toLowerCase()) ? schema : null };
}

/**
 * The SQL with every string, comment and COPY data block turned into spaces; lines and offsets stay where they were.
 * MySQL-looking text (backticks, ENGINE=) also takes "..." as a string and a backslash as an escape.
 */
export function blank(text: string): string {
  // Looked for outside comments: a Prisma warning that names `team_website` is not MySQL.
  const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  const mysql = /mysqldump/i.test(text) || /`\w+`|\bENGINE\s*=|\bAUTO_INCREMENT\b/i.test(code);
  const out = text.split('');
  const wipe = (from: number, to: number) => { for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' '; };
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i], next = text[i + 1];
    if (ch === '-' && next === '-') { const end = text.indexOf('\n', i); wipe(i, end < 0 ? n : end); i = end < 0 ? n : end; continue; }
    if (ch === '#' && mysql && (i === 0 || text[i - 1] === '\n' || text[i - 1] === ' ')) { const end = text.indexOf('\n', i); wipe(i, end < 0 ? n : end); i = end < 0 ? n : end; continue; }
    if (ch === '/' && next === '*') { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? n : end + 2; wipe(i, stop); i = stop; continue; }
    if (ch === "'" || (ch === '"' && mysql)) {
      const escapes = mysql || ((text[i - 1] === 'E' || text[i - 1] === 'e') && !/\w/.test(text[i - 2] ?? ''));
      let j = i + 1;
      for (; j < n; j++) {
        if (escapes && text[j] === '\\') { j++; continue; }
        if (text[j] === ch) { if (text[j + 1] === ch) { j++; continue; } break; }
      }
      wipe(i + 1, j);
      i = j + 1;
      continue;
    }
    // pg_dump data: COPY t (a, b) FROM stdin; then rows until a line with \.
    if ((ch === 'C' || ch === 'c') && /^copy\b/i.test(text.slice(i, i + 5)) && (i === 0 || text[i - 1] === '\n')) {
      const head = /^copy\s+[^;]*?\bfrom\s+stdin[^;]*;/i.exec(text.slice(i, i + 2000));
      if (head) {
        const start = i + head[0].length;
        const end = text.indexOf('\n\\.', start);
        const stop = end < 0 ? n : end + 3;
        wipe(start, stop);
        i = stop;
        continue;
      }
    }
    i++;
  }
  return out.join('');
}

/** Offset to line number. */
function lines(text: string): (at: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return at => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; } return lo + 1; };
}

/** The text inside the parentheses that open at `open`, and where they close. */
function group(text: string, open: number): { inner: string; end: number } | null {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') { depth--; if (depth === 0) return { inner: text.slice(open + 1, i), end: i }; }
  }
  return null;
}

/** Splits at commas outside parentheses, with each part's offset. */
function parts(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if ((ch === ',' && depth === 0) || i === text.length) { out.push({ text: text.slice(start, i), at: start }); start = i + 1; }
  }
  return out.filter(p => p.text.trim().length > 0);
}

const Ident = String.raw`(?:\[[^\]]+\]|"[^"]+"|\`[^\`]+\`|[A-Za-z_#@][\w$#@]*)`;
const QName = String.raw`${Ident}(?:\s*\.\s*${Ident}){0,2}`;
const ColumnStop = /^(constraint|not|null|default|primary|unique|references|check|generated|identity|collate|auto_increment|autoincrement|comment|on|character|charset|as|sparse|rowguidcol|filestream|masked|encrypted|unsigned|zerofill)\b/i;

function onDelete(text: string): string | null {
  const m = /\bon\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)/i.exec(text);
  if (!m) return null;
  const a = m[1].toLowerCase().replace(/\s+/g, ' ');
  return a === 'cascade' ? 'Cascade' : a === 'set null' ? 'SetNull' : a === 'set default' ? 'SetDefault' : a === 'restrict' ? 'Restrict' : 'NoAction';
}

const idList = (s: string) => s.split(',').map(x => sqlName(x.trim().split(/\s+/)[0] ?? '').name).filter(Boolean);

/** Reads a column or constraint list (CREATE TABLE's, or ALTER's ADD) into the table. */
function definitions(t: SqlTable, body: string, at: number, line: (n: number) => number, s: SqlSchema, file: string): void {
  for (const p of parts(body)) {
    const text = p.text.trim();
    const where = line(at + p.at + (p.text.length - p.text.trimStart().length));
    const constraint = /^constraint\s+(\S+)\s+/i.exec(text);
    const rest = constraint ? text.slice(constraint[0].length) : text;
    const fk = new RegExp(String.raw`^foreign\s+key\s*(?:${Ident}\s*)?\(([^)]*)\)\s*references\s+(${QName})`, 'i').exec(rest);
    if (fk) { s.relations.push({ table: t.name, columns: idList(fk[1]), parent: sqlName(fk[2]).name, onDelete: onDelete(rest), constraint: constraint ? sqlName(constraint[1]).name : null, file, line: where }); continue; }
    const pk = /^primary\s+key\s*(?:clustered|nonclustered)?\s*\(([^)]*)\)/i.exec(rest);
    if (pk) { for (const c of idList(pk[1])) { const col = t.columns.find(x => x.name.toLowerCase() === c.toLowerCase()); if (col) col.primary = true; } continue; }
    if (/^(constraint|unique|check|key|index|fulltext|spatial|exclude|period|primary)\b/i.test(rest) || constraint) continue;
    const m = new RegExp(String.raw`^(${Ident})\s*(.*)$`, 's').exec(text);
    if (!m) continue;
    const name = sqlName(m[1]).name;
    if (/^(like|period)$/i.test(name)) continue;
    const words = m[2].trim().split(/\s+/);
    const type: string[] = [];
    for (const w of words) { if (ColumnStop.test(w)) break; type.push(w); }
    const col: SqlColumn = { name, type: type.join(' ').replace(/[[\]"`]/g, '').replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')').slice(0, 40) };
    if (/\bprimary\s+key\b/i.test(m[2])) col.primary = true;
    if (/\bnot\s+null\b/i.test(m[2])) col.notNull = true;
    if (/\bunique\b/i.test(m[2])) col.unique = true;
    const i = t.columns.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) t.columns[i] = col; else t.columns.push(col);
    const ref = new RegExp(String.raw`\breferences\s+(${QName})`, 'i').exec(m[2]);
    if (ref) s.relations.push({ table: t.name, columns: [name], parent: sqlName(ref[1]).name, onDelete: onDelete(m[2]), constraint: constraint ? sqlName(constraint[1]).name : null, file, line: where });
  }
}

/**
 * What one piece of SQL does to tables: reads, writes (insert, update, delete, merge, truncate) and procedures it
 * calls. Names a CTE or an alias stands for are not tables.
 */
export function sqlUses(sql: string): { uses: SqlUse[]; dynamic: boolean } {
  const text = sql;
  const ctes = new Set<string>();
  for (const m of text.matchAll(new RegExp(String.raw`(?:\bwith(?:\s+recursive)?|,)\s*(${Ident})\s*(?:\([^)]*\)\s*)?as\s*(?:not\s+)?(?:materialized\s*)?\(`, 'gi'))) ctes.add(sqlName(m[1]).name.toLowerCase());
  const aliases = new Map<string, string>();
  // The alias is looked at, not taken: in `INTO @ids FROM Orders o` the FROM must still be seen.
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:from|join|update|into)\s+(${QName})(?=\s+(?:as\s+)?(${Ident}))`, 'gi'))) {
    const alias = sqlName(m[2]).name.toLowerCase();
    if (!NotAlias.test(alias)) aliases.set(alias, sqlName(m[1]).name);
  }
  const out: SqlUse[] = [];
  const add = (what: SqlUse['what'], raw: string, op?: string) => {
    const { name: written, schema } = sqlName(raw);
    let name = written;
    const low = name.toLowerCase();
    if (what !== 'calls' && aliases.has(low) && aliases.get(low)!.toLowerCase() !== low) name = aliases.get(low)!;
    if (!name || NotTables.has(name.toLowerCase()) || (schema && NotTables.has(schema.toLowerCase())) || ctes.has(name.toLowerCase()) || /^[@#\d]/.test(name) || name.length > 128) return;
    // The database's own catalog: pg_stat_activity, sqlite_master.
    if (/^(pg_|sqlite_)/i.test(name)) return;
    if (!out.some(u => u.what === what && u.name.toLowerCase() === name.toLowerCase())) out.push({ what, name, ...(op ? { op } : {}) });
  };
  const re = new RegExp(String.raw`\b(insert\s+(?:ignore\s+)?(?:into\s+)?|replace\s+into\s+|merge\s+(?:into\s+)?|update\s+(?:only\s+)?|delete\s+(?:from\s+)?|truncate\s+(?:table\s+)?|from\s+|join\s+|exec(?:ute)?\s+|call\s+)(${QName})(\s*\()?`, 'gi');
  for (const m of text.matchAll(re)) {
    const word = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    if (m[3] && !/^(insert|merge|replace)/.test(word)) continue; // a function: unnest(x), generate_series(...)
    if (word === 'from' || word === 'join') {
      if (/(extract|substring|trim|overlay|position)\s*\([^()]*$/i.test(before) || /\bdistinct\s*$/i.test(before)) continue;
      add('reads', m[2]);
      continue;
    }
    if (word.startsWith('update')) {
      if (/\b(on|for|do|key|or|before|after|of)[ \t]*$/i.test(before) || /\bon\s+duplicate\s+key\s*$/i.test(before)) continue;
      if (/^(set|statistics)$/i.test(sqlName(m[2]).name)) continue;
      add('writes', m[2], 'update');
      continue;
    }
    if (word.startsWith('delete')) {
      if (/\b(on|for|or|before|after|instead\s+of)[ \t]*$/i.test(before)) continue;
      add('writes', m[2], 'delete');
      continue;
    }
    if (word.startsWith('insert') || word.startsWith('replace')) {
      if (/\b(on|for|or|before|after|instead\s+of)[ \t]*$/i.test(before)) continue;
      add('writes', m[2], 'insert');
      continue;
    }
    if (word.startsWith('merge')) { add('writes', m[2], 'merge'); continue; }
    if (word.startsWith('truncate')) { add('writes', m[2], 'truncate'); continue; }
    if (word.startsWith('exec') || word.startsWith('call')) {
      if (/^(sp_executesql|immediate)$/i.test(sqlName(m[2]).name)) continue;
      add('calls', m[2]);
    }
  }
  // A table the SQL changes is not also listed as read: `DELETE d FROM Devices d` deletes, and that is what counts.
  const written = new Set(out.filter(u => u.what === 'writes').map(u => u.name.toLowerCase()));
  const uses = out.filter(u => u.what !== 'reads' || !written.has(u.name.toLowerCase()));
  const dynamic = /\bexec(?:ute)?\s*\(?\s*N?'|\bexec(?:ute)?\s*\(\s*@|\bsp_executesql\b|\bexecute\s+(?:immediate\s+)?format\s*\(|\bexecute\s+(?!function|procedure)[a-z_]\w*\s*(?:;|using|\|\|)/i.test(text);
  return { uses, dynamic };
}

const RoutineHead = new RegExp(String.raw`(^|\n)[ \t]*(?:create|alter)\s+(?:or\s+(?:replace|alter)\s+)?(?:definer\s*=\s*\S+\s+)?(?:(?:temp|temporary|materialized|recursive|secure|unlogged|global|local|algorithm\s*=\s*\w+|sql\s+security\s+\w+|constraint)\s+)*(table|view|procedure|proc|function|trigger)\s+(?:if\s+not\s+exists\s+)?(${QName})`, 'gi');

/** Reads SQL files in the order given (migrations in folder order). */
export function readSql(files: { file: string; text: string }[]): SqlSchema {
  const s: SqlSchema = { tables: new Map(), relations: [], routines: [], fills: [], gaps: [] };
  for (const { file, text: raw } of files) {
    const text = blank(raw);
    const line = lines(text);
    const taken: [number, number][] = []; // spans read as a routine or table, not read again as a script
    const heads = [...text.matchAll(RoutineHead)];
    heads.forEach((h, k) => {
      const kind = h[2].toLowerCase();
      const at = h.index + h[1].length;
      const { name, schema } = sqlName(h[3]);
      const headEnd = h.index + h[0].length;
      const isAlter = /^\s*alter\b/i.test(h[0].slice(h[1].length));
      if (kind === 'table') {
        if (isAlter) return;
        if (/\b(temp|temporary)\b/i.test(h[0]) || name.startsWith('#')) return;
        const after = text.slice(headEnd, headEnd + 400);
        const open = /^\s*\(/.exec(after);
        const key = name.toLowerCase();
        const t = s.tables.get(key) ?? { name, schema, columns: [], file, line: line(at) };
        s.tables.set(key, t);
        if (open) {
          const g = group(text, headEnd + open[0].length - 1);
          if (!g) { s.gaps.push({ file, line: line(at), reason: `CREATE TABLE ${name}: its column list was not closed` }); return; }
          definitions(t, g.inner, headEnd + open[0].length, line, s, file);
          taken.push([at, g.end]);
        } else if (/^\s*as\b/i.test(after)) {
          const end = text.indexOf(';', headEnd);
          const { uses } = sqlUses(text.slice(headEnd, end < 0 ? undefined : end));
          if (uses.length) s.routines.push({ kind: 'view', name: `${name} (made from a query)`, file, line: line(at), uses: uses.filter(u => u.what === 'reads') });
        }
        return;
      }
      // A routine: its body ends at a GO line, the end of its $$ body, or the next CREATE/ALTER of a routine.
      const nextHead = heads[k + 1] ? heads[k + 1].index : text.length;
      let end = nextHead;
      const go = /\n[ \t]*go[ \t]*(\r?\n|$)/i.exec(text.slice(headEnd, nextHead));
      if (go) end = headEnd + go.index;
      const dollar = /\$(\w*)\$/.exec(text.slice(headEnd, end));
      if (dollar) {
        const close = text.indexOf(dollar[0], headEnd + dollar.index + dollar[0].length);
        if (close > 0) { const semi = text.indexOf(';', close); end = Math.min(nextHead, semi < 0 ? text.length : semi + 1); }
      }
      if (kind === 'view') { const semi = text.indexOf(';', headEnd); if (semi >= 0 && semi < end) end = semi + 1; }
      const body = text.slice(headEnd, end);
      taken.push([at, end]);
      if (kind === 'trigger') {
        const pg = new RegExp(String.raw`^\s*(before|after|instead\s+of)\s+([\w\s]+?)\s+on\s+(${QName})`, 'i').exec(body);
        const ms = new RegExp(String.raw`^\s*on\s+(${QName})\s+(?:with\s+\w+\s+)?(after|for|instead\s+of)\s+([\w\s,]+?)\s+(?:not\s+for\s+replication\s+)?as\b`, 'i').exec(body);
        const events = (pg ? pg[2] : ms ? ms[3] : '').toLowerCase().split(/\s*(?:,|\bor\b)\s*/).map(e => e.trim().split(/\s+/)[0]).filter(e => /^(insert|update|delete|truncate)$/.test(e));
        const on = pg ? sqlName(pg[3]).name : ms ? sqlName(ms[1]).name : undefined;
        const runs = new RegExp(String.raw`\bexecute\s+(?:function|procedure)\s+(${QName})\s*\(`, 'i').exec(body);
        const own = sqlUses(body.slice((pg ?? ms)?.[0].length ?? 0));
        s.routines.push({ kind: 'trigger', name, file, line: line(at), uses: own.uses, on, events, ...(runs ? { runs: sqlName(runs[1]).name } : {}), ...(own.dynamic ? { dynamic: true } : {}) });
        if (!on) s.gaps.push({ file, line: line(at), reason: `trigger ${name}: the table it watches was not found` });
        return;
      }
      const { uses, dynamic } = sqlUses(body);
      s.routines.push({ kind: kind === 'proc' ? 'procedure' : kind as SqlRoutine['kind'], name: schema ? `${schema}.${name}` : name, file, line: line(at), uses: kind === 'view' ? uses.filter(u => u.what === 'reads') : uses, ...(dynamic ? { dynamic: true } : {}) });
      if (dynamic) s.gaps.push({ file, line: line(at), reason: `${kind} ${name} builds SQL while it runs: the tables that SQL uses are not known` });
    });

    // ALTER TABLE, RENAME, DROP: applied in order.
    const ends = [...text.matchAll(/;|\n[ \t]*go[ \t]*(?=\r?\n|$)/gi)].map(m => [m.index, m.index + m[0].length]);
    ends.push([text.length, text.length]);
    for (let k = 0, from = 0; k < ends.length; from = ends[k][1], k++) {
      const st = text.slice(from, ends[k][0]);
      const at = from;
      const lead = st.length - st.trimStart().length;
      if (taken.some(([a, b]) => at + lead >= a && at + lead < b)) continue;
      const body = st.trim();
      const alter = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${QName})\s+([\s\S]*)$`, 'i').exec(body);
      if (alter) { alterTable(s, sqlName(alter[1]).name, alter[2], file, line(at + lead), line, at + lead + body.indexOf(alter[2])); continue; }
      const rename = new RegExp(String.raw`^rename\s+table\s+(${QName})\s+to\s+(${QName})`, 'i').exec(body);
      if (rename) { renameTable(s, sqlName(rename[1]).name, sqlName(rename[2]).name); continue; }
      const drop = new RegExp(String.raw`^drop\s+table\s+(?:if\s+exists\s+)?(${QName}(?:\s*,\s*${QName})*)`, 'i').exec(body);
      if (drop) { for (const n of drop[1].split(',')) dropTable(s, sqlName(n).name); continue; }
      const fill = new RegExp(String.raw`^(insert\s+(?:ignore\s+)?(?:into\s+)?|replace\s+into\s+|copy\s+|update\s+|delete\s+(?:from\s+)?|merge\s+(?:into\s+)?|truncate\s+(?:table\s+)?)(${QName})`, 'i').exec(body);
      if (fill) {
        const w = fill[1].trim().split(/\s+/)[0].toLowerCase();
        // The table an alias or a CTE stands for, as the statement's own uses say; COPY names its table itself.
        const table = w === 'copy' ? sqlName(fill[2]).name : sqlUses(body).uses.find(u => u.what === 'writes')?.name;
        if (table && !/^[@#]/.test(table) && !/^(set|only)$/i.test(table)) s.fills.push({ file, line: line(at + lead), table, op: w === 'copy' || w === 'replace' ? 'insert' : w });
      }
    }
  }
  return s;
}

function alterTable(s: SqlSchema, name: string, actions: string, file: string, at: number, line: (n: number) => number, offset: number): void {
  const key = name.toLowerCase();
  const t = s.tables.get(key) ?? { name, schema: null, columns: [], file, line: at };
  s.tables.set(key, t);
  const to = new RegExp(String.raw`^rename\s+to\s+(${QName})`, 'i').exec(actions.trim());
  if (to) { renameTable(s, name, sqlName(to[1]).name); return; }
  for (const p of parts(actions)) {
    const a = p.text.trim().replace(/^with\s+(no)?check\s+/i, '');
    const where = offset + p.at;
    const add = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?/i.exec(a);
    if (add) { definitions(t, a.slice(add[0].length).replace(/^\(([\s\S]*)\)$/, '$1'), where + add[0].length, line, s, file); continue; }
    const dropCol = new RegExp(String.raw`^drop\s+(?:column\s+)?(?:if\s+exists\s+)?(${Ident})`, 'i').exec(a);
    if (dropCol && !/^drop\s+(constraint|index|key|primary|foreign)\b/i.test(a)) {
      const c = sqlName(dropCol[1]).name.toLowerCase();
      t.columns = t.columns.filter(x => x.name.toLowerCase() !== c);
      s.relations = s.relations.filter(r => !(r.table.toLowerCase() === key && r.columns.length === 1 && r.columns[0].toLowerCase() === c));
      continue;
    }
    const dropFk = new RegExp(String.raw`^drop\s+(?:constraint|foreign\s+key)\s+(?:if\s+exists\s+)?(${Ident})`, 'i').exec(a);
    if (dropFk) { const c = sqlName(dropFk[1]).name.toLowerCase(); s.relations = s.relations.filter(r => !(r.table.toLowerCase() === key && r.constraint?.toLowerCase() === c)); continue; }
    const ren = new RegExp(String.raw`^rename\s+(?:column\s+)?(${Ident})\s+to\s+(${Ident})`, 'i').exec(a);
    if (ren) {
      const from = sqlName(ren[1]).name.toLowerCase(), into = sqlName(ren[2]).name;
      for (const c of t.columns) if (c.name.toLowerCase() === from) c.name = into;
      for (const r of s.relations) if (r.table.toLowerCase() === key) r.columns = r.columns.map(c => (c.toLowerCase() === from ? into : c));
      continue;
    }
    const type = new RegExp(String.raw`^(?:alter|modify)\s+(?:column\s+)?(${Ident})\s+(?:set\s+data\s+)?(?:type\s+)?([\s\S]*)$`, 'i').exec(a);
    if (type && !/^(set|drop)\s+(default|not|null)/i.test(type[2].trim()) && !/^(set|drop|add)\b/i.test(type[2].trim())) {
      const c = t.columns.find(x => x.name.toLowerCase() === sqlName(type[1]).name.toLowerCase());
      const words: string[] = [];
      for (const w of type[2].trim().split(/\s+/)) { if (ColumnStop.test(w) || /^using$/i.test(w)) break; words.push(w); }
      if (c && words.length) c.type = words.join(' ').replace(/[[\]"`]/g, '').slice(0, 40);
      continue;
    }
    const change = new RegExp(String.raw`^change\s+(?:column\s+)?(${Ident})\s+([\s\S]*)$`, 'i').exec(a);
    if (change) {
      const from = sqlName(change[1]).name.toLowerCase();
      t.columns = t.columns.filter(x => x.name.toLowerCase() !== from);
      definitions(t, change[2], where, line, s, file);
    }
  }
}

function renameTable(s: SqlSchema, from: string, to: string): void {
  const t = s.tables.get(from.toLowerCase());
  if (!t) return;
  s.tables.delete(from.toLowerCase());
  t.name = to;
  s.tables.set(to.toLowerCase(), t);
  for (const r of s.relations) { if (r.table.toLowerCase() === from.toLowerCase()) r.table = to; if (r.parent.toLowerCase() === from.toLowerCase()) r.parent = to; }
}

function dropTable(s: SqlSchema, name: string): void {
  const key = name.toLowerCase();
  s.tables.delete(key);
  s.relations = s.relations.filter(r => r.table.toLowerCase() !== key && r.parent.toLowerCase() !== key);
}

/** Migration files in the order they run: by folder, then with numbers compared as numbers. Down migrations are left out. */
export function migrationOrder(files: string[]): string[] {
  const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  return files.filter(f => !/(^|[/._-])(down|rollback|revert|undo)([/._-][^/]*)?\.sql$/i.test(f) && !/(^|\/)down\//i.test(f))
    .sort((a, b) => coll.compare(a, b));
}
