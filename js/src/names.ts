// How the names of .NET code are said: without the namespace, without type parameters, an overload with what it takes.
// The names in the store are the full ones; these are the forms the answers print and the forms a question may be typed in.

const Types = new Set(['class', 'record', 'struct', 'interface', 'enum', 'delegate', 'module']);
const Members = new Set(['method', 'property', 'field', 'constructor', 'event', 'enum_member', 'external']);

/** A name without its namespace: Shop.Orders.OrderService.Place -> OrderService.Place; a type keeps its own name only. */
export function brief(kind: string, name: string): string {
  const paren = name.indexOf('(');
  const bare = paren > 0 ? name.slice(0, paren) : name;
  const cuts: number[] = [];
  let depth = 0;
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i];
    if (ch === '<' || ch === '[') depth++;
    else if (ch === '>' || ch === ']') depth--;
    else if (ch === '.' && depth === 0 && i + 1 < bare.length && bare[i + 1] !== '<') cuts.push(i);
  }
  const type = Types.has(kind);
  if (!type && !Members.has(kind)) return name;
  const keep = type ? 1 : 2;
  return cuts.length < keep ? bare : bare.slice(cuts[cuts.length - keep] + 1);
}

/** The name without its parameter list. */
export function bare(name: string): string {
  const paren = name.indexOf('(');
  return paren > 0 ? name.slice(0, paren) : name;
}

/** The name without its parameter list and without what it is nested in: Shop.Orders.Place(int) -> Place. */
export function short(name: string): string {
  const b = bare(name);
  return b.slice(b.lastIndexOf('.') + 1);
}

/** A name without the type parameters of its types: TransactionBehavior<TRequest, TResponse>.Handle -> TransactionBehavior.Handle.
 * Program.<Main>$ keeps its brackets: they are part of the name. */
export function noArgs(name: string): string {
  if (!name.includes('<')) return name;
  let out = '';
  let depth = 0;
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '(' && depth === 0) { out += name.slice(i); break; }
    if (ch === '<' && (depth > 0 || (i > 0 && /[\p{L}\p{N}]/u.test(name[i - 1])))) { depth++; continue; }
    if (ch === '>' && depth > 0) { depth--; continue; }
    if (depth === 0) out += ch;
  }
  return out;
}

/** Where the parameter list at the end of an id starts: -1 when it has none. A project name can hold brackets too. */
export function open(id: string): number {
  if (!id.endsWith(')')) return -1;
  let depth = 0;
  for (let i = id.length - 1; i >= 0; i--) {
    if (id[i] === ')') depth++;
    else if (id[i] === '(' && --depth === 0) return i;
  }
  return -1;
}

const Namespaces = /(?:[A-Za-z_][A-Za-z0-9_]*\.)+/g;

/** What a method takes, from its id, as it is written in code: (Nullable<Int32>, CatalogItem). */
export function taking(id: string): string {
  const at = open(id);
  if (at < 0) return '';
  const parts: string[] = [];
  let depth = 0, start = at + 1;
  for (let i = at + 1; i < id.length - 1; i++) {
    const ch = id[i];
    if (ch === '{' || ch === '<' || ch === '[') depth++;
    else if (ch === '}' || ch === '>' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) { parts.push(id.slice(start, i)); start = i + 1; }
  }
  if (start < id.length - 1) parts.push(id.slice(start, -1));
  return '(' + parts.map(p => p.trim().replace(Namespaces, '').replace(/\{/g, '<').replace(/\}/g, '>')).join(', ') + ')';
}

const Keywords: Record<string, string> = { int: 'int32', long: 'int64', short: 'int16', bool: 'boolean', float: 'single', uint: 'uint32', ulong: 'uint64' };

/** A parameter list in a form two spellings of it share: int? and Nullable<Int32>, string and String. */
export function params(list: string): string {
  let text = list.trim().replace(/^\(+/, '').replace(/\)+$/, '').replace(Namespaces, '').replace(/\{/g, '<').replace(/\}/g, '>').replace(/ /g, '');
  text = text.replace(/Nullable<([^<>]+)>/g, '$1').replace(/\?/g, '');
  return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, m => (Object.hasOwn(Keywords, m.toLowerCase()) ? Keywords[m.toLowerCase()] : m.toLowerCase()));
}

/** The project part of an id of .NET code: dotnet:class:Web/Shop.Order -> Web. */
export function owner(id: string): string | null {
  if (!id.startsWith('dotnet:')) return null;
  const second = id.indexOf(':', 7);
  if (second < 0) return null;
  const rest = id.slice(second + 1);
  const cut = rest.indexOf('/');
  return cut > 0 ? rest.slice(0, cut) : null;
}
