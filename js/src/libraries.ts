// Database libraries, known by their imports and the shape of their calls (packages are never installed): the tables
// or collections they declare, with columns and relations, the hooks that run with a change, and which function reads
// or changes which table. SQL written in the code is read too. Only names are kept, never values.
import ts from 'typescript';
import { Facts } from './facts.js';
import { blank, readSql, sqlUses, migrationOrder, SqlSchema } from './sql.js';

export interface Host {
  facts: Facts;
  checker: () => ts.TypeChecker;
  rel(sf: ts.SourceFile): string;
  line(sf: ts.SourceFile, n: ts.Node): number;
  declarations(n: ts.Node): ts.Declaration[];
  importsOf(sf: ts.SourceFile): Map<string, { spec: string; imported: string }>;
  idOf(fn: ts.Node): string | undefined;
  /** The file of the repository an import names, if it is one. */
  moduleOf(spec: string, from: ts.SourceFile): ts.SourceFile | null;
}

interface Model { table: string; via: string; file: string; line: number; model: string; collection?: boolean; paranoid?: boolean; statics?: ts.ObjectLiteralExpression }
interface Pending { child: Model; target: ts.Node | string; property: string; onDelete: string | null; via: string; file: string; line: number; reverse?: boolean }
interface Hook { model: Model | ts.Node; fn: ts.Node; events: string[]; file: string; line: number; via: string; name?: string; inherited?: boolean; cls?: ts.ClassDeclaration }

const Read = 'read';

/** Whether a node is in a catch block of the function it is in. */
export function inCatch(n: ts.Node): boolean {
  for (let up: ts.Node = n; up.parent && !ts.isFunctionLike(up); up = up.parent) if (ts.isCatchClause(up)) return true;
  return false;
}

/** A function passed as a value to another call (items.map(x => save(x))): its body belongs to the function around it. */
function callback(f: ts.Node): boolean {
  const p = f.parent;
  return (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && !!p && (ts.isCallExpression(p) || ts.isNewExpression(p)) && (p.arguments ?? []).some(a => a === f);
}

/** Whether a node runs only when a condition in its function holds: a branch of an if, a case, ?:, the right of
 *  &&, || or ??, after ?., or in a catch. A guard that returns early does not count. */
export function conditional(n: ts.Node): boolean {
  for (let x: ts.Node = n; ; x = (x as ts.PropertyAccessExpression | ts.CallExpression).expression) {
    if ((x as ts.PropertyAccessExpression).questionDotToken) return true;
    if (!ts.isPropertyAccessExpression(x) && !ts.isCallExpression(x) && !ts.isElementAccessExpression(x)) break;
  }
  let from: ts.Node = n;
  for (let up = n.parent; up; from = up, up = up.parent) {
    if (ts.isFunctionLike(up) && !callback(up)) return false;
    if (ts.isIfStatement(up) && from !== up.expression) return true;
    if (ts.isConditionalExpression(up) && from !== up.condition) return true;
    if (ts.isCaseClause(up) || ts.isDefaultClause(up) || ts.isCatchClause(up)) return true;
    if (ts.isBinaryExpression(up) && from === up.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(up.operatorToken.kind)) return true;
  }
  return false;
}

/** How a call is started with nothing waiting for it: in the callback of setTimeout, setImmediate, setInterval,
 *  queueMicrotask or process.nextTick, or let go with void. Null when it is waited for. */
export function background(n: ts.Node): string | null {
  for (let up = n.parent, from: ts.Node = n; up; from = up, up = up.parent) {
    if (ts.isVoidExpression(up) && stripParens(up.expression) === n) return 'void';
    if (ts.isCallExpression(up) && up.arguments.includes(from as ts.Expression)) {
      const name = up.expression.getText().replace(/\s+/g, '');
      if (/^(globalThis\.|window\.)?(setTimeout|setImmediate|setInterval|queueMicrotask)$|^process\.nextTick$/.test(name)) return name.replace(/^(globalThis|window)\./, '');
    }
    if (ts.isFunctionLike(up) && !callback(up)) return null;
  }
  return null;
}
function stripParens(e: ts.Expression): ts.Expression { return ts.isParenthesizedExpression(e) ? stripParens(e.expression) : e; }

/**
 * The column an update sets to mark rows deleted, read from the call and the calls chained on it: deletedAt in
 * updateTable('pages').set({ deletedAt: now }), prisma.page.update({ data: { deleted_at: new Date() } }). A null,
 * false or a choice (restoring sets deletedAt: null) does not count.
 */
function softSet(call: ts.Node): string | null {
  const objects: ts.ObjectLiteralExpression[] = [];
  const take = (c: ts.CallExpression) => { for (const a of c.arguments) { const x = strip(a); if (ts.isObjectLiteralExpression(x)) objects.push(x); } };
  if (ts.isCallExpression(call)) take(call);
  for (let at: ts.Node = call; ts.isPropertyAccessExpression(at.parent) && ts.isCallExpression(at.parent.parent); at = at.parent.parent)
    if (/^(set|update|updateMany|values)$/.test(at.parent.name.text)) take(at.parent.parent);
  for (let i = 0; i < objects.length; i++) {
    for (const p of objects[i].properties) {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
      const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : '';
      const value = ts.isPropertyAssignment(p) ? strip(p.initializer) : p.name;
      if (name === 'data' && ts.isObjectLiteralExpression(value)) { objects.push(value); continue; }
      if (!/^(deleted_?at|is_?deleted)$/i.test(name)) continue;
      if (value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.FalseKeyword || ts.isConditionalExpression(value)
        || ts.isIdentifier(value) && value.text === 'undefined' || /^is_?deleted$/i.test(name) && value.kind !== ts.SyntaxKind.TrueKeyword) continue;
      return name;
    }
  }
  return null;
}

/** What a repository method does, by its name: findOneAndDelete deletes, getActiveUsers reads. */
function opByName(method: string): string | null {
  if (/^soft(Delete|Remove)/.test(method)) return 'soft delete';
  if (/^(delete|remove|destroy|purge)|And(Delete|Remove)$/.test(method)) return 'delete';
  if (/^(update|upsert|patch|replace|increment|decrement|restore|bulkWrite)|And(Update|Replace)$/.test(method)) return 'update';
  if (/^(create|insert|add|bulkCreate|bulkInsert)/.test(method)) return 'insert';
  if (/^save/.test(method)) return 'save';
  if (/^(find|get|count|exists?|aggregate|estimated|list|search|read|load|fetch|distinct|paginate)/.test(method)) return Read;
  return null;
}
// What each library's methods do to a table: a read, or the kind of change.
const RepoOps: Record<string, string> = {
  find: Read, findOne: Read, findOneBy: Read, findBy: Read, findAndCount: Read, findAndCountBy: Read, findOneOrFail: Read, findOneByOrFail: Read,
  findByIds: Read, count: Read, countBy: Read, exist: Read, exists: Read, existsBy: Read, sum: Read, average: Read, minimum: Read, maximum: Read,
  createQueryBuilder: Read, preload: Read, findAll: Read,
  save: 'save', insert: 'insert', update: 'update', upsert: 'upsert', delete: 'delete', remove: 'delete', softDelete: 'soft delete', softRemove: 'soft delete',
  restore: 'update', recover: 'update', increment: 'update', decrement: 'update', clear: 'delete',
  nativeInsert: 'insert', nativeUpdate: 'update', nativeDelete: 'delete', insertMany: 'insert', upsertMany: 'upsert',
};
const SequelizeOps: Record<string, string> = {
  findAll: Read, findOne: Read, findByPk: Read, findAndCountAll: Read, count: Read, max: Read, min: Read, sum: Read, aggregate: Read,
  findOrCreate: 'insert', findCreateFind: 'insert', create: 'insert', bulkCreate: 'insert', update: 'update', upsert: 'upsert',
  destroy: 'delete', truncate: 'delete', restore: 'update', increment: 'update', decrement: 'update',
};
const MongooseOps: Record<string, string> = {
  find: Read, findOne: Read, findById: Read, countDocuments: Read, estimatedDocumentCount: Read, exists: Read, distinct: Read, aggregate: Read, where: Read,
  create: 'insert', insertMany: 'insert', updateOne: 'update', updateMany: 'update', findOneAndUpdate: 'update', findByIdAndUpdate: 'update',
  replaceOne: 'update', findOneAndReplace: 'update', deleteOne: 'delete', deleteMany: 'delete', findOneAndDelete: 'delete', findByIdAndDelete: 'delete',
  findOneAndRemove: 'delete', findByIdAndRemove: 'delete', remove: 'delete', bulkWrite: 'update',
};
/** Calls on a Mongoose model that read and change no documents. */
const MongooseQuiet = /^(populate|hydrate|init|on|once|off|emit|watch|syncIndexes|createIndexes|ensureIndexes|createCollection|discriminator|startSession|validate|castObject|translateAliases|schema|db|collection|modelName|bind|call|apply|toString|then|catch)$/;
// Bookshelf, with the statics many projects add to its base model (Ghost's findOne, findPage, add, edit, destroy).
const BookshelfOps: Record<string, string> = {
  findOne: Read, findAll: Read, findPage: Read, fetch: Read, fetchAll: Read, fetchPage: Read, count: Read, getByEmail: Read,
  add: 'insert', bulkAdd: 'insert', edit: 'update', bulkEdit: 'update', upsert: 'upsert', destroy: 'delete', bulkDestroy: 'delete', save: 'save',
};
const BookshelfEvents: [RegExp, string[]][] = [
  [/^on(Creating|Created)$/, ['insert']], [/^on(Updating|Updated)$/, ['update']], [/^on(Saving|Saved)$/, ['insert', 'update']], [/^on(Destroying|Destroyed)$/, ['delete']],
];
const InstanceOps: Record<string, string> = { save: 'save', destroy: 'delete', remove: 'delete', softRemove: 'soft delete', deleteOne: 'delete', update: 'update', updateOne: 'update', increment: 'update', decrement: 'update', restore: 'update', reload: Read };
const KyselyOps: Record<string, string> = { selectFrom: Read, insertInto: 'insert', replaceInto: 'insert', updateTable: 'update', deleteFrom: 'delete', mergeInto: 'merge' };
const DrizzleOps: Record<string, string> = { from: Read, innerJoin: Read, leftJoin: Read, rightJoin: Read, fullJoin: Read, crossJoin: Read, insert: 'insert', update: 'update', delete: 'delete' };
const KnexChange: Record<string, string> = { insert: 'insert', update: 'update', del: 'delete', delete: 'delete', truncate: 'truncate', increment: 'update', decrement: 'update', upsert: 'upsert', merge: 'upsert' };
// Calls that take SQL text: pool.query(sql), knex.raw(sql), db.execute(sql), prisma.$queryRawUnsafe(sql), queryRunner.query(sql).
const QueryCall = /^(query|raw|execute|exec|run|all|get|prepare|unsafe|many|one|none|any|oneOrNone|manyOrNone|addSql|\$queryRaw|\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe|executeQuery|sql)$/;
const SqlTag = /^(sql|SQL|raw)$/;
// Hooks: the change they run with.
const HookEvents: [RegExp, string[]][] = [
  [/^(before|after)(bulk)?(create|insert)$/i, ['insert']],
  [/^(before|after)(bulk)?(update|upsert)$/i, ['update']],
  [/^(before|after)(bulk)?save$/i, ['insert', 'update']],
  [/^(before|after)(bulk)?(destroy|remove|softremove|delete)$/i, ['delete']],
];
const MongoHook: Record<string, string[]> = {
  save: ['insert', 'update'], validate: ['insert', 'update'], updateOne: ['update'], updateMany: ['update'], findOneAndUpdate: ['update'], update: ['update'],
  deleteOne: ['delete'], deleteMany: ['delete'], findOneAndDelete: ['delete'], findOneAndRemove: ['delete'], remove: ['delete'], insertMany: ['insert'],
};
const Uncountable = new Set(['advice', 'energy', 'excretion', 'digestion', 'cooperation', 'health', 'justice', 'labour', 'machinery', 'equipment', 'information',
  'pollution', 'sewage', 'paper', 'money', 'species', 'series', 'rain', 'rice', 'fish', 'sheep', 'moose', 'deer', 'news', 'expertise', 'status', 'media']);
const Plural: [RegExp, string][] = [
  [/(m)an$/i, '$1en'], [/(pe)rson$/i, '$1ople'], [/(child)$/i, '$1ren'], [/^(ox)$/i, '$1en'], [/(ax|test)is$/i, '$1es'], [/(octop|vir)us$/i, '$1i'],
  [/(alias|status)$/i, '$1es'], [/(bu)s$/i, '$1ses'], [/(buffal|tomat|potat)o$/i, '$1oes'], [/([ti])um$/i, '$1a'], [/sis$/i, 'ses'],
  [/(?:([^f])fe|([lr])f)$/i, '$1$2ves'], [/(hive)$/i, '$1s'], [/([^aeiouy]|qu)y$/i, '$1ies'], [/(x|ch|ss|sh)$/i, '$1es'], [/(matr|vert|ind)ix|ex$/i, '$1ices'],
  [/([ml])ouse$/i, '$1ice'], [/(quiz)$/i, '$1zes'], [/s$/i, 's'], [/([^a-z])$/i, '$1'], [/$/, 's'],
];

/** Mongoose's collection name for a model (User -> users), and Sequelize's table name (User -> Users). */
export function plural(name: string, lower: boolean): string {
  const s = lower ? name.toLowerCase() : name;
  if (Uncountable.has(s.toLowerCase())) return s;
  for (const [re, to] of Plural) if (re.test(s)) return s.replace(re, to);
  return s;
}
/** TypeORM's and MikroORM's default table name: UserProfile -> user_profile. */
export const snake = (s: string) => s.replace(/([A-Z])([A-Z])([a-z])/g, '$1_$2$3').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function onDeleteOf(v: string | null | undefined): string | null {
  if (!v) return null;
  const a = v.toLowerCase().replace(/[\s_-]+/g, '');
  return a === 'cascade' ? 'Cascade' : a === 'setnull' ? 'SetNull' : a === 'setdefault' ? 'SetDefault' : a === 'restrict' ? 'Restrict' : a === 'noaction' ? 'NoAction' : null;
}
const strip = (e: ts.Expression): ts.Expression => {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isAwaitExpression(x) || ts.isTypeAssertionExpression(x) || ts.isSatisfiesExpression(x)) x = x.expression;
  return x;
};
const lit = (e: ts.Node | undefined): string | null => e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null;
const prop = (o: ts.Node | undefined, name: string): ts.Expression | undefined => {
  if (!o || !ts.isObjectLiteralExpression(o)) return undefined;
  for (const p of o.properties) if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
  return undefined;
};
const decorators = (n: ts.Node): { name: string; args: readonly ts.Expression[] }[] =>
  (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(d => {
    const e = d.expression;
    const c = ts.isCallExpression(e) ? e.expression : e;
    const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
    return { name, args: ts.isCallExpression(e) ? e.arguments : [] };
  });
const nameOf = (n: ts.PropertyName | ts.BindingName | undefined): string | null => n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n)) ? n.text : null;

/** The text of SQL written in code, with each ${...} as a placeholder. */
function sqlText(e: ts.Node): string | null {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map(s => ' _v_ ' + s.literal.text).join('');
  return null;
}
const LooksSql = /^\s*\(?\s*(select\b[\s\S]*\bfrom\b|insert\s+(ignore\s+)?into\b|update\s+\S+\s+set\b|delete\s+from\b|with\s+(recursive\s+)?\w+\s+as\s*\(|create\s+(or\s+replace\s+)?(unique\s+)?(table|view|index|function|procedure|trigger|materialized|type|extension|sequence|schema)\b|alter\s+(table|view|type|sequence)\b|drop\s+(table|view|index|function|procedure|trigger|type)\b|truncate\b|merge\s+into\b|call\s+\w|comment\s+on\b)/i;
const Ddl = /^\s*(create|alter|drop|comment\s+on|rename)\b/i;

export class Libraries {
  private readonly classes = new Map<ts.Node, Model>();     // an entity or model class
  private readonly vars = new Map<ts.Node, Model>();        // const User = model('User', s), const users = pgTable('users', ...)
  private readonly drizzleNames = new Map<string, Model>(); // db.query.users -> the table declared as users
  private readonly schemas = new Map<ts.Node, { columns: string[]; refs: { property: string; target: string }[]; collection: string | null; hooks: { events: string[]; fn: ts.Node; file: string; line: number; name: string }[]; statics: Map<string, ts.Node>; methods: Map<string, ts.Node>; model?: Model }>();
  /** A function written as a static or a method of a Mongoose schema: `this` in it is the model, or a row of it. */
  private readonly schemaFns = new Map<ts.Node, { schema: ts.Node; row: boolean }>();
  private readonly pending: Pending[] = [];
  private readonly hooks: Hook[] = [];
  private readonly baseHooks = new Map<ts.Node, { fn: ts.Node; events: string[]; file: string; line: number }[]>();
  private readonly codeSql = new Map<string, { line: number; text: string }[]>();
  private readonly tableCreators = new Map<ts.Node, { prefix: string; suffix: string }>();
  private readonly supers: { cls: ts.ClassDeclaration; args: ts.Expression[] }[] = [];
  private bound: Map<ts.Node, Model> | null = null;          // a repository class whose constructor hands super() its model
  private readonly knexFields = new Map<ts.Node, Set<string>>(); // a class that runs Knex on a table its subclass names: this.collection
  private readonly medusa: Model[] = [];                     // model.define(...) of Medusa

  constructor(private readonly h: Host) {}

  private table(m: Model): string {
    const e = this.h.facts.entity(`db:table:${m.table.toLowerCase()}`, 'db_table', m.table, m.file, m.line);
    e.attrs.model ??= m.model;
    if (m.collection) e.attrs.collection = true;
    return e.id;
  }
  private spec(sf: ts.SourceFile, name: string): string | null { return this.h.importsOf(sf).get(name)?.spec ?? null; }
  private columns(m: Model, list: string[]): void {
    if (list.length === 0) return;
    const e = this.h.facts.entities.get(this.table(m))!;
    if (!e.attrs.columns) e.attrs.columns = list;
  }

  // ------------------------------------------------------------------ declarations

  /** Entities, models, schemas and tables declared in one file. Runs over every file before any call is read. */
  collect(sf: ts.SourceFile): void {
    const file = this.h.rel(sf);
    const visit = (n: ts.Node): void => {
      if (ts.isClassDeclaration(n) && n.name) {
        this.entityClass(sf, n, file);
        // class SubscriberRepository extends BaseRepository { constructor() { super(Subscriber, ...) } }
        const body = n.members.find(ts.isConstructorDeclaration)?.body;
        for (const st of body?.statements ?? []) {
          const e = ts.isExpressionStatement(st) ? strip(st.expression) : null;
          if (e && ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.SuperKeyword && e.arguments.length > 0) this.supers.push({ cls: n, args: [...e.arguments] });
        }
        // class OrderService extends MedusaInternalService<...>(Order): the base class is made for the model.
        const base = n.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
        if (base && ts.isCallExpression(strip(base)) && (strip(base) as ts.CallExpression).arguments.length > 0) this.supers.push({ cls: n, args: [...(strip(base) as ts.CallExpression).arguments] });
      }
      else if (ts.isVariableDeclaration(n) && n.initializer) this.declared(sf, n, file);
      // module.exports = mongoose.model('User', userSchema), export default model(...): the module is the model.
      else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^(module\.)?exports$/.test(n.left.getText(sf)) && ts.isCallExpression(strip(n.right))) this.declared(sf, n, file);
      else if (ts.isExportAssignment(n) && ts.isCallExpression(strip(n.expression))) this.declared(sf, n, file);
      else if (ts.isCallExpression(n)) { this.declaringCall(sf, n, file); this.knexField(n); }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) this.schemaAssign(n);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  private isModels(e: ts.Expression, depth = 0): boolean {
    const x = strip(e);
    if (ts.isPropertyAccessExpression(x)) return x.name.text === 'models' && /sequelize/i.test(x.expression.getText());
    return depth < 2 && ts.isIdentifier(x) && this.h.declarations(x).some(d => ts.isVariableDeclaration(d) && !!d.initializer && this.isModels(d.initializer, depth + 1));
  }

  /** @BeforeDestroy on a method, or on a static property that holds a function (static removeInfo = async (model) => ...): the changes it runs with. */
  private hookOf(m: ts.ClassElement): string[][] {
    const fn = ts.isMethodDeclaration(m) && m.body ? m : ts.isPropertyDeclaration(m) && m.initializer && (ts.isArrowFunction(strip(m.initializer)) || ts.isFunctionExpression(strip(m.initializer))) ? m : null;
    return fn ? decorators(m).flatMap(d => HookEvents.filter(([re]) => re.test(d.name)).map(([, ev]) => ev)) : [];
  }

  private entityClass(sf: ts.SourceFile, c: ts.ClassDeclaration, file: string): void {
    const className = c.name!.text;
    const line = this.h.line(sf, c);
    let model: Model | null = null;
    for (const d of decorators(c)) {
      const spec = this.spec(sf, d.name) ?? '';
      const opts = d.args.find(a => ts.isObjectLiteralExpression(a));
      if (/^(Entity|ViewEntity|ChildEntity)$/.test(d.name) && /^(@[^/]+\/)?typeorm$/.test(spec)) {
        const name = lit(d.args[0]) ?? lit(prop(opts, 'name')) ?? snake(className);
        model = { table: name, via: 'TypeORM', file, line, model: className };
      } else if (d.name === 'Entity' && spec.startsWith('@mikro-orm/')) {
        const name = lit(prop(opts, 'tableName')) ?? lit(prop(opts, 'collection')) ?? snake(className);
        model = { table: name, via: 'MikroORM', file, line, model: className };
      } else if (d.name === 'Table' && spec === 'sequelize-typescript') {
        const modelName = lit(prop(opts, 'modelName')) ?? className;
        const frozen = prop(opts, 'freezeTableName')?.kind === ts.SyntaxKind.TrueKeyword;
        const name = lit(prop(opts, 'tableName')) ?? (frozen ? modelName : plural(modelName, false));
        model = { table: name, via: 'Sequelize', file, line, model: className, paranoid: prop(opts, 'paranoid')?.kind === ts.SyntaxKind.TrueKeyword };
      } else if (d.name === 'Schema' && spec === '@nestjs/mongoose') {
        const name = lit(prop(opts, 'collection')) ?? plural(className, true);
        model = { table: name, via: 'Mongoose', file, line, model: className, collection: true };
      }
    }
    // Objection: class Person extends Model { static tableName = 'persons' }
    if (!model && c.heritageClauses?.some(h => h.types.some(t => /\bModel$/.test(t.expression.getText(sf)))) && this.spec(sf, 'Model') === 'objection') {
      for (const m of c.members) if (ts.isPropertyDeclaration(m) && nameOf(m.name) === 'tableName' && m.modifiers?.some(x => x.kind === ts.SyntaxKind.StaticKeyword) && lit(m.initializer))
        model = { table: lit(m.initializer)!, via: 'Objection', file, line, model: className };
    }
    if (!model) {
      // A base class of models (class Model extends SequelizeModel { @AfterDestroy static afterDestroyEvent() }): its hooks run for each model below it.
      const own = c.members.flatMap(m => this.hookOf(m).map(ev => ({ fn: m, events: ev, file, line: this.h.line(sf, m) })));
      if (own.length > 0) this.baseHooks.set(c, own);
      // TypeORM subscriber: class X implements EntitySubscriberInterface<User> { afterInsert(...) }
      const sub = c.heritageClauses?.flatMap(h => h.types).find(t => /EntitySubscriberInterface$/.test(t.expression.getText(sf)) && t.typeArguments?.length);
      if (sub) for (const m of c.members) {
        if (!ts.isMethodDeclaration(m) || !m.body) continue;
        const ev = HookEvents.find(([re]) => re.test(nameOf(m.name) ?? ''));
        if (ev) this.hooks.push({ model: sub.typeArguments![0], fn: m, events: ev[1], file, line: this.h.line(sf, m), via: 'TypeORM subscriber' });
      }
      return;
    }
    this.classes.set(c, model);
    this.table(model);
    const cols: string[] = [];
    for (const m of c.members) {
      const ds = decorators(m);
      const pname = nameOf((m as ts.PropertyDeclaration).name) ?? '';
      // Hooks on the class: @BeforeInsert() hashPassword(), @BeforeDestroy static async cleanUp(model).
      const hooked = this.hookOf(m);
      for (const events of hooked) this.hooks.push({ model, fn: m, events, file, line: this.h.line(sf, m), via: model.via });
      if (hooked.length > 0 || ts.isMethodDeclaration(m)) continue;
      if (!ts.isPropertyDeclaration(m) || ds.length === 0) continue;
      const names = ds.map(d => d.name);
      const col = ds.find(d => /^(Column|PrimaryGeneratedColumn|PrimaryColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|ObjectIdColumn|ViewColumn|Property|PrimaryKey|Enum|Prop|CreatedAt|UpdatedAt|DeletedAt)$/.test(d.name));
      const rel = ds.find(d => /^(ManyToOne|OneToOne|BelongsTo|ForeignKey)$/.test(d.name));
      if (col && !rel) {
        const o = col.args.find(a => ts.isObjectLiteralExpression(a));
        const colName = lit(prop(o, 'name')) ?? lit(prop(o, 'field')) ?? lit(prop(o, 'fieldName')) ?? pname;
        const typeArg = lit(col.args[0]) ?? lit(prop(o, 'type')) ?? (col.args[0] && ts.isPropertyAccessExpression(col.args[0]) ? col.args[0].name.text : null) ?? (prop(o, 'type') && ts.isPropertyAccessExpression(prop(o, 'type')!) ? (prop(o, 'type') as ts.PropertyAccessExpression).name.text : null) ?? m.type?.getText(sf) ?? '';
        const primary = names.some(x => /^Primary/.test(x)) || prop(o, 'primary')?.kind === ts.SyntaxKind.TrueKeyword || prop(o, 'primaryKey')?.kind === ts.SyntaxKind.TrueKeyword;
        const unique = prop(o, 'unique')?.kind === ts.SyntaxKind.TrueKeyword;
        cols.push([colName, typeArg.replace(/\s+/g, ' ').slice(0, 40), primary ? 'primary key' : '', unique ? 'unique' : ''].filter(Boolean).join(' '));
      }
      if (rel && (rel.name !== 'OneToOne' || names.includes('JoinColumn') || prop(rel.args.find(a => ts.isObjectLiteralExpression(a)), 'owner'))) {
        const target = rel.args[0];
        const o = rel.args.find(a => ts.isObjectLiteralExpression(a)) ?? ds.find(d => d.name === 'BelongsTo')?.args.find(a => ts.isObjectLiteralExpression(a));
        const how = lit(prop(o, 'onDelete')) ?? lit(prop(o, 'deleteRule'));
        if (target) this.pending.push({ child: model, target, property: pname, onDelete: onDeleteOf(how), via: model.via, file, line: this.h.line(sf, m) });
      }
      // @Prop({ type: Types.ObjectId, ref: 'User' }) or ref: User.name
      const p = ds.find(d => d.name === 'Prop');
      if (p) {
        const o = p.args.find(a => ts.isObjectLiteralExpression(a));
        const ref = prop(o, 'ref');
        if (ref) this.pending.push({ child: model, target: lit(ref) ?? (ts.isPropertyAccessExpression(ref) ? ref.expression : ref), property: pname, onDelete: null, via: 'Mongoose', file, line: this.h.line(sf, m) });
      }
    }
    this.columns(model, cols);
  }

  private declared(sf: ts.SourceFile, d: ts.VariableDeclaration | ts.BinaryExpression | ts.ExportAssignment, file: string): void {
    const init = strip(ts.isVariableDeclaration(d) ? d.initializer! : ts.isBinaryExpression(d) ? d.right : d.expression);
    const own = ts.isVariableDeclaration(d) ? nameOf(d.name) : undefined;
    // const createTable = pgTableCreator((name) => `project_${name}`)
    if (ts.isCallExpression(init) && /^(pg|mysql|sqlite|singlestore)TableCreator$/.test(init.expression.getText(sf))) {
      const f = init.arguments[0];
      let prefix = '', suffix = '';
      if (f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && ts.isTemplateExpression(f.body as ts.Node)) {
        const t = f.body as ts.TemplateExpression;
        prefix = t.head.text; suffix = t.templateSpans[t.templateSpans.length - 1].literal.text;
      }
      this.tableCreators.set(d, { prefix, suffix });
      return;
    }
    // Medusa: model.define('Product', { ... }).cascades({ ... }): the table is the name in snake case.
    for (let x: ts.Expression = init; ts.isCallExpression(x) && ts.isPropertyAccessExpression(strip(x.expression)); x = strip((strip(x.expression) as ts.PropertyAccessExpression).expression)) {
      const pa = strip(x.expression) as ts.PropertyAccessExpression;
      const base = strip(pa.expression);
      if (pa.name.text !== 'define' || !ts.isIdentifier(base) || !/^@medusajs\//.test(this.spec(sf, base.text) ?? '')) continue;
      const a0 = x.arguments[0] && strip(x.arguments[0]);
      const name = lit(a0) ?? lit(prop(a0, 'name'));
      if (!name) break;
      const m: Model = { table: lit(prop(a0, 'tableName')) ?? snake(name), via: 'Medusa', file, line: this.h.line(sf, d), model: name };
      this.vars.set(d, m);
      this.medusa.push(m);
      this.table(m);
      const shape = x.arguments[1];
      if (shape && ts.isObjectLiteralExpression(shape)) this.columns(m, shape.properties.map(p => nameOf(p.name)).filter((y): y is string => !!y));
      return;
    }
    // mongoose.models.User || mongoose.model('User', schema)
    const calls: ts.CallExpression[] = [];
    const look = (x: ts.Node, depth: number) => { if (ts.isCallExpression(x)) calls.push(x); if (depth < 3 && (ts.isBinaryExpression(x) || ts.isParenthesizedExpression(x) || ts.isConditionalExpression(x) || ts.isAsExpression(x))) ts.forEachChild(x, y => look(y, depth + 1)); };
    look(init, 0);
    for (const c of calls) {
      const callee = strip(c.expression);
      const fname = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const line = this.h.line(sf, d);
      // Mongoose
      if (fname === 'model' && lit(c.arguments[0]) && c.arguments.length >= 2 && (this.spec(sf, 'mongoose') || this.spec(sf, 'model') === 'mongoose' || this.importsMongoose(sf) || callee.getText(sf) === 'mongoose.model')) {
        const name = lit(c.arguments[0])!;
        const schema = c.arguments[1] && ts.isIdentifier(c.arguments[1]) ? this.h.declarations(c.arguments[1])[0] : undefined;
        const info = schema ? this.schemas.get(schema) : undefined;
        const coll = lit(c.arguments[2]) ?? info?.collection ?? plural(name, true);
        const m: Model = { table: coll, via: 'Mongoose', file, line, model: name, collection: true };
        this.vars.set(d, m);
        this.table(m);
        if (info) {
          info.model = m;
          this.columns(m, info.columns);
          for (const r of info.refs) this.pending.push({ child: m, target: r.target, property: r.property, onDelete: null, via: 'Mongoose', file, line });
          for (const k of info.hooks) this.hooks.push({ model: m, fn: k.fn, events: k.events, file: k.file, line: k.line, via: 'Mongoose middleware', name: k.name });
        }
        return;
      }
      // Drizzle: pgTable('users', { ... }) or createTable('post', (d) => ({ ... }))
      const creator = ts.isIdentifier(callee) ? this.h.declarations(callee).map(x => this.tableCreators.get(x)).find(Boolean) : undefined;
      if ((/^(pg|mysql|sqlite|singlestore)Table$/.test(fname) && (this.spec(sf, fname) ?? '').startsWith('drizzle-orm')) || creator) {
        const base = lit(c.arguments[0]);
        if (!base) return;
        const name = creator ? creator.prefix + base + creator.suffix : base;
        const m: Model = { table: name, via: 'Drizzle', file, line, model: own ?? name };
        this.vars.set(d, m);
        if (own) this.drizzleNames.set(own, m);
        this.table(m);
        let shape: ts.Node | undefined = c.arguments[1];
        if (shape && (ts.isArrowFunction(shape) || ts.isFunctionExpression(shape))) shape = ts.isParenthesizedExpression(shape.body as ts.Node) ? (shape.body as ts.ParenthesizedExpression).expression : shape.body;
        if (shape && ts.isObjectLiteralExpression(shape)) this.drizzleColumns(sf, m, shape, file);
        return;
      }
      // Sequelize: sequelize.define('User', { ... }, { tableName })
      if (fname === 'define' && lit(c.arguments[0]) && c.arguments[1] && ts.isObjectLiteralExpression(c.arguments[1]) && this.importsFrom(sf, /^sequelize/)) {
        const name = lit(c.arguments[0])!;
        const o = c.arguments[2];
        const frozen = prop(o, 'freezeTableName')?.kind === ts.SyntaxKind.TrueKeyword;
        const m: Model = { table: lit(prop(o, 'tableName')) ?? (frozen ? name : plural(name, false)), via: 'Sequelize', file, line, model: name, paranoid: prop(o, 'paranoid')?.kind === ts.SyntaxKind.TrueKeyword };
        this.vars.set(d, m);
        this.table(m);
        this.columns(m, (c.arguments[1] as ts.ObjectLiteralExpression).properties.map(p => nameOf(p.name)).filter((x): x is string => !!x));
        return;
      }
      // new Schema({ ... }, { collection }) for a Mongoose model made later.
      if (ts.isNewExpression(init)) return;
      // mongoose.Schema({ ... }) without `new` makes a schema all the same.
      if (fname === 'Schema') break;
    }
    if ((ts.isNewExpression(init) || ts.isCallExpression(init)) && /(^|\.)Schema$/.test(init.expression.getText(sf)) && init.arguments?.[0] && ts.isObjectLiteralExpression(init.arguments[0])) {
      const columns: string[] = [], refs: { property: string; target: string }[] = [];
      for (const p of init.arguments[0].properties) {
        const pn = nameOf(p.name);
        if (!pn || !ts.isPropertyAssignment(p)) continue;
        let v = p.initializer;
        if (ts.isArrayLiteralExpression(v) && v.elements[0]) v = v.elements[0];
        const type = ts.isObjectLiteralExpression(v) ? prop(v, 'type')?.getText(sf) ?? 'object' : v.getText(sf);
        const ref = ts.isObjectLiteralExpression(v) ? lit(prop(v, 'ref')) : null;
        columns.push([pn, type.replace(/^(mongoose\.)?Schema\.Types\./, '').slice(0, 30), ts.isObjectLiteralExpression(v) && prop(v, 'unique')?.kind === ts.SyntaxKind.TrueKeyword ? 'unique' : ''].filter(Boolean).join(' '));
        if (ref) refs.push({ property: pn, target: ref });
      }
      this.schemas.set(d, { columns, refs, collection: lit(prop(init.arguments[1], 'collection')), hooks: [], statics: new Map(), methods: new Map() });
    }
  }

  private importsMongoose(sf: ts.SourceFile): boolean { return this.importsFrom(sf, /^mongoose$/); }
  private importsFrom(sf: ts.SourceFile, spec: RegExp): boolean { for (const i of this.h.importsOf(sf).values()) if (spec.test(i.spec)) return true; return false; }

  private drizzleColumns(sf: ts.SourceFile, m: Model, shape: ts.ObjectLiteralExpression, file: string): void {
    const cols: string[] = [];
    for (const p of shape.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const key = nameOf(p.name);
      if (!key) continue;
      // serial('id').primaryKey().notNull(), integer('team_id').references(() => teams.id, { onDelete: 'cascade' })
      const chain: ts.CallExpression[] = [];
      let x: ts.Expression = strip(p.initializer);
      while (ts.isCallExpression(x)) { chain.unshift(x); const ce = strip(x.expression); x = ts.isPropertyAccessExpression(ce) ? strip(ce.expression) : ce; }
      const first = chain[0];
      if (!first) continue;
      const fe = strip(first.expression);
      const type = ts.isIdentifier(fe) ? fe.text : ts.isPropertyAccessExpression(fe) ? fe.name.text : '';
      const colName = lit(first.arguments[0]) ?? key;
      const mods = chain.slice(1).map(c => (ts.isPropertyAccessExpression(c.expression) ? c.expression.name.text : ''));
      cols.push([colName, type, mods.includes('primaryKey') ? 'primary key' : '', mods.includes('notNull') && !mods.includes('primaryKey') ? 'not null' : '', mods.includes('unique') ? 'unique' : ''].filter(Boolean).join(' '));
      const ref = chain.find(c => ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'references');
      if (ref && ref.arguments[0] && (ts.isArrowFunction(ref.arguments[0]) || ts.isFunctionExpression(ref.arguments[0]))) {
        let body = (ref.arguments[0] as ts.ArrowFunction).body as ts.Node;
        if (ts.isBlock(body)) { const r = body.statements.find(ts.isReturnStatement); body = r?.expression ?? body; }
        const target = ts.isPropertyAccessExpression(body as ts.Expression) ? (body as ts.PropertyAccessExpression).expression : null;
        if (target) this.pending.push({ child: m, target, property: colName, onDelete: onDeleteOf(lit(prop(ref.arguments[1], 'onDelete'))), via: 'Drizzle', file, line: this.h.line(sf, p) });
      }
    }
    this.columns(m, cols);
  }

  /** User.init({...}, { sequelize, tableName }), A.belongsTo(B, { onDelete }), schema.pre('save', fn). */
  private declaringCall(sf: ts.SourceFile, c: ts.CallExpression, file: string): void {
    const callee = strip(c.expression);
    if (!ts.isPropertyAccessExpression(callee)) return;
    const method = callee.name.text;
    const recv = strip(callee.expression);
    // Bookshelf: Post = bookshelf.Model.extend({ tableName: 'posts', ... }), const User = db.Model.extend({...})
    if (method === 'extend' && ts.isPropertyAccessExpression(recv) && recv.name.text === 'Model' && c.arguments[0] && ts.isObjectLiteralExpression(strip(c.arguments[0]))) {
      const table = lit(prop(strip(c.arguments[0]) as ts.ObjectLiteralExpression, 'tableName'));
      if (!table) return;
      const up = c.parent;
      const holder = ts.isVariableDeclaration(up) && ts.isIdentifier(up.name) ? up.name
        : ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(up.left) ? up.left : null;
      const statics = c.arguments[1] && ts.isObjectLiteralExpression(strip(c.arguments[1])) ? strip(c.arguments[1]) as ts.ObjectLiteralExpression : undefined;
      const m: Model = { table, via: 'Bookshelf', file, line: this.h.line(sf, c), model: holder?.text ?? table, statics };
      this.table(m);
      // Its events: onDestroying(model) and onCreated(model) methods, as Ghost's base model runs them.
      for (const p of (strip(c.arguments[0]) as ts.ObjectLiteralExpression).properties) {
        const fn = ts.isMethodDeclaration(p) ? p : ts.isPropertyAssignment(p) && (ts.isFunctionExpression(strip(p.initializer)) || ts.isArrowFunction(strip(p.initializer))) ? strip(p.initializer) : null;
        const ev = fn && p.name && ts.isIdentifier(p.name) ? BookshelfEvents.find(([re]) => re.test((p.name as ts.Identifier).text)) : undefined;
        if (fn && ev) this.hooks.push({ model: m, fn, events: ev[1], file, line: this.h.line(sf, p), via: 'Bookshelf' });
      }
      this.vars.set(c, m);
      if (holder) for (const d of ts.isVariableDeclaration(up) ? [up] : this.h.declarations(holder)) this.vars.set(d, m);
      return;
    }
    if (method === 'init' && ts.isIdentifier(recv) && c.arguments[1] && ts.isObjectLiteralExpression(c.arguments[1]) && prop(c.arguments[1], 'sequelize')) {
      const cls = this.h.declarations(recv).find(ts.isClassDeclaration);
      if (!cls || this.classes.has(cls)) return;
      const o = c.arguments[1];
      const name = lit(prop(o, 'modelName')) ?? recv.text;
      const frozen = prop(o, 'freezeTableName')?.kind === ts.SyntaxKind.TrueKeyword;
      const m: Model = { table: lit(prop(o, 'tableName')) ?? (frozen ? name : plural(name, false)), via: 'Sequelize', file, line: this.h.line(sf, cls), model: recv.text, paranoid: prop(o, 'paranoid')?.kind === ts.SyntaxKind.TrueKeyword };
      this.classes.set(cls, m);
      this.table(m);
      if (ts.isObjectLiteralExpression(c.arguments[0])) this.columns(m, c.arguments[0].properties.map(p => nameOf(p.name)).filter((x): x is string => !!x));
      return;
    }
    if (/^(belongsTo|hasMany|hasOne)$/.test(method) && ts.isIdentifier(recv) && c.arguments[0] && ts.isIdentifier(strip(c.arguments[0])) && this.importsFrom(sf, /^sequelize/)) {
      const how = onDeleteOf(lit(prop(c.arguments[1], 'onDelete')));
      const fk = lit(prop(c.arguments[1], 'foreignKey')) ?? '';
      // A.belongsTo(B): A's rows point at B. A.hasMany(B): B's rows point at A.
      this.pending.push({ child: recv as unknown as Model, target: strip(c.arguments[0]), property: fk, onDelete: how, via: 'Sequelize', file, line: this.h.line(sf, c), reverse: method !== 'belongsTo' });
      return;
    }
    // mongoose.model('Article', ArticleSchema); as a statement: the model is asked for by its name elsewhere.
    if (method === 'model' && lit(c.arguments[0]) && c.arguments.length >= 2 && ts.isExpressionStatement(c.parent) && this.importsMongoose(sf)) {
      const name = lit(c.arguments[0])!;
      const schema = ts.isIdentifier(c.arguments[1]) ? this.h.declarations(c.arguments[1])[0] : undefined;
      const info = schema ? this.schemas.get(schema) : undefined;
      const m: Model = { table: lit(c.arguments[2]) ?? info?.collection ?? plural(name, true), via: 'Mongoose', file, line: this.h.line(sf, c), model: name, collection: true };
      this.vars.set(c, m);
      this.table(m);
      if (info) {
        info.model = m;
        this.columns(m, info.columns);
        for (const r of info.refs) this.pending.push({ child: m, target: r.target, property: r.property, onDelete: null, via: 'Mongoose', file, line: m.line });
        for (const k of info.hooks) this.hooks.push({ model: m, fn: k.fn, events: k.events, file: k.file, line: k.line, via: 'Mongoose middleware', name: k.name });
      }
      return;
    }
    // userSchema.static('findByEmail', function () { ... }), userSchema.method('rename', function () { ... })
    if ((method === 'static' || method === 'method') && ts.isIdentifier(recv) && lit(c.arguments[0]) && c.arguments[1]) {
      const decl = this.h.declarations(recv)[0];
      if (decl && this.schemas.has(decl)) this.schemaFn(decl, lit(c.arguments[0])!, strip(c.arguments[1]), method === 'method');
    }
    // userSchema.pre('save', async function () { ... })
    if ((method === 'pre' || method === 'post') && ts.isIdentifier(recv) && lit(c.arguments[0])) {
      const fn = c.arguments.find(a => ts.isFunctionExpression(a) || ts.isArrowFunction(a));
      const events = MongoHook[lit(c.arguments[0])!];
      const decl = this.h.declarations(recv)[0];
      const info = decl ? this.schemas.get(decl) : undefined;
      // pre('save', function hashPassword() {}): named by its function, when it has a name.
      const named = fn && ts.isFunctionExpression(fn) && fn.name ? fn.name.text : null;
      if (fn && events && info) info.hooks.push({ events, fn, file, line: this.h.line(sf, c), name: named ?? `${recv.text}.${method}('${lit(c.arguments[0])}')` });
    }
  }

  private schemaFn(schema: ts.Node, name: string, fn: ts.Node, row: boolean): void {
    if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn) && !ts.isMethodDeclaration(fn)) return;
    const info = this.schemas.get(schema)!;
    (row ? info.methods : info.statics).set(name, fn);
    this.schemaFns.set(fn, { schema, row });
  }

  /** userSchema.statics.isEmailTaken = async function (email) { ... }, ArticleSchema.methods = { uploadAndSave() { ... } } */
  private schemaAssign(n: ts.BinaryExpression): void {
    const left = strip(n.left);
    if (!ts.isPropertyAccessExpression(left)) return;
    const whole = /^(statics|methods)$/.test(left.name.text) ? left : null;
    const one = !whole && ts.isPropertyAccessExpression(strip(left.expression)) && /^(statics|methods)$/.test((strip(left.expression) as ts.PropertyAccessExpression).name.text) ? strip(left.expression) as ts.PropertyAccessExpression : null;
    const holder = whole ?? one;
    if (!holder) return;
    const base = strip(holder.expression);
    const decl = ts.isIdentifier(base) ? this.h.declarations(base)[0] : undefined;
    if (!decl || !this.schemas.has(decl)) return;
    const row = holder.name.text === 'methods';
    const right = strip(n.right);
    if (one) this.schemaFn(decl, left.name.text, right, row);
    else if (ts.isObjectLiteralExpression(right)) for (const p of right.properties) {
      const name = nameOf(p.name);
      if (name && ts.isMethodDeclaration(p)) this.schemaFn(decl, name, p, row);
      else if (name && ts.isPropertyAssignment(p)) this.schemaFn(decl, name, strip(p.initializer), row);
    }
  }

  /** `this` in a static or a method of a Mongoose schema: the model, and whether `this` is a row of it. */
  private schemaThis(x: ts.Node): { model: Model; row: boolean } | null {
    for (let p: ts.Node | undefined = x.parent; p; p = p.parent) {
      if (ts.isArrowFunction(p)) continue;   // an arrow keeps the `this` of what it is in
      if (!ts.isFunctionExpression(p) && !ts.isMethodDeclaration(p) && !ts.isFunctionDeclaration(p)) continue;
      const of = this.schemaFns.get(p);
      const model = of ? this.schemas.get(of.schema)?.model : undefined;
      return of && model ? { model, row: of.row } : null;
    }
    return null;
  }

  /** The schema of a Mongoose model, when it was written where the reader saw it. */
  private schemaOf(m: Model) { for (const info of this.schemas.values()) if (info.model === m) return info; return null; }

  /** The model a module of the repository gives: module.exports = mongoose.model(...), or the property asked for of
   *  module.exports.User = require('./user.model') and module.exports = { User }. */
  private exported(sf: ts.SourceFile, name: string | null, depth: number): Model | null {
    for (const st of sf.statements) {
      if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression) || st.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      const left = st.expression.left.getText(sf), right = strip(st.expression.right);
      if (/^(module\.)?exports$/.test(left)) {
        if (name === null) return this.vars.get(st.expression) ?? this.modelOf(right, depth + 1);
        const p = ts.isObjectLiteralExpression(right) ? right.properties.find(q => nameOf(q.name) === name) : undefined;
        if (p && ts.isPropertyAssignment(p)) return this.modelOf(p.initializer, depth + 1);
        if (p && ts.isShorthandPropertyAssignment(p)) return this.modelOf(p.name, depth + 1);
      } else if (name !== null && new RegExp(`^(module\\.)?exports\\.${name}$`).test(left)) return this.modelOf(right, depth + 1);
    }
    return null;
  }

  /** What a function of the repository gives back, when that is a model or a row of one: getUserById = id => User.findById(id). */
  private returned(callee: ts.Expression, depth: number): Model | null {
    const key = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
    if (!key) return null;
    for (const d of this.h.declarations(key)) {
      const fn = ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) ? d
        : (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer && (ts.isArrowFunction(strip(d.initializer)) || ts.isFunctionExpression(strip(d.initializer))) ? strip(d.initializer) as ts.ArrowFunction : null;
      if (!fn || !fn.body || fn.getSourceFile().isDeclarationFile) continue;
      const given: ts.Expression[] = [];
      if (!ts.isBlock(fn.body)) given.push(fn.body);
      else { const visit = (x: ts.Node): void => { if (isFunctionLike(x)) return; if (ts.isReturnStatement(x) && x.expression) given.push(x.expression); ts.forEachChild(x, visit); }; ts.forEachChild(fn.body, visit); }
      for (const g of given) { const m = this.modelOf(g, depth + 1); if (m) return m; }
    }
    return null;
  }

  /** The reads and changes a static or a method of a schema makes through `this`, laid on the function that calls it
   *  when the function expression is not a thing of its own in the store. */
  private throughSchemaFn(owner: string, m: Model, fn: ts.Node, depth = 0): void {
    const id = this.h.idOf(fn);
    const sf = fn.getSourceFile();
    if (id && id !== owner) { this.h.facts.edge(owner, 'calls', id, this.h.rel(sf), this.h.line(sf, fn)); return; }
    const info = this.schemaOf(m);
    const visit = (x: ts.Node): void => {
      if (x !== fn && isFunctionLike(x) && !ts.isArrowFunction(x)) return;
      if (ts.isCallExpression(x)) {
        const c = strip(x.expression);
        if (ts.isPropertyAccessExpression(c) && strip(c.expression).kind === ts.SyntaxKind.ThisKeyword) {
          const row = this.schemaFns.get(fn)?.row === true, name = c.name.text;
          const op = row ? InstanceOps[name] : MongooseOps[name];
          if (op && Object.hasOwn(row ? InstanceOps : MongooseOps, name)) this.use(owner, m, op, this.h.rel(sf), this.h.line(sf, x));
          else { const next = (row ? info?.methods : info?.statics)?.get(name); if (next && next !== fn && depth < 3) this.throughSchemaFn(owner, m, next, depth + 1); }
        }
      }
      ts.forEachChild(x, visit);
    };
    visit(fn);
  }

  // ------------------------------------------------------------------ calls

  /** The model or table an expression stands for: a model class, a model variable, a repository of an entity. */
  /** What a method of the repository does to its own model: this.destroy(), this.update(...), this.findAll(...). */
  private selfOp(callee: ts.PropertyAccessExpression, ops: Record<string, string>, m?: Model): { op: string; sets: string[] } | null {
    // Without the packages' types the checker may not know the row (Document.build(...)): the method of the model's classes by name.
    let decls = this.h.declarations(callee.name);
    if (decls.length === 0 && m) {
      const own = [...this.classes].find(([, v]) => v === m)?.[0] as ts.ClassDeclaration | undefined;
      for (let c = own, i = 0; c && i < 6 && decls.length === 0; c = this.baseOf(c), i++)
        decls = c.members.filter(x => ts.isMethodDeclaration(x) && x.name.getText() === callee.name.text);
    }
    for (const d of decls) {
      if (!ts.isMethodDeclaration(d) || !d.body || d.getSourceFile().isDeclarationFile) continue;
      let found: string | null = null;
      const sets: string[] = [];
      const visit = (x: ts.Node): void => {
        if (isFunctionLike(x)) return;
        // Options it turns on for the change: { event: { publish: true } }.
        if (ts.isPropertyAssignment(x) && x.initializer.kind === ts.SyntaxKind.TrueKeyword && ts.isIdentifier(x.name)) sets.push(x.name.text);
        if (!found && ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
          const k = x.expression.name.text;
          found = Object.hasOwn(InstanceOps, k) ? InstanceOps[k] : Object.hasOwn(ops, k) ? ops[k] : null;
        }
        ts.forEachChild(x, visit);
      };
      ts.forEachChild(d.body, visit);
      if (found) return { op: found, sets };
    }
    return null;
  }

  /** afterDestroyEvent(model) { this.insertEvent('delete', model) }, where insertEvent names `${namespace}.${name}` from
   *  this.eventNamespace ?? this.tableName: the event a hook records for a model (users.delete), and the option it waits for. */
  private hookEvent(fn: ts.Node, cls: ts.ClassDeclaration | undefined, m: Model): { name: string; file: string; line: number; only: string | null; named: boolean } | null {
    const body = ts.isMethodDeclaration(fn) ? fn.body : ts.isPropertyDeclaration(fn) && fn.initializer ? strip(fn.initializer) : null;
    if (!body) return null;
    let out: { name: string; file: string; line: number; only: string | null; named: boolean } | null = null;
    const visit = (x: ts.Node): void => {
      // Recorded only sometimes (if (model.changed('title'))): not said.
      if (out || ts.isIfStatement(x) || ts.isConditionalExpression(x) || ts.isBinaryExpression(x) && /^(&&|\|\||\?\?)$/.test(x.operatorToken.getText())) return;
      if (ts.isCallExpression(x)) {
        const callee = strip(x.expression);
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : ts.isIdentifier(callee) ? callee : null;
        const i = x.arguments.findIndex(a => ts.isStringLiteralLike(strip(a)));
        for (const d of name && i >= 0 ? this.h.declarations(name) : []) {
          if (!(ts.isMethodDeclaration(d) || ts.isFunctionDeclaration(d)) || !d.body || !d.parameters[i] || !ts.isIdentifier(d.parameters[i].name)) continue;
          const t = this.eventTemplate(d.body, (d.parameters[i].name as ts.Identifier).text, cls, m);
          if (t) { out = { ...t, name: `${t.space}.${(strip(x.arguments[i]) as ts.StringLiteral).text}` }; return; }
        }
      }
      ts.forEachChild(x, visit);
    };
    visit(body);
    return out;
  }

  private eventTemplate(body: ts.Block, param: string, cls: ts.ClassDeclaration | undefined, m: Model): { space: string; file: string; line: number; only: string | null; named: boolean } | null {
    let t: ts.TemplateExpression | undefined;
    const visit = (x: ts.Node): void => {
      if (t || isFunctionLike(x)) return;
      if (ts.isTemplateExpression(x) && x.head.text === '' && x.templateSpans.length === 2 && x.templateSpans[0].literal.text === '.' && x.templateSpans[1].literal.text === ''
          && ts.isPropertyAssignment(x.parent) && /^(name|event|eventName|type)$/.test(x.parent.name.getText())
          && new RegExp(`\\b${param}\\b`).test(x.templateSpans[1].expression.getText())) t = x;
      else ts.forEachChild(x, visit);
    };
    visit(body);
    if (!t) return null;
    // The namespace: this.eventNamespace when the model sets one, else the table.
    const ns = strip(t.templateSpans[0].expression);
    const decl = ts.isIdentifier(ns) ? this.h.declarations(ns).find(ts.isVariableDeclaration) : undefined;
    const text = (decl?.initializer ?? ns).getText();
    const own = (n: string) => {
      for (let c: ts.ClassDeclaration | undefined = cls, i = 0; c && i < 6; c = this.baseOf(c), i++)
        for (const p of c.members) if (ts.isPropertyDeclaration(p) && p.name.getText() === n && lit(p.initializer)) return lit(p.initializer);
      return null;
    };
    const space = (/\beventNamespace\b/.test(text) ? own('eventNamespace') : null) ?? (/\btableName\b/.test(text) ? m.table : null);
    if (!space) return null;
    // if (!context.event?.publish) return; before it: the event is recorded only when the change asks for it.
    let only: string | null = null;
    for (const st of body.statements) {
      if (st.pos >= t.pos) break;
      if (ts.isIfStatement(st) && ts.isPrefixUnaryExpression(st.expression) && st.expression.operator === ts.SyntaxKind.ExclamationToken
          && (ts.isReturnStatement(st.thenStatement) || ts.isBlock(st.thenStatement) && st.thenStatement.statements.length === 1 && ts.isReturnStatement(st.thenStatement.statements[0]))) {
        const g = strip(st.expression.operand);
        if (ts.isPropertyAccessExpression(g)) only = g.name.text;
      }
    }
    const sf = t.getSourceFile();
    // `${namespace}.${context.event.name ?? name}`: the change can name the event itself.
    return { space, file: this.h.rel(sf), line: this.h.line(sf, t), only, named: t.templateSpans[1].expression.getText() !== param };
  }

  /** Tables of an ORM of the project's own, by the name the code asks for them with. */
  private readonly ownOrm = new Map<string, Model>();

  private modelOf(e: ts.Expression, depth = 0): Model | null {
    const x = strip(e);
    if (depth > 6) return null;
    // this.create(...) in a static method of a model, this.save() in one of its own methods.
    if (x.kind === ts.SyntaxKind.ThisKeyword) {
      const own = this.schemaThis(x);
      if (own) return own.model;
      for (let p: ts.Node | undefined = x.parent; p; p = p.parent) {
        if (ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p)) return null;
        if (ts.isClassDeclaration(p) || ts.isClassExpression(p)) return this.classes.get(p) ?? null;
      }
      return null;
    }
    if (ts.isCallExpression(x)) {
      const c = strip(x.expression);
      // An ORM of the project's own: getRepository<WorkspaceMemberWorkspaceEntity>('workspaceMember') names its table with the string,
      // when no model is known for the name or the class.
      const named = ts.isPropertyAccessExpression(c) && /^get\w*Repository\w*$/.test(c.name.text) && x.typeArguments?.length === 1 ? lit(x.arguments[0]) : null;
      if (named && /^[A-Za-z]\w*$/.test(named) && ts.isTypeReferenceNode(x.typeArguments![0])) {
        const t = x.typeArguments![0] as ts.TypeReferenceNode;
        const known = this.byModelName(named) ?? this.modelOfType(t);
        if (known) return known;
        const cls = this.h.declarations(ts.isIdentifier(t.typeName) ? t.typeName : t.typeName.right).find(ts.isClassDeclaration);
        if (cls?.name && this.h.idOf(cls)) {
          const m: Model = this.ownOrm.get(named) ?? { table: named, via: "the project's own ORM", file: this.h.rel(cls.getSourceFile()), line: this.h.line(cls.getSourceFile(), cls), model: cls.name.text };
          this.ownOrm.set(named, m);
          return m;
        }
      }
      // this.dataSource.getRepository(User), Document.scope('x'), Document.unscoped()
      if (ts.isPropertyAccessExpression(c) && /^(getRepository|getTreeRepository|getMongoRepository|getCustomRepository)$/.test(c.name.text) && x.arguments[0]) return this.modelOf(x.arguments[0], depth + 1);
      if (ts.isIdentifier(c) && /^(getRepository|getTreeRepository|getMongoRepository)$/.test(c.text) && x.arguments[0]) return this.modelOf(x.arguments[0], depth + 1);
      if (ts.isPropertyAccessExpression(c) && /^(scope|unscoped|schema|withTransaction|extend)$/.test(c.name.text)) return this.modelOf(c.expression, depth + 1);
      // await User.findById(id): a row of that model. Post.forge({ id }), Post.where(...) in Bookshelf.
      if (ts.isPropertyAccessExpression(c) && /^(find\w*|create|build|upsert|insert|save|forge)$/.test(c.name.text)) return this.modelOf(c.expression, depth + 1);
      if (ts.isPropertyAccessExpression(c) && /^(where|query)$/.test(c.name.text)) { const m = this.modelOf(c.expression, depth + 1); return m?.via === 'Bookshelf' ? m : null; }
      // bookshelf.model('Post', Post) registers a model and gives it back; bookshelf.model('Post') looks it up.
      if (ts.isPropertyAccessExpression(c) && c.name.text === 'model' && lit(x.arguments[0])) return x.arguments[1] ? this.modelOf(x.arguments[1], depth + 1) : this.byModelName(lit(x.arguments[0])!);
      // require('./user.model'): the model that module is.
      if (ts.isIdentifier(c) && c.text === 'require' && lit(x.arguments[0])) { const from = this.h.moduleOf(lit(x.arguments[0])!, x.getSourceFile()); return from ? this.exported(from, null, depth) : null; }
      // require('./tutorial.model.js')(mongoose): the model the function that module exports gives back.
      if (ts.isCallExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'require' && lit(c.arguments[0])) {
        const from = this.h.moduleOf(lit(c.arguments[0])!, x.getSourceFile());
        for (const st of from?.statements ?? []) {
          if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression) || !/^(module\.)?exports$/.test(st.expression.left.getText(from!))) continue;
          const fn = strip(st.expression.right);
          if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) continue;
          const given: ts.Expression[] = [];
          if (!ts.isBlock(fn.body)) given.push(fn.body);
          else { const visit = (y: ts.Node): void => { if (isFunctionLike(y)) return; if (ts.isReturnStatement(y) && y.expression) given.push(y.expression); ts.forEachChild(y, visit); }; ts.forEachChild(fn.body, visit); }
          for (const g of given) { const m = this.modelOf(g, depth + 1); if (m) return m; }
        }
        return null;
      }
      // getUserById(id), where that function gives back User.findById(id): a row of the model.
      return depth < 3 ? this.returned(c, depth) : null;
    }
    if (!ts.isIdentifier(x) && !ts.isPropertyAccessExpression(x)) return null;
    // sequelize.models.User, this.sequelize!.models.event, or a name for them (const models = this.sequelize.models): a model by its name.
    if (ts.isPropertyAccessExpression(x) && this.isModels(x.expression)) {
      const name = x.name.text.toLowerCase();
      return [...this.classes.values()].find(m => m.via === 'Sequelize' && m.model.toLowerCase() === name) ?? null;
    }
    const key = ts.isPropertyAccessExpression(x) ? x.name : x;
    for (const d of this.h.declarations(key)) {
      const m = this.classes.get(d) ?? this.vars.get(d);
      if (m) return m;
      // module.exports.User = require('./user.model'), exports.User = User: what is assigned.
      if (ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent) && d.parent.left === d && depth < 6) { const held = this.modelOf(d.parent.right, depth + 1); if (held) return held; }
      if (ts.isBinaryExpression(d) && d.operatorToken.kind === ts.SyntaxKind.EqualsToken && depth < 6) { const held = this.vars.get(d) ?? this.modelOf(d.right, depth + 1); if (held) return held; }
      // const { User } = require('../models'): the property of that name the module gives.
      if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && ts.isVariableDeclaration(d.parent.parent) && d.parent.parent.initializer && depth < 6) {
        const init = strip(d.parent.parent.initializer);
        if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'require' && lit(init.arguments[0])) {
          const from = this.h.moduleOf(lit(init.arguments[0])!, d.getSourceFile());
          const held = from ? this.exported(from, (d.propertyName ?? d.name).getText(), depth) : null;
          if (held) return held;
        }
      }
      // module.exports = { Post: ghostBookshelf.model('Post', Post) }, or { Post }: what the property holds.
      if (ts.isPropertyAssignment(d) && depth < 4) { const held = this.modelOf(d.initializer, depth + 1); if (held) return held; }
      if (ts.isShorthandPropertyAssignment(d) && depth < 4) { const held = this.modelOf(d.name, depth + 1); if (held) return held; }
      // A parameter or property: its type (Repository<User>, Model<CatDocument>), or how it was injected.
      if (ts.isParameter(d) || ts.isPropertyDeclaration(d) || ts.isPropertySignature(d) || ts.isVariableDeclaration(d)) {
        for (const dec of decorators(d)) if (/^(InjectRepository|InjectModel)$/.test(dec.name) && dec.args[0]) {
          const a = strip(dec.args[0]);
          const from = ts.isPropertyAccessExpression(a) && a.name.text === 'name' ? a.expression : a;
          if (ts.isStringLiteral(from)) { const m = this.byModelName(from.text); if (m) return m; }
          const m = this.modelOf(from, depth + 1);
          if (m) return m;
        }
        const t = (d as ts.ParameterDeclaration).type;
        if (t && ts.isTypeReferenceNode(t)) {
          for (const arg of t.typeArguments ?? []) {
            const m = this.modelOfType(arg);
            if (m) return m;
          }
          const m = this.modelOfType(t);
          if (m) return m;
        }
        const init = (d as ts.VariableDeclaration).initializer;
        if (init && depth < 3) {
          const s = strip(init);
          // const user = new User(...), await User.findOne(...): a row of that model.
          if (ts.isNewExpression(s)) { const m = this.modelOf(s.expression, depth + 1); if (m) return m; }
          const m = this.modelOf(s, depth + 1);
          if (m) return m;
        }
      }
      // A repository class: class UserRepository extends Repository<User>
      if (ts.isClassDeclaration(d)) {
        for (const h of d.heritageClauses ?? []) for (const t of h.types) for (const arg of t.typeArguments ?? []) { const m = this.modelOfType(arg); if (m) return m; }
        for (const dec of decorators(d)) if (dec.name === 'EntityRepository' && dec.args[0]) { const m = this.modelOf(dec.args[0], depth + 1); if (m) return m; }
      }
    }
    // this.models.User, models.Post, db.User: a model by its name, from an object of models made where the reader cannot follow
    // (a models/index.js that loads every file of its folder, or models handed to a constructor).
    if (ts.isPropertyAccessExpression(x) && /^[A-Z]/.test(x.name.text)) {
      const holder = strip(x.expression);
      const last = ts.isPropertyAccessExpression(holder) ? holder.name.text : ts.isIdentifier(holder) ? holder.text : '';
      if (/^(models?|db|database|orm)$/i.test(last)) return this.byModelName(x.name.text);
    }
    return null;
  }

  /** this.knex(this.collection), this.knex.insert(row).into(this.collection): a base class whose table its subclass names. */
  private knexField(n: ts.CallExpression): void {
    const a = n.arguments[0] && strip(n.arguments[0]);
    if (!a || !ts.isPropertyAccessExpression(a) || a.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
    const callee = strip(n.expression);
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    if (name !== 'knex' && !(/^(from|into|table)$/.test(name) && ts.isPropertyAccessExpression(callee) && /knex|trx|transaction/i.test(callee.expression.getText()))) return;
    let c: ts.Node | undefined = n.parent;
    while (c && !ts.isClassDeclaration(c)) c = c.parent;
    if (!c) return;
    const fields = this.knexFields.get(c) ?? new Set<string>();
    fields.add(a.name.text);
    this.knexFields.set(c, fields);
  }

  /** The base class of a class, through the checker: class TasksService extends ItemsService. */
  private baseOf(c: ts.ClassDeclaration): ts.ClassDeclaration | undefined {
    const base = c.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    if (!base) return undefined;
    let sym: ts.Symbol | undefined;
    try { sym = this.h.checker().getSymbolAtLocation(base.expression); } catch { return undefined; }
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = this.h.checker().getAliasedSymbol(sym);
    return sym?.declarations?.find(ts.isClassDeclaration);
  }

  /** super('tasks', options) to a base class that runs Knex on this.collection, which its constructor sets from that argument. */
  private knexBound(s: { cls: ts.ClassDeclaration; args: ts.Expression[] }): Model | null {
    let at = this.baseOf(s.cls);
    for (let i = 0; at && i < 5 && !this.knexFields.has(at); i++) at = this.baseOf(at);
    if (!at) return null;
    const fields = this.knexFields.get(at)!;
    const ctor = at.members.find(ts.isConstructorDeclaration);
    let arg: ts.Expression | undefined;
    if (ctor && at === this.baseOf(s.cls)) {
      const index = ctor.parameters.findIndex(p => ts.isIdentifier(p.name) && (fields.has(p.name.text) && ts.getModifiers(p)?.length
        || (ctor.body?.statements ?? []).some(st => ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isPropertyAccessExpression(st.expression.left) && st.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword && fields.has(st.expression.left.name.text)
          && ts.isIdentifier(strip(st.expression.right)) && (strip(st.expression.right) as ts.Identifier).text === (p.name as ts.Identifier).text)));
      if (index >= 0) arg = s.args[index];
    }
    arg ??= s.args.find(x => lit(x) !== null);
    const name = arg ? lit(arg) : null;
    if (!name) return null;
    const sf = s.cls.getSourceFile();
    return { table: name.split('.').pop()!, via: 'Knex', file: this.h.rel(sf), line: this.h.line(sf, arg!), model: name };
  }

  /** The model a value's class is bound to by its constructor, or by a base class's. */
  private repositoryOf(e: ts.Expression): Model | null {
    if (this.bound === null) {
      this.bound = new Map();
      for (const s of this.supers) {
        let m: Model | null = null;
        for (const a of s.args) { m = this.modelOf(a); if (m) break; }
        m ??= this.knexFields.size > 0 ? this.knexBound(s) : null;
        if (m) this.bound.set(s.cls, m);
      }
    }
    if (this.bound.size === 0) return null;
    let decls: readonly ts.Declaration[] = [];
    try { decls = this.h.checker().getTypeAtLocation(e).getSymbol()?.declarations ?? []; } catch { return null; }
    for (const d of decls) {
      let c: ts.ClassDeclaration | undefined = ts.isClassDeclaration(d) ? d : undefined;
      for (let i = 0; c && i < 5; i++) {
        const m = this.bound.get(c);
        if (m) return m;
        const base = c.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
        let sym = base ? this.h.checker().getSymbolAtLocation(base.expression) : undefined;
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = this.h.checker().getAliasedSymbol(sym);
        c = sym?.declarations?.find(ts.isClassDeclaration);
      }
    }
    return null;
  }

  /** The Medusa model a generated method names: Products, ProductCategories, product_variant. */
  private medusaModel(names: string): Model | null {
    const tries = [names.replace(/ies$/, 'y'), names.replace(/(s|x|ch|sh)es$/, '$1'), names.replace(/s$/, ''), names].map(snake);
    for (const t of tries) { const m = this.medusa.find(x => snake(x.model) === t); if (m) return m; }
    return null;
  }

  private byModelName(name: string): Model | null {
    for (const m of [...this.classes.values(), ...this.vars.values()]) if (m.model === name) return m;
    return null;
  }

  private modelOfType(t: ts.TypeNode): Model | null {
    if (!ts.isTypeReferenceNode(t)) return null;
    const name = ts.isIdentifier(t.typeName) ? t.typeName : t.typeName.right;
    for (const d of this.h.declarations(name)) {
      const m = this.classes.get(d);
      if (m) return m;
      // type CatDocument = HydratedDocument<Cat> or Cat & Document
      if (ts.isTypeAliasDeclaration(d)) {
        const inner = ts.isTypeReferenceNode(d.type) ? d.type.typeArguments?.[0] : ts.isIntersectionTypeNode(d.type) ? d.type.types[0] : undefined;
        if (inner) { const x = this.modelOfType(inner); if (x) return x; }
      }
      if (ts.isClassDeclaration(d)) for (const h of d.heritageClauses ?? []) for (const ht of h.types) for (const arg of ht.typeArguments ?? []) { const x = this.modelOfType(arg); if (x) return x; }
    }
    return null;
  }

  /** The model of a value's type, when it is a row of an entity class: async remove(user: User) { user.remove() }. */
  private rowOf(e: ts.Expression): Model | null {
    try {
      const t = this.h.checker().getTypeAtLocation(e);
      for (const d of t.getSymbol()?.declarations ?? []) { const m = this.classes.get(d); if (m) return m; }
    } catch { /* no type */ }
    return null;
  }

  // byName: the method whose name gave the operation (deleteBySubscriber deletes); the edge is then worked out, not read.
  private use(owner: string, m: Model, op: string, file: string, line: number, via?: string, method?: string, byName?: string): { attrs: Record<string, unknown> } {
    // A table named by a call (knex('users')) is placed where the schema declares it, not where it is used.
    const t = /^(Knex|Kysely|SQL in code)$/.test(m.via) ? this.h.facts.entity(`db:table:${m.table.toLowerCase()}`, 'db_table', m.table).id : this.table(m);
    const e = this.h.facts.edge(owner, op === Read ? 'reads_table' : 'writes_table', t, file, line, byName ? 'inferred' : 'parsed');
    e.attrs.via = via ?? m.via;
    if (byName) { e.attrs.by_name = byName; e.attrs.rule = 'orm.operation-by-method-name'; }
    // A paranoid Sequelize model's destroy only sets deletedAt; TypeORM's softDelete does the same. An update that
    // sets deletedAt to a value marks the rows deleted: updateTable('pages').set({ deletedAt: new Date() }).
    const marks = op === 'update' && this.at ? softSet(this.at) : null;
    const soft = op === 'soft delete' || op === 'delete' && m.paranoid || marks !== null;
    if (op !== Read) e.attrs.op = soft ? 'soft delete' : op;
    if (soft) e.attrs.soft = marks !== null ? `sets ${marks}` : m.paranoid ? 'a paranoid Sequelize model' : method ?? 'softDelete';
    if (op !== Read && this.at && inCatch(this.at)) e.attrs.on_failure = true;
    if (op !== Read && this.at && conditional(this.at)) e.attrs.cond = true;
    return e;
  }

  /** The call being read: a change it makes in a catch is the undoing of a failed step, not the work. */
  private at: ts.Node | null = null;

  /** A call that reads or changes a table. True when it is one. */
  call(sf: ts.SourceFile, n: ts.CallExpression, owner: string): boolean {
    this.at = n;
    try { return this.callAt(sf, n, owner); } finally { this.at = null; }
  }

  private callAt(sf: ts.SourceFile, n: ts.CallExpression, owner: string): boolean {
    const file = this.h.rel(sf), line = this.h.line(sf, n);
    const callee = strip(n.expression);
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
    if (!method) return false;
    const recv = ts.isPropertyAccessExpression(callee) ? strip(callee.expression) : null;

    // SQL text: pool.query('SELECT ...'), queryRunner.query(`CREATE TABLE ...`), knex.raw(...)
    if (QueryCall.test(method) && n.arguments[0]) {
      const text = sqlText(strip(n.arguments[0]));
      if (text && LooksSql.test(text)) { this.sql(owner, text, file, line, n); return true; }
    }
    // Kysely: db.selectFrom('person'), db.deleteFrom('pet as p'), and its schema builder.
    if (Object.hasOwn(KyselyOps, method) && lit(n.arguments[0])) {
      const name = lit(n.arguments[0])!.split(/\s+as\s+|\s+/i)[0];
      this.use(owner, { table: name.split('.').pop()!, via: 'Kysely', file, line, model: name }, KyselyOps[method], file, line);
      return true;
    }
    if (recv && /^(createTable|createTableIfNotExists|alterTable|table|dropTable|dropTableIfExists|renameTable)$/.test(method) && lit(n.arguments[0]) && /\.schema\b|\bschema$/.test(recv.getText(sf))) {
      if (!undoing(n)) this.builder(sf, n, method, file, line);
      return true;
    }
    // Drizzle: db.select().from(users), db.insert(users), db.delete(users), db.query.users.findMany()
    if (Object.hasOwn(DrizzleOps, method) && n.arguments[0] && ts.isIdentifier(strip(n.arguments[0]))) {
      const m = this.modelOf(n.arguments[0]);
      if (m && m.via === 'Drizzle') { this.use(owner, m, DrizzleOps[method], file, line); return true; }
    }
    if (recv && /^(findMany|findFirst)$/.test(method) && ts.isPropertyAccessExpression(recv) && ts.isPropertyAccessExpression(strip(recv.expression)) && (strip(recv.expression) as ts.PropertyAccessExpression).name.text === 'query') {
      const m = this.drizzleNames.get(recv.name.text);
      if (m) { this.use(owner, m, Read, file, line); return true; }
    }
    // Knex: knex('users').where(...).del(), this.knex.from('users'), trx.insert(row).into('orders')
    if (lit(n.arguments[0]) && (ts.isIdentifier(callee) || (recv && ts.isPropertyAccessExpression(callee) && /^(from|into|table|withSchema|knex)$/.test(method)))) {
      const root = ts.isIdentifier(callee) ? callee : this.rootOf(callee);
      // bookshelf.knex('comments'), this.knex('users'): the knex a library holds.
      if ((method === 'knex' || root && this.isKnex(sf, root)) && !/\.schema\b/.test(callee.getText(sf))) {
        if (method === 'withSchema') return false;
        let op = Read;
        for (let p: ts.Node = n; p.parent && ts.isPropertyAccessExpression(p.parent) && p.parent.parent && ts.isCallExpression(p.parent.parent); p = p.parent.parent)
          if (Object.hasOwn(KnexChange, p.parent.name.text)) op = KnexChange[p.parent.name.text];
        if (method === 'into') op = 'insert';
        const name = lit(n.arguments[0])!.split(/\s+as\s+|\s+/i)[0];
        this.use(owner, { table: name.split('.').pop()!, via: 'Knex', file, line, model: name }, op, file, line);
        return true;
      }
    }
    // trx(this.collection).whereIn(...).delete(): a change to a table only named when the program runs.
    if (n.arguments.length === 1 && !lit(n.arguments[0]) && (ts.isIdentifier(callee) && this.isKnex(sf, callee) || recv && method === 'knex' && recv.kind === ts.SyntaxKind.ThisKeyword)) {
      let op: string | null = null;
      for (let p: ts.Node = n; p.parent && ts.isPropertyAccessExpression(p.parent) && p.parent.parent && ts.isCallExpression(p.parent.parent); p = p.parent.parent)
        if (Object.hasOwn(KnexChange, p.parent.name.text)) op = KnexChange[p.parent.name.text];
      if (op && op !== Read && !undoing(n)) {
        const e = this.h.facts.edge(owner, 'writes_runtime_table', owner, file, line);
        e.attrs.op = op;
        e.attrs.text = `${callee.getText(sf)}(${strip(n.arguments[0]).getText(sf)})`.replace(/\s+/g, ' ').slice(0, 60);
        if (inCatch(n)) e.attrs.on_failure = true;
      }
    }
    if (!recv || this.classes.size === 0 && this.vars.size === 0 && this.knexFields.size === 0) return false;
    // A repository class bound to its model: subscriberRepository.delete(q) deletes subscribers; the method's name says
    // read or change. The model it holds counts too: subscriberRepository._model.distinct(...).
    const repo = this.repositoryOf(recv);
    const byName = repo ? opByName(method) : null;
    if (repo && byName) {
      const e = this.use(owner, repo, byName, file, line, `${repo.via}, through a repository`, undefined, method);
      let named: string | undefined;
      try { named = this.h.checker().getTypeAtLocation(recv).getSymbol()?.name; } catch { /* not known */ }
      if (named && /^[A-Z]\w*$/.test(named)) e.attrs.repository = named;
      // A class of this repository: its method is also called, so what else it does (checks, other tables) is read too.
      let own = false;
      try { own = (this.h.checker().getTypeAtLocation(recv).getSymbol()?.declarations ?? []).some(d => ts.isClassLike(d) && !d.getSourceFile().isDeclarationFile && !d.getSourceFile().fileName.includes('/node_modules/')); } catch { /* not known */ }
      return !own;
    }
    // Only the field that holds the model: this.cache.clear() in a service bound to a table does not empty the table.
    const held = ts.isPropertyAccessExpression(recv) && /^_?(model|entity|repository|repo)$/i.test(recv.name.text) ? this.repositoryOf(strip(recv.expression)) : null;
    if (held && Object.hasOwn(held.via === 'Mongoose' ? MongooseOps : held.via === 'Sequelize' ? SequelizeOps : RepoOps, method)) {
      this.use(owner, held, (held.via === 'Mongoose' ? MongooseOps : held.via === 'Sequelize' ? SequelizeOps : RepoOps)[method], file, line);
      return true;
    }
    // A model, an entity's repository, or the class itself: User.findAll(), this.userRepository.delete(id), userModel.find()
    // A service method Medusa makes from a model's name: productService.softDeleteProducts(ids) on the Product model.
    const made = this.medusa.length > 0 ? /^(list|listAndCount|retrieve|create|update|upsert|delete|softDelete|restore)([A-Z]\w*)$/.exec(method) : null;
    const of = made ? this.medusaModel(made[2]) : null;
    if (made && of) {
      const op = { list: Read, listAndCount: Read, retrieve: Read, create: 'insert', update: 'update', upsert: 'upsert', delete: 'delete', softDelete: 'soft delete', restore: 'update' }[made[1]]!;
      this.use(owner, of, op, file, line, 'Medusa, a service method made from the model', method);
      return true;
    }
    // this.save() in a method of a Mongoose schema: `this` is a row of the model.
    const self = recv.kind === ts.SyntaxKind.ThisKeyword ? this.schemaThis(recv) : null;
    if (self?.row) {
      if (Object.hasOwn(InstanceOps, method)) { this.use(owner, self.model, InstanceOps[method], file, line); return true; }
      const next = this.schemaOf(self.model)?.methods.get(method);
      if (next) this.throughSchemaFn(owner, self.model, next);
      return false;
    }
    const m = this.modelOf(recv);
    if (m) {
      const ops = m.via === 'Sequelize' ? SequelizeOps : m.via === 'Mongoose' ? MongooseOps : m.via === 'Bookshelf' ? BookshelfOps : RepoOps;
      // User.isEmailTaken(email), user.rename(name): a static or a method the schema was given, which runs through `this`.
      if (m.via === 'Mongoose' && !Object.hasOwn(ops, method)) {
        const info = this.schemaOf(m), row = !this.isModelName(recv) && this.isRow(recv);
        const fn = (row ? info?.methods : info?.statics)?.get(method);
        if (fn) { this.throughSchemaFn(owner, m, fn); return false; }
        if (row && Object.hasOwn(InstanceOps, method)) { this.use(owner, m, InstanceOps[method], file, line); return true; }
        // A static the reader has no code for (a plugin's: User.paginate(filter)): said, not guessed.
        if (!row && this.isModelName(recv) && !MongooseQuiet.test(method))
          this.h.facts.gap(`a call on a Mongoose model whose code the reader did not find (a plugin's method, or a static added where it does not look): what it reads or changes in ${m.table} is not known`, owner, file, line);
      }
      if (Object.hasOwn(ops, method)) {
        this.use(owner, m, ops[method], file, line);
        // Post.destroy(options) where the model writes its own destroy (Bookshelf statics): that code runs too.
        const own = m.statics?.properties.find(p => p.name && ts.isIdentifier(p.name) && p.name.text === method);
        const fn = own && (ts.isMethodDeclaration(own) ? own : ts.isPropertyAssignment(own) ? strip(own.initializer) : null);
        const id = fn ? this.h.idOf(fn) : undefined;
        if (id && id !== owner) this.h.facts.edge(owner, 'calls', id, file, line);
        return true;
      }
      if (Object.hasOwn(InstanceOps, method) && this.isRow(recv)) { this.use(owner, m, InstanceOps[method], file, line); return true; }
      // A repository class of the application's own around the library's (WorkspaceScopedRepository.insertAndReturnOne): its method's name says.
      let typeName: string | undefined;
      try { typeName = this.h.checker().getTypeAtLocation(recv).getSymbol()?.name; } catch { /* not known */ }
      const own = typeName && /Repository$/.test(typeName) ? opByName(method) : null;
      if (own) { this.use(owner, m, own, file, line, undefined, undefined, method).attrs.repository = typeName; return true; }
      // user.destroyWithCtx(ctx): a method the model gets from a base class of the repository, which runs this.destroy().
      if (ts.isPropertyAccessExpression(callee)) this.throughBase(owner, m, callee, n, ops, file, line);
      return false;
    }
    // An entity manager: manager.save(User, data), em.find(User, {}), em.persistAndFlush(user)
    if ((Object.hasOwn(RepoOps, method) || /^(persist|persistAndFlush|removeAndFlush)$/.test(method)) && n.arguments[0]) {
      const a = strip(n.arguments[0]);
      const cls = ts.isIdentifier(a) ? this.h.declarations(a).map(d => this.classes.get(d)).find(Boolean) : undefined;
      if (cls) { this.use(owner, cls, RepoOps[method] ?? 'save', file, line); return true; }
      if (/^(save|remove|softRemove|persist|persistAndFlush|removeAndFlush|insert)$/.test(method)) {
        const row = this.rowOf(a);
        if (row) { this.use(owner, row, /remove/i.test(method) ? 'delete' : method === 'insert' ? 'insert' : 'save', file, line); return true; }
      }
    }
    // A row: user.save(), document.destroy(); document.saveWithCtx(ctx) through a base class, for a row of a type.
    if (recv && ts.isPropertyAccessExpression(callee)) {
      const row = this.rowOf(recv);
      if (row && Object.hasOwn(InstanceOps, method)) { this.use(owner, row, InstanceOps[method], file, line); return true; }
      if (row) this.throughBase(owner, row, callee, n, row.via === 'Sequelize' ? SequelizeOps : row.via === 'Mongoose' ? MongooseOps : row.via === 'Bookshelf' ? BookshelfOps : RepoOps, file, line);
    }
    return false;
  }

  /** document.publish(...) where the checker cannot type the row (its package is not installed): the model class's own
   *  method by that name, or one of a base class in this repository. */
  methodOfRow(recv: ts.Expression, name: string): ts.MethodDeclaration | undefined {
    const m = this.modelOf(recv) ?? this.rowOf(recv);
    const own = m ? [...this.classes].find(([, v]) => v === m)?.[0] as ts.ClassDeclaration | undefined : undefined;
    for (let c = own, i = 0; c && i < 6; c = this.baseOf(c), i++) {
      const found = c.members.find((x): x is ts.MethodDeclaration => ts.isMethodDeclaration(x) && !!x.body && x.name.getText() === name);
      if (found) return found;
    }
    return undefined;
  }

  /** const document = Document.build({...}) or new User(): a row not yet in the table. */
  private fresh(e: ts.Expression): boolean {
    const x = strip(e);
    if (!ts.isIdentifier(x)) return false;
    return this.h.declarations(x).some(d => {
      const init = ts.isVariableDeclaration(d) && d.initializer ? strip(d.initializer) : null;
      return !!init && (ts.isNewExpression(init) || ts.isCallExpression(init) && ts.isPropertyAccessExpression(strip(init.expression)) && (strip(init.expression) as ts.PropertyAccessExpression).name.text === 'build');
    });
  }

  /** user.destroyWithCtx(ctx): a method the model gets from a base class of the repository, which runs this.destroy(). */
  private throughBase(owner: string, m: Model, callee: ts.PropertyAccessExpression, n: ts.CallExpression, ops: Record<string, string>, file: string, line: number): void {
    const op = this.selfOp(callee, ops, m);
    if (!op) return;
    // A row made just before (Document.build(...), new User()): its save adds it.
    const e = this.use(owner, m, op.op === 'save' && this.fresh(callee.expression) ? 'insert' : op.op, file, line, `${m.via}, through ${callee.name.text}`);
    if (op.sets.length === 0) return;
    e.attrs.sets = [...new Set(op.sets)].sort();
    e.attrs.model = m.model;
    // this.saveWithCtx(ctx, undefined, { name: 'delete' }): the change names its event.
    const named = n.arguments.map(a => strip(a)).filter(ts.isObjectLiteralExpression).map(o => lit(prop(o, 'name'))).find(Boolean);
    if (named) e.attrs.event = named;
  }

  /** A value that holds a row rather than the model: const user = new User(...), a parameter typed User. */
  /** The expression names the model itself (User, models.User), not something made from it. */
  private isModelName(e: ts.Expression): boolean {
    const x = strip(e);
    return (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x)) && /^[A-Z]/.test(ts.isIdentifier(x) ? x.text : x.name.text);
  }

  private isRow(e: ts.Expression): boolean {
    const x = strip(e);
    const key = ts.isPropertyAccessExpression(x) ? x.name : ts.isIdentifier(x) ? x : null;
    if (!key) return false;
    for (const d of this.h.declarations(key)) {
      if (this.classes.has(d) || this.vars.has(d)) return false;
      const init = (d as ts.VariableDeclaration).initializer;
      if (init && (ts.isNewExpression(strip(init)) || ts.isCallExpression(strip(init)))) return true;
      if ((ts.isParameter(d) || ts.isPropertyDeclaration(d)) && (d as ts.ParameterDeclaration).type && !/Repository|Model</.test((d as ts.ParameterDeclaration).type!.getText())) return true;
    }
    return false;
  }

  /** SQL tagged templates: sql`SELECT ...`, Prisma.sql`...`, prisma.$queryRaw`...`. */
  tagged(sf: ts.SourceFile, n: ts.TaggedTemplateExpression, owner: string): void {
    // The tag itself, or the thing it is taken from: sql.unsafe`...`, sql.type(shape)`...` (slonik).
    let tag = strip(n.tag);
    if (ts.isCallExpression(tag)) tag = strip(tag.expression);
    const name = ts.isIdentifier(tag) ? tag.text : ts.isPropertyAccessExpression(tag) ? tag.name.text : '';
    const from = ts.isPropertyAccessExpression(tag) && ts.isIdentifier(strip(tag.expression)) ? (strip(tag.expression) as ts.Identifier).text : '';
    if (!SqlTag.test(name) && !SqlTag.test(from) && !/^\$(queryRaw|executeRaw)(Unsafe)?$/.test(name)) return;
    const text = sqlText(n.template);
    if (text && LooksSql.test(text)) this.sql(owner, text, this.h.rel(sf), this.h.line(sf, n), n);
  }

  private sql(owner: string, raw: string, file: string, line: number, at?: ts.Node): void {
    const text = blank(raw);
    // A table a test makes for itself says nothing about the schema.
    if ((Ddl.test(text) || /;\s*(create|alter|drop)\b/i.test(text)) && !(at && undoing(at)) && !this.h.facts.tests.has(file)) {
      const list = this.codeSql.get(file) ?? this.codeSql.set(file, []).get(file)!;
      list.push({ line, text });
    }
    for (const u of sqlUses(text).uses) {
      // The name is a value put into the text (`DELETE FROM ${sql.identifier([this.tableName])}`): which table is not in the code.
      if (u.name === '_v_') { this.h.facts.gap('SQL whose table is not in the code', owner, file, line); continue; }
      if (u.what === 'calls') { this.h.facts.edge(owner, 'calls_procedure', this.h.facts.entity(`db:procedure:${u.name.toLowerCase()}`, 'db_procedure', u.name).id, file, line).attrs.via = 'SQL in code'; continue; }
      if (Ddl.test(text)) continue;
      this.use(owner, { table: u.name, via: 'SQL in code', file, line, model: u.name }, u.what === 'reads' ? Read : u.op ?? 'update', file, line);
    }
  }

  private rootOf(e: ts.Expression): ts.Expression | null {
    let x = strip(e);
    for (let i = 0; i < 20; i++) {
      if (ts.isPropertyAccessExpression(x)) { if (x.expression.kind === ts.SyntaxKind.ThisKeyword) return x; x = strip(x.expression); }
      else if (ts.isCallExpression(x)) x = strip(x.expression);
      else return ts.isIdentifier(x) ? x : null;
    }
    return null;
  }

  private readonly knexFiles = new Map<ts.SourceFile, boolean>();
  /** Whether a file's whole export is a Knex instance made there. */
  private exportsKnex(sf: ts.SourceFile): boolean {
    let v = this.knexFiles.get(sf);
    if (v !== undefined) return v;
    v = false;
    const made = (x: ts.Expression): boolean => {
      const c = strip(x);
      if (ts.isIdentifier(c)) return this.h.declarations(c).some(d => ts.isVariableDeclaration(d) && !!d.initializer && made(d.initializer));
      if (!ts.isCallExpression(c)) return false;
      const f = strip(c.expression);
      if (ts.isCallExpression(f)) return /^require\(\s*['"]knex['"]\s*\)$/.test(f.getText(sf));
      const name = ts.isIdentifier(f) ? f : ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) ? f.expression : null;
      return !!name && this.spec(sf, name.text) === 'knex';
    };
    for (const s of sf.statements) {
      if (ts.isExportAssignment(s) && made(s.expression)) v = true;
      else if (ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) && s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && /^module\.exports$/.test(s.expression.left.getText(sf)) && made(s.expression.right)) v = true;
    }
    this.knexFiles.set(sf, v);
    return v;
  }

  /** A Knex instance: typed Knex or Knex.Transaction, made by knex(...), or named knex in a file that imports it. */
  private isKnex(sf: ts.SourceFile, e: ts.Expression): boolean {
    const key = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null;
    if (!key) return false;
    for (const d of this.h.declarations(key)) {
      const t = (d as ts.ParameterDeclaration).type?.getText();
      if (t && /^(Knex(\.\w+)?|Transaction|Knex\.Transaction)(<.*>)?$/.test(t.trim())) return true;
      const init = (d as ts.VariableDeclaration).initializer;
      if (init && /^(knex|Knex|require\(\s*['"]knex['"]\s*\))\s*\(/.test(init.getText().trim())) return true;
      if (ts.isImportSpecifier(d) || ts.isImportClause(d)) { const spec = this.spec(sf, key.text); if (spec === 'knex') return true; }
    }
    // const db = require('./db'), import db from '../db': a file of the repository whose whole export is a Knex instance
    // (module.exports = knex({…}), export default knex({…})).
    const from = this.h.importsOf(sf).get(key.text);
    if (from && (from.imported === 'default' || from.imported === '*' || from.imported === key.text) && /^[.@~#/]/.test(from.spec) && ts.isIdentifier(e)) {
      const target = this.h.moduleOf(from.spec, sf);
      if (target && this.exportsKnex(target)) return true;
    }
    return /^(knex|trx)$/i.test(key.text) && this.importsFrom(sf, /^knex$/);
  }

  /** knex.schema.createTable('users', (t) => { ... }) and db.schema.createTable('person').addColumn(...): written as SQL for the SQL reader. */
  private builder(sf: ts.SourceFile, n: ts.CallExpression, method: string, file: string, line: number): void {
    const table = lit(n.arguments[0])!;
    const q = (s: string) => `[${s.replace(/[[\]]/g, '')}]`;
    const ref = (s: string) => { const p = s.split('.'); return p.length > 1 ? q(p[p.length - 2]) : null; };
    const out: string[] = [];
    if (/^drop/.test(method)) out.push(`DROP TABLE ${q(table)}`);
    else if (method === 'renameTable' && lit(n.arguments[1])) out.push(`ALTER TABLE ${q(table)} RENAME TO ${q(lit(n.arguments[1])!)}`);
    else {
      const cols: string[] = [], adds: string[] = [], drops: string[] = [], fks: string[] = [];
      const fn = n.arguments[1];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name)) {
        // Knex: t.string('email').notNullable(); t.integer('team_id').references('id').inTable('teams').onDelete('CASCADE')
        const p = fn.parameters[0].name.text;
        const visit = (x: ts.Node): void => {
          if (ts.isExpressionStatement(x)) {
            const chain: ts.CallExpression[] = [];
            let e: ts.Expression = strip(x.expression);
            while (ts.isCallExpression(e)) { chain.unshift(e); const ce = strip(e.expression); e = ts.isPropertyAccessExpression(ce) ? strip(ce.expression) : ce; }
            if (!ts.isIdentifier(e) || e.text !== p || !chain[0]) return;
            const at = (k: number) => (ts.isPropertyAccessExpression(chain[k].expression) ? chain[k].expression.name.text : '');
            const kind = at(0), col = lit(chain[0].arguments[0]);
            const mods = chain.slice(1).map((c, k) => ({ name: at(k + 1), arg: lit(c.arguments[0]) }));
            const refCol = mods.find(m => m.name === 'references')?.arg, inTable = mods.find(m => m.name === 'inTable')?.arg;
            const del = mods.find(m => m.name === 'onDelete')?.arg;
            const parent = inTable ? q(inTable) : refCol ? ref(refCol) : null;
            if (kind === 'dropColumn' && col) drops.push(col);
            else if (kind === 'foreign' && col && parent) fks.push(`FOREIGN KEY (${q(col)}) REFERENCES ${parent}${del ? ` ON DELETE ${del}` : ''}`);
            else if (kind === 'timestamps') cols.push('[created_at] timestamp', '[updated_at] timestamp');
            else if (col && !/^(primary|unique|index|dropForeign|dropIndex|dropUnique|dropPrimary|renameColumn|comment|engine|charset|collate|inherits|check)$/.test(kind)) {
              const flags = [/increments$/i.test(kind) || mods.some(m => m.name === 'primary') ? 'PRIMARY KEY' : '', mods.some(m => m.name === 'notNullable') ? 'NOT NULL' : '', mods.some(m => m.name === 'unique') ? 'UNIQUE' : ''].filter(Boolean).join(' ');
              (method === 'createTable' || method === 'createTableIfNotExists' ? cols : adds).push(`${q(col)} ${kind}${flags ? ' ' + flags : ''}${parent ? ` REFERENCES ${parent}${del ? ` ON DELETE ${del}` : ''}` : ''}`);
            }
          } else ts.forEachChild(x, visit);
        };
        visit(fn.body);
      } else {
        // Kysely: .addColumn('owner_id', 'integer', (col) => col.references('person.id').onDelete('cascade').notNull())
        for (let p: ts.Node = n; p.parent && ts.isPropertyAccessExpression(p.parent) && p.parent.parent && ts.isCallExpression(p.parent.parent); p = p.parent.parent) {
          const call = p.parent.parent, name = p.parent.name.text;
          const col = lit(call.arguments[0]);
          if (name === 'addColumn' && col) {
            const type = lit(call.arguments[1]) ?? 'unknown';
            const cb = call.arguments[2]?.getText(sf) ?? '';
            const r = /\.references\(\s*['"`]([\w.]+)['"`]\s*\)/.exec(cb), del = /\.onDelete\(\s*['"`]([\w ]+)['"`]\s*\)/.exec(cb);
            const def = `${q(col)} ${type.replace(/[^\w() ,]/g, '')}${/\.primaryKey\(\)/.test(cb) ? ' PRIMARY KEY' : ''}${/\.notNull\(\)/.test(cb) ? ' NOT NULL' : ''}${/\.unique\(\)/.test(cb) ? ' UNIQUE' : ''}${r && ref(r[1]) ? ` REFERENCES ${ref(r[1])}${del ? ` ON DELETE ${del[1]}` : ''}` : ''}`;
            (method === 'createTable' ? cols : adds).push(def);
          } else if (name === 'dropColumn' && col) drops.push(col);
          else if (name === 'addForeignKeyConstraint' && call.arguments[1] && ts.isArrayLiteralExpression(call.arguments[1]) && lit(call.arguments[2])) {
            const c = call.arguments[1].elements.map(e => lit(e)).filter((x): x is string => !!x);
            const del = /\.onDelete\(\s*['"`]([\w ]+)['"`]\s*\)/.exec(call.parent?.getText(sf) ?? '');
            fks.push(`FOREIGN KEY (${c.map(q).join(', ')}) REFERENCES ${q(lit(call.arguments[2])!)}${del ? ` ON DELETE ${del[1]}` : ''}`);
          }
        }
      }
      if (method === 'createTable' || method === 'createTableIfNotExists') out.push(`CREATE TABLE ${q(table)} (${[...cols, ...fks].join(', ')})`);
      else {
        for (const a of adds) out.push(`ALTER TABLE ${q(table)} ADD ${a}`);
        for (const d of drops) out.push(`ALTER TABLE ${q(table)} DROP COLUMN ${q(d)}`);
        for (const f of fks) out.push(`ALTER TABLE ${q(table)} ADD ${f}`);
        if (out.length === 0) out.push(`ALTER TABLE ${q(table)} ADD [_] x`, `ALTER TABLE ${q(table)} DROP COLUMN [_]`);
      }
    }
    if (this.h.facts.tests.has(file)) return;
    const list = this.codeSql.get(file) ?? this.codeSql.set(file, []).get(file)!;
    list.push({ line, text: out.join(';\n') });
  }

  // ------------------------------------------------------------------ finish

  /** Relations and hooks, once every model is known; then the SQL of .sql files and of the code, in migration order. */
  finish(sqlFiles: { file: string; text: string }[]): void {
    const f = this.h.facts;
    const related = new Map([...f.edges.values()].filter(e => e.rel === 'relates_to').map(e => [`${e.src}>${e.dst}`, e]));
    for (const p of this.pending) {
      const parent = this.targetModel(p.target);
      let child: Model | null = p.child;
      if (ts.isIdentifier(p.child as unknown as ts.Node)) child = this.modelOf(p.child as unknown as ts.Identifier);
      if (!parent || !child) continue;
      const [from, to] = p.reverse ? [parent, child] : [child, parent];
      const src = this.table(from), dst = this.table(to);
      const had = related.get(`${src}>${dst}`);
      if (had) { if (p.onDelete && !had.attrs.on_delete) had.attrs.on_delete = p.onDelete; continue; }
      if (src === dst && !p.property) continue;
      const e = f.edge(src, 'relates_to', dst, p.file, p.line);
      related.set(`${src}>${dst}`, e);
      e.attrs.via = p.via;
      if (p.property) e.attrs.property = p.property;
      e.attrs.kind = 'one';
      if (p.onDelete) e.attrs.on_delete = p.onDelete;
    }
    if (this.baseHooks.size > 0)
      for (const [c, model] of this.classes) {
        let at = c as ts.ClassDeclaration | undefined;
        for (let i = 0; at && i < 6; i++) {
          const base = at.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
          let sym = base ? this.h.checker().getSymbolAtLocation(base.expression) : undefined;
          if (sym && sym.flags & ts.SymbolFlags.Alias) sym = this.h.checker().getAliasedSymbol(sym);
          at = sym?.declarations?.find(ts.isClassDeclaration);
          for (const k of (at && this.baseHooks.get(at)) ?? []) this.hooks.push({ model, fn: k.fn, events: k.events, file: k.file, line: k.line, via: model.via, inherited: true, cls: c as ts.ClassDeclaration });
        }
      }
    for (const k of this.hooks) {
      const m = ts.isTypeNode(k.model as ts.Node) ? this.modelOfType(k.model as ts.TypeNode) : k.model as Model;
      const id = this.h.idOf(k.fn) ?? (ts.isPropertyDeclaration(k.fn) && k.fn.initializer ? this.h.idOf(strip(k.fn.initializer)) : null) ?? `js:module:${k.file}`;
      if (!m) continue;
      const w = f.edge(id, 'watches_table', this.table(m), k.file, k.line);
      w.attrs.via = k.via;
      w.attrs.events = k.events;
      w.attrs.hook = true;
      if (k.name) w.attrs.name = k.name;
      if (k.inherited) w.attrs.inherited = true;
      // The event the hook records, named after the table: users.delete.
      const ev = this.hookEvent(k.fn, k.cls ?? [...this.classes].find(([, v]) => v === m)?.[0] as ts.ClassDeclaration | undefined, m);
      if (ev && id !== `js:module:${k.file}`) {
        f.entity(`event:${ev.name}`, 'event', ev.name);
        const e = f.edge(id, 'publishes', `event:${ev.name}`, ev.file, ev.line);
        e.attrs.via = 'a model hook';
        e.attrs.tables = [...new Set([...((e.attrs.tables as string[] | undefined) ?? []), this.table(m)])];
        e.attrs.models = [...new Set([...((e.attrs.models as string[] | undefined) ?? []), m.model])];
        if (ev.only) e.attrs.only = ev.only;
        if (ev.named) e.attrs.named = true;
      }
    }
    // Code SQL joins the .sql files: each file's statements at their own lines, so places stay right.
    const texts = new Map(sqlFiles.map(x => [x.file, x.text]));
    for (const [file, list] of this.codeSql) {
      let text = '', at = 1;
      for (const s of list.sort((a, b) => a.line - b.line)) {
        if (s.line > at) { text += '\n'.repeat(s.line - at); at = s.line; }
        text += s.text + ';\n';
        at += (s.text.match(/\n/g)?.length ?? 0) + 1;
      }
      texts.set(file, text);
    }
    if (texts.size === 0) return;
    const keyOf = new Map([...texts.keys()].map(k => [/\.sql$/i.test(k) ? k : `${k}.sql`, k]));
    writeSql(f, readSql(migrationOrder([...keyOf.keys()]).map(k => keyOf.get(k)!).map(file => ({ file, text: texts.get(file)! }))));
  }

  private targetModel(t: ts.Node | string): Model | null {
    if (typeof t === 'string') return this.byModelName(t);
    let x: ts.Node = t;
    // () => User, () => teams.id
    if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) { const b = x.body; x = ts.isBlock(b) ? b.statements.find(ts.isReturnStatement)?.expression ?? b : b; }
    if (ts.isStringLiteral(x)) return this.byModelName(x.text);
    if (ts.isPropertyAccessExpression(x) && x.name.text === 'name') x = x.expression;
    return ts.isExpression(x as ts.Node) ? this.modelOf(x as ts.Expression) : null;
  }
}

/** Inside the part of a migration that undoes it (down, rollback): its DROP TABLE is not the schema. */
function undoing(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (!ts.isFunctionLike(p)) continue;
    const parent = p.parent;
    const name = (p as ts.FunctionDeclaration).name && nameOf((p as ts.FunctionDeclaration).name as ts.PropertyName)
      || parent && ts.isVariableDeclaration(parent) && nameOf(parent.name)
      || parent && ts.isPropertyAssignment(parent) && nameOf(parent.name)
      || parent && ts.isBinaryExpression(parent) && ts.isPropertyAccessExpression(parent.left) && parent.left.name.text
      || '';
    if (/^(down|rollback|revert|undo)$/i.test(name)) return true;
  }
  return false;
}

/** Tables, relations, views, procedures, triggers and filled tables from SQL, into facts. */
export function writeSql(f: Facts, s: SqlSchema): void {
  const table = (name: string, file: string | null = null, line: number | null = null) => f.entity(`db:table:${name.toLowerCase()}`, 'db_table', name, file, line);
  for (const t of s.tables.values()) {
    const e = table(t.name, t.file, t.line);
    if (t.schema) e.attrs.schema = t.schema;
    if (!e.attrs.columns && t.columns.length) e.attrs.columns = t.columns.map(c => [c.name, c.type, c.primary ? 'primary key' : '', c.notNull && !c.primary ? 'not null' : '', c.unique ? 'unique' : ''].filter(Boolean).join(' '));
  }
  const related = new Set([...f.edges.values()].filter(e => e.rel === 'relates_to').map(e => `${e.src}>${e.dst}`));
  for (const r of s.relations) {
    const src = table(r.table).id, dst = table(r.parent).id;
    if (related.has(`${src}>${dst}`)) {
      // A relation a model gives too: what the database does on a delete is in the SQL (ON DELETE CASCADE), and said there.
      if (r.onDelete)
        for (const e of [...f.edges.values()].filter(e => e.rel === 'relates_to' && e.src === src && e.dst === dst && !e.attrs.on_delete)) {
          e.attrs.on_delete = r.onDelete;
          e.attrs.on_delete_at = `${r.file}:${r.line}`;
        }
      continue;
    }
    related.add(`${src}>${dst}`);
    const e = f.edge(src, 'relates_to', dst, r.file, r.line);
    e.attrs.via = 'SQL';
    e.attrs.property = r.columns.join(', ');
    e.attrs.kind = 'one';
    if (r.onDelete) e.attrs.on_delete = r.onDelete;
  }
  for (const r of s.routines) {
    const kind = r.kind === 'view' ? 'db_view' : r.kind === 'trigger' ? 'db_trigger' : 'db_procedure';
    const id = r.kind === 'view' ? `db:view:${r.name.toLowerCase()}` : r.kind === 'trigger' ? `db:trigger:${r.name.toLowerCase()}` : `db:procedure:${r.name.toLowerCase()}`;
    const e = f.entity(id, kind, r.name, r.file, r.line);
    if (r.kind === 'function') e.attrs.function = true;
    for (const u of r.uses) {
      if (u.what === 'calls') { f.edge(e.id, 'calls_procedure', f.entity(`db:procedure:${u.name.toLowerCase()}`, 'db_procedure', u.name).id, r.file, r.line).attrs.via = 'SQL'; continue; }
      const g = f.edge(e.id, u.what === 'writes' ? 'writes_table' : 'reads_table', table(u.name).id, r.file, r.line);
      g.attrs.via = 'SQL';
      if (u.op) g.attrs.op = u.op;
    }
    if (r.kind === 'trigger' && r.on) {
      e.attrs.on = r.on;
      if (r.events?.length) e.attrs.events = r.events;
      const w = f.edge(e.id, 'watches_table', table(r.on).id, r.file, r.line);
      w.attrs.via = 'SQL';
      if (r.events?.length) w.attrs.events = r.events;
      if (r.runs) f.edge(e.id, 'calls_procedure', f.entity(`db:procedure:${r.runs.toLowerCase()}`, 'db_procedure', r.runs).id, r.file, r.line).attrs.via = 'SQL';
    }
  }
  for (const x of s.fills) {
    if (!/\.sql$/i.test(x.file)) continue;
    const script = f.entity(`sql:script:${x.file}`, 'sql_script', x.file.split('/').pop()!, x.file, 1);
    const g = f.edge(script.id, 'writes_table', table(x.table).id, x.file, x.line);
    g.attrs.via = 'SQL script';
    g.attrs.op = x.op;
  }
  for (const g of s.gaps) f.gap(g.reason, null, g.file, g.line);
  // A view read as if it were a table (`FROM active_users`, in SQL or in the code): the reads go to the view.
  const views = new Map([...f.entities.values()].filter(e => e.kind === 'db_view').map(e => [e.name.toLowerCase(), e.id]));
  for (const t of [...f.entities.values()].filter(e => e.kind === 'db_table' && !e.file && views.has(e.name.toLowerCase()))) {
    const view = views.get(t.name.toLowerCase())!;
    for (const g of [...f.edges.values()].filter(g => g.src === t.id || g.dst === t.id)) {
      f.edges.delete(g.id);
      Object.assign(f.edge(g.src === t.id ? view : g.src, g.rel, g.dst === t.id ? view : g.dst, g.file, g.line, g.provenance, g.origin).attrs, g.attrs);
    }
    f.entities.delete(t.id);
  }
}

/** A function written inside another: what it does runs later, if at all. */
function isFunctionLike(x: ts.Node): boolean {
  return ts.isArrowFunction(x) || ts.isFunctionExpression(x) || ts.isFunctionDeclaration(x);
}
