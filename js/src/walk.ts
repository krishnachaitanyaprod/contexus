// One way of walking the facts, for every reply that follows code: what runs when a piece of code runs (down), and
// what reaches it (up). `slice`, `impact`, `context`, `brief`, `flow` and `callers` all take their steps from here, so
// a constructor, an override, a keyed service or a call that does not run is followed, or not, alike by all of them.
//
// Nothing here decides more than the facts say. A step the facts settle is given as it is. A step that rests on a rule
// of this file names the rule (ctor.*, dispatch.*, di.*). Where several pieces of code could run and the facts do not
// say which, each is given as `possible`: never one picked, never all given as if all ran.

export interface E { id: string; src: string; rel: string; dst: string; attrs: Record<string, unknown>; provenance: string; file: string | null; line: number | null }
export interface N { id: string; kind: string; name: string; file: string | null; line_start: number | null; attrs: Record<string, unknown> }
export interface Graph {
  from(id: string, rels: readonly string[]): E[];
  to(id: string, rels: readonly string[]): E[];
  node(id: string): N | null;
  /** Whether a thing is test code. A class of the tests is not taken for what the application runs. */
  inTests?(id: string): boolean;
}

/** Whether the code of a step runs: a member that only stands for the ones that override or implement it has none that does. */
export type Body = 'runs' | 'possible' | 'none';

/** What a step is taken with: what is known of the object, and the call that led here. */
export interface At {
  /** The class the object is, when the way here says so (created with new, chosen by a registration, typed by the caller). */
  self?: string;
  /** That class exactly, not a class derived from it. */
  exact?: boolean;
  /** The call this member was reached by. */
  call?: E;
  /** The code the call was made from. */
  from?: string | null;
  body?: Body;
  /** The type arguments known on the way here (T of PublishAsync<T>): a member of a generic interface runs in the class that implements it for them. */
  types?: string[];
}

export interface Way {
  /** The code reached. */
  node: string;
  /** The fact to cite. A step worked out here carries the id of the stored fact it rests on, and names its rule. */
  by: E;
  /** The line in the code walked from, when that is not `by.line` (a step that rests on a registration elsewhere). */
  line?: number | null;
  conditional: boolean;
  background: boolean;
  how?: string;
  /** One of several that could run here: which does is not known. */
  possible?: boolean;
  self?: string;
  exact?: boolean;
  call?: E;
  body: Body;
  types?: string[];
}

export interface Back {
  /** The code that reaches it. */
  node: string;
  by: E;
  conditional: boolean;
  background: boolean;
  possible?: boolean;
  /** Set on a member passed through on the way up (an interface's member, a base method): the member below it that was asked about. */
  for?: string;
  /** The member the call names, when that is not the one asked about: a class's own member, asked about the interface's. */
  through?: string;
}

const Calls = ['calls', 'references', 'renders', 'includes'] as const;
const Types = new Set(['class', 'record', 'struct']);
const Members = new Set(['method', 'property', 'constructor']);
/** What code does besides calling: a member with one of these, or a call, has code worth a step. */
const Does = ['calls', 'references', 'creates', 'renders', 'includes', 'writes_table', 'reads_table', 'calls_procedure', 'calls_http', 'calls_grpc', 'calls_wcf', 'publishes', 'enqueues',
  'reads_config', 'binds_config', 'sets', 'guards', 'refuses', 'validates', 'checks_model_state', 'throws', 'writes_cache', 'reads_cache', 'exits'] as const;

/** The id of a step worked out here: the stored fact it rests on, then what tells this step from others resting on the same fact. `evidence` reads the part before ~. */
const did = (rests: string, src: string, dst: string): string => { let h = 5381; for (const c of src + '\n' + dst) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return `${rests}~${h.toString(16)}`; };
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
/** The type arguments a fact names that are types, not a type parameter passed on (T, TResult). */
const concrete = (v: unknown): string[] => list(v).filter(t => !/^T([A-Z][A-Za-z0-9]*)?$/.test(t) && !t.startsWith('`'));
const last = (name: string) => name.replace(/\(.*$/s, '').split('.').slice(-2).join('.');

export class Walker {
  private readonly owners = new Map<string, string | null>();
  private readonly families = new Map<string, string[]>();
  private readonly coded = new Map<string, boolean>();
  constructor(private readonly g: Graph) {}

  // ---- what the facts say about a member

  /** The type a member is declared in. */
  typeOf(id: string): string | null {
    if (!this.owners.has(id)) this.owners.set(id, this.g.to(id, ['has_member'])[0]?.src ?? null);
    return this.owners.get(id)!;
  }

  private mods(id: string): string[] { return list(this.g.node(id)?.attrs.modifiers); }
  /** Declared with no body of its own: an abstract method, a member of an interface without a default. */
  abstract(id: string): boolean { return this.mods(id).includes('abstract'); }
  private static(id: string): boolean { return this.mods(id).includes('static') || /#cctor$|\.<static>$/.test(id) || this.g.node(id)?.attrs.static === true; }

  /** The base classes of a type, nearest first. */
  private bases(type: string): string[] {
    const out: string[] = [];
    for (let at: string | undefined = type; at !== undefined && out.length < 16;) {
      const up: string | undefined = this.g.from(at, ['inherits']).map(e => e.dst).find(b => !out.includes(b) && b !== type);
      if (up === undefined) break;
      out.push(up);
      at = up;
    }
    return out;
  }

  private derives(type: string, from: string): boolean { return this.bases(type).includes(from); }

  /** A member with every member that overrides or implements it, however far down. The tests' own classes only for a caller in the tests. */
  family(member: string, forTests = false): string[] {
    const key = member + (forTests ? '\u0001t' : '');
    let all = this.families.get(key);
    if (all) return all;
    all = [member];
    for (let i = 0; i < all.length && all.length < 200; i++)
      for (const e of this.g.to(all[i], ['overrides', 'implements'])) {
        if (all.includes(e.src) || !Members.has(this.g.node(e.src)?.kind ?? '')) continue;
        if (!forTests && this.g.inTests?.(e.src)) continue;
        all.push(e.src);
      }
    this.families.set(key, all);
    return all;
  }

  /** The members a member overrides or implements, however far up. */
  above(member: string): string[] {
    const all: string[] = [];
    for (const queue = [member]; queue.length > 0 && all.length < 32;)
      for (const e of this.g.from(queue.shift()!, ['overrides', 'implements'])) if (!all.includes(e.dst) && e.dst !== member && Members.has(this.g.node(e.dst)?.kind ?? '')) { all.push(e.dst); queue.push(e.dst); }
    return all;
  }

  /** The member of a family that an object of this class runs: the one its class declares, or the nearest one it inherits. */
  private pick(family: string[], type: string): string | null {
    for (const t of [type, ...this.bases(type)]) { const m = family.find(x => this.typeOf(x) === t); if (m) return m; }
    return null;
  }

  /** Whether a member, field or constructor has code the walk would show: a call of the repository's own code, or something it does. */
  hasCode(id: string): boolean {
    let v = this.coded.get(id);
    if (v === undefined) {
      v = this.g.from(id, Does).some(e => !(Calls as readonly string[]).includes(e.rel) && e.rel !== 'creates' || (this.g.node(e.dst)?.kind ?? 'external') !== 'external');
      this.coded.set(id, v);
    }
    return v;
  }

  /** The one class registered for a class or abstract class with the container, when exactly one is and no key is asked. */
  private registered(type: string): { impl: string; by: E } | null {
    const regs = this.g.to(type, ['registered_as']).filter(r => r.src !== type && r.attrs.key === undefined && Types.has(this.g.node(r.src)?.kind ?? '') && !this.g.inTests?.(r.src));
    const impls = [...new Set(regs.map(r => r.src))];
    return impls.length === 1 ? { impl: impls[0], by: regs[0] } : null;
  }

  private readonly inProjects = new Map<string, string[]>();
  /** The projects a piece of code is compiled into (none in a store that has no projects). */
  private projects(id: string): string[] {
    let v = this.inProjects.get(id);
    if (v) return v;
    let top = id;
    for (let i = 0; i < 8; i++) { const up = this.g.to(top, ['has_member'])[0]?.src; if (up === undefined) break; top = up; }
    v = this.g.to(top, ['declares']).map(e => e.src).filter(p => this.g.node(p)?.kind === 'project');
    this.inProjects.set(id, v);
    return v;
  }
  /** Whether two pieces of code are in one project, or in projects one solution holds: a repository with several applications keeps each one's calls with its own services. */
  private together(a: string, b: string): boolean {
    const pa = this.projects(a), pb = this.projects(b);
    if (pa.some(p => pb.includes(p))) return true;
    const mine = new Set(pa.flatMap(p => this.g.to(p, ['contains_project']).map(e => e.src)));
    return pb.some(p => this.g.to(p, ['contains_project']).some(e => mine.has(e.src)));
  }

  /** The members of a family a call can mean, by what the way here says beyond the object: the type arguments, the application the caller is in. */
  private narrowed(member: string, family: string[], at: At): string[] {
    let rest = family.filter(m => m !== member);
    const own = this.typeOf(member);
    if (at.types && at.types.length > 0 && own !== null && own.includes('`') && this.g.node(own)?.kind === 'interface') {
      const fit = rest.filter(m => { const t = this.typeOf(m); return t !== null && this.g.from(t, ['implements']).some(e => e.dst === own && list(e.attrs.type_arguments).some(x => at.types!.includes(x))); });
      if (fit.length > 0) rest = fit;
    }
    if (at.from && rest.length > 1) { const near = rest.filter(m => this.together(at.from!, m)); if (near.length > 0 && near.length < rest.length) rest = near; }
    return rest.length === family.length - 1 ? family : [member, ...rest];
  }

  // ---- which code runs for a call of a member

  /**
   * The members that can run when `member` is called by `call` from code that knows what `at` says of the object.
   * One without `possible`: the facts settle it. Several, each `possible`: they do not.
   */
  dispatch(member: string, at: At = {}): { node: string; by: E | null; possible?: boolean; self?: string; exact?: boolean }[] {
    const call = at.call, a = call?.attrs ?? {};
    const fromTests = !!at.from && !!this.g.inTests?.(at.from);
    const family = this.narrowed(member, this.family(member, fromTests), at);
    const own = this.typeOf(member);
    const self = a.self === true, base = a.base === true, receivers = list(a.receivers), other = a.other_receivers === true || (!self && !base && receivers.length === 0);
    // base.M(): that member, whatever the object is.
    if (base && !self && receivers.length === 0 && !other) return [{ node: member, by: null, self: at.self, exact: at.exact }];
    if (family.length === 1) return this.abstract(member) ? [] : [{ node: member, by: null, self: self ? at.self : undefined, exact: self ? at.exact : undefined }];
    const name = this.g.node(member)?.name ?? member;
    const derived = (to: string, rule: string, via: string, possible: boolean): E => {
      const t = this.g.node(to);
      const rests = this.g.from(to, ['overrides', 'implements'])[0];
      return { id: did(rests?.id ?? '', member, to), src: member, rel: 'resolves_to', dst: to, provenance: 'inferred', file: t?.file ?? null, line: t?.line_start ?? null, attrs: { rule, via, ...(possible ? { possible: true } : {}) } };
    };

    // The classes the object can be, as far as the way here says.
    const known: { type: string; exact: boolean; why: string }[] = [];
    if (self || base) {
      if (at.self) known.push({ type: at.self, exact: at.exact === true, why: at.exact ? 'the object is one' : 'the way here types the object so' });
      else if (at.from && this.typeOf(at.from)) known.push({ type: this.typeOf(at.from)!, exact: false, why: 'the calling method is in it' });
    }
    for (const r of receivers) { const reg = this.registered(r); known.push(reg ? { type: reg.impl, exact: true, why: `registered for ${last(this.g.node(r)?.name ?? r)} at ${reg.by.file}:${reg.by.line}` } : { type: r, exact: false, why: 'the code types the object so' }); }
    const face = own !== null && this.g.node(own)?.kind === 'interface';
    // Only a class says which member runs: an interface the object is typed as says nothing more than the call does.
    for (let i = known.length - 1; i >= 0; i--) if (!Types.has(this.g.node(known[i].type)?.kind ?? '')) known.splice(i, 1);

    // A member of an interface called on an object the code only knows by the interface: the container's choice.
    if (face && known.every(k => this.pick(family, k.type) === null)) {
      const stored = this.g.from(member, ['resolves_to']).filter(r => (fromTests || !this.g.inTests?.(r.dst)) && family.includes(r.dst));
      if (stored.length > 0) {
        const keys = list(a.service_keys);
        let chosen = stored, open = false;
        if (keys.length > 0) {
          const keyed = stored.filter(r => typeof r.attrs.key === 'string' && keys.includes(r.attrs.key));
          if (keyed.length > 0) chosen = a.unkeyed_too === true ? [...keyed, ...stored.filter(r => r.attrs.key === undefined)] : keyed;
          else open = true;
        } else {
          const plain = stored.filter(r => r.attrs.key === undefined);
          if (plain.length > 0) chosen = plain; else open = true;
        }
        // Called from a class that is itself the one registered for the interface: a decorator calls what it wraps, and which class that is the facts do not say.
        if (at.from && chosen.some(r => r.dst === at.from || this.typeOf(r.dst) === this.typeOf(at.from!))) {
          const others = family.filter(m => m !== member && !this.abstract(m) && this.typeOf(m) !== this.typeOf(at.from!));
          return others.map(m => ({ node: m, by: derived(m, 'di.wrapped-service', `called from ${last(this.g.node(at.from!)?.name ?? '')}, itself the class registered for the interface: it calls a service it wraps, and which class that is was not read`, true), possible: true, self: this.typeOf(m) ?? undefined, exact: true }));
        }
        const sure = chosen.filter(r => r.attrs.possible !== true);
        return chosen.map(r => {
          const possible = open || r.attrs.possible === true || sure.length > 1;
          const by: E = possible && r.attrs.possible !== true
            ? { ...r, attrs: { ...r.attrs, possible: true, via: `${String(r.attrs.via ?? '')}${open ? `; ${keys.length > 0 ? `no registration with the key ${keys.join(', ')} was read` : 'it is registered with a key, and this call gives none the reader saw'}` : `; one of ${sure.length} registered for it: which one this call gets is not known`}` } } : r;
          return { node: r.dst, by, possible: possible || undefined, self: this.typeOf(r.dst) ?? undefined, exact: true };
        });
      }
      // No registration was read, and more than one class implements it.
      const impls = family.filter(m => m !== member && !this.abstract(m));
      const out: { node: string; by: E | null; possible?: boolean; self?: string; exact?: boolean }[] = impls.map(m => ({ node: m, by: derived(m, 'dispatch.implementation', `it implements ${last(name)}; no registration was read, and ${impls.length === 1 ? 'no other class implements it' : `${impls.length} classes implement it: which one runs is not known`}`, impls.length > 1), possible: impls.length > 1 || undefined, self: this.typeOf(m) ?? undefined }));
      // A default method of the interface is what runs where a class does not write its own.
      if (!this.abstract(member)) out.unshift({ node: member, by: null, possible: impls.length > 0 || undefined });
      return out;
    }

    // A virtual or abstract member of a class, or an interface member on an object whose class is known.
    if (other && own !== null && !face) { const reg = this.registered(own); known.push(reg ? { type: reg.impl, exact: true, why: `registered for ${last(this.g.node(own)?.name ?? own)} at ${reg.by.file}:${reg.by.line}` } : { type: own, exact: false, why: 'declared there' }); }
    if (known.length === 0 && own !== null) known.push({ type: own, exact: false, why: 'declared there' });
    const found = new Map<string, { exact: boolean; type: string; why: string }>();
    for (const k of known) {
      const run = this.pick(family, k.type);
      const group = [...(run !== null ? [run] : []), ...(k.exact ? [] : family.filter(m => { const t = this.typeOf(m); return t !== null && this.derives(t, k.type); }))].filter(m => !this.abstract(m));
      for (const m of group) if (!found.has(m)) found.set(m, { exact: k.exact && group.length === 1, type: k.type, why: k.why });
    }
    const several = found.size > 1;
    return [...found].map(([m, k]) => {
      const type = this.g.node(k.type)?.name ?? k.type;
      const by = m === member ? null : several
        ? derived(m, 'dispatch.override', `it overrides ${last(name)}; the object is a ${last(type)} or a class derived from it (${k.why}), and which is not known here`, true)
        : derived(m, 'dispatch.receiver-type', `the object is a ${last(type)} (${k.why}), which ${this.typeOf(m) === k.type ? 'has its own' : 'inherits this'} ${last(name).split('.').pop()}`, false);
      return { node: m, by, possible: several || undefined, self: k.exact ? k.type : this.typeOf(m) ?? undefined, exact: k.exact || undefined };
    });
  }

  /** Whether the body of a member runs when it is reached this way. */
  private bodyOf(member: string, at: At): Body {
    const c = this.dispatch(member, at).find(x => x.node === member);
    return !c ? 'none' : c.possible ? 'possible' : 'runs';
  }

  // ---- creating an object

  private members(type: string, kinds: string[]): string[] {
    return this.g.from(type, ['has_member']).map(e => e.dst).filter(id => kinds.includes(this.g.node(id)?.kind ?? ''));
  }
  /** The constructors of a type that an object is made with (not the one that runs once for the type). */
  constructors(type: string): string[] { return this.members(type, ['constructor']).filter(c => !this.static(c)); }
  /** Fields and properties whose initialiser has code, and the code that runs once for the type. */
  private initialisers(type: string, once: boolean): E[] {
    return this.g.from(type, ['has_member']).filter(e => {
      const k = this.g.node(e.dst)?.kind ?? '';
      // A field, or in JavaScript a property the reader marked as having an initialiser (not an accessor: that runs when it is used).
      return (k === 'field' || (k === 'property' && this.g.node(e.dst)?.attrs.initialiser === true) || (k === 'constructor' && once) || k === 'static_block') && this.static(e.dst) === once && this.hasCode(e.dst);
    });
  }
  /** Whether making an object of the type runs code the walk would show. */
  private builds(type: string, depth = 0): boolean {
    if (depth > 8) return false;
    return this.constructors(type).some(c => this.hasCode(c)) || this.initialisers(type, false).length > 0 || this.initialisers(type, true).length > 0
      || this.bases(type).slice(0, 1).some(b => this.builds(b, depth + 1));
  }

  /** What runs when an object of the type is made by `by`: the constructor named, or its constructors. */
  private made(by: E, type: string, named: string[], extra: Partial<Way>): Way[] {
    const all = this.constructors(type);
    const ctors = named.filter(c => all.includes(c));
    const run = ctors.length > 0 ? ctors : all;
    const common = { conditional: by.attrs.cond === true, background: by.attrs.background !== undefined, how: typeof by.attrs.background === 'string' ? by.attrs.background : undefined, self: type, exact: true, ...extra };
    if (run.length > 0) return run.map(c => ({ node: c, by, body: 'runs' as Body, ...common, possible: extra.possible || (ctors.length === 0 && run.length > 1) || undefined }));
    // No constructor is written: its initialisers and its base class's constructor still run.
    return this.before(type, type, by, common);
  }

  /** What runs before the body of a constructor that names no other constructor: the initialisers of its class, the code that runs once for the type, the base class's constructor. */
  private before(type: string, from: string, cite: E | null, common: Partial<Way>): Way[] {
    const out: Way[] = [];
    const step = (m: E, rule: string, via: string, more: Partial<Way> = {}): Way => ({
      node: m.dst, by: cite ?? { id: did(m.id, from, m.dst), src: from, rel: 'calls', dst: m.dst, provenance: 'inferred', file: m.file, line: m.line, attrs: { rule, via } },
      conditional: false, background: false, body: 'runs', ...common, ...more });
    for (const m of this.initialisers(type, false)) out.push(step(m, 'ctor.field-initialiser', 'its initialiser runs when an object is made, before the constructor\'s own code'));
    for (const m of this.initialisers(type, true)) out.push(step(m, 'ctor.static', 'runs once, when the type is first used: not with every object', { conditional: true, self: undefined, exact: undefined }));
    const base = this.bases(type)[0];
    if (base !== undefined && this.g.node(base) && this.g.node(base)!.kind !== 'external') {
      const ctors = this.constructors(base);
      const plain = ctors.filter(c => list(this.g.node(c)?.attrs.parameters).length === 0);
      const inherits = this.g.from(type, ['inherits']).find(e => e.dst === base)!;
      const run = plain.length > 0 ? plain : ctors.length === 1 ? ctors : [];
      for (const c of run) out.push({ node: c, by: { id: did(inherits.id, from, c), src: from, rel: 'calls', dst: c, provenance: 'inferred', file: inherits.file, line: inherits.line, attrs: { rule: 'ctor.implicit-base', via: 'the base class\'s constructor runs first; no call of it is written' } },
        conditional: false, background: false, body: 'runs', ...common });
      if (ctors.length === 0) out.push(...this.before(base, from, null, common));
    }
    return out;
  }

  // ---- down

  /** The code that runs from one piece of code, one step on; and the calls there that the reader's analysis says do not run. */
  down(id: string, at: At = {}): { ways: Way[]; notRun: E[] } {
    const ways: Way[] = [], notRun: E[] = [];
    const n = this.g.node(id);
    if (!n) return { ways, notRun };
    const type = this.typeOf(id);
    if (at.body !== 'none') {
      for (const e of this.g.from(id, [...Calls, 'creates', 'uses'])) {
        const t = this.g.node(e.dst);
        if (!t || t.kind === 'external') continue;
        // Reading or writing a property runs its accessor, when that has code of its own.
        if (e.rel === 'uses' && (t.kind !== 'property' || !this.hasCode(e.dst))) continue;
        // By the reader's analysis this does not run: kept and shown as that, never followed.
        if (typeof e.attrs.unreachable === 'string') { notRun.push(e); continue; }
        const queued = typeof e.attrs.queued === 'string' ? `queued ${e.attrs.queued}` : undefined;
        const common = { conditional: e.attrs.cond === true, background: e.attrs.background !== undefined || queued !== undefined, how: queued ?? (typeof e.attrs.background === 'string' ? e.attrs.background : undefined) };
        if (e.rel === 'creates' && Types.has(t.kind)) {
          const made = this.builds(e.dst) ? this.made(e, e.dst, list(e.attrs.constructors), {}) : [];
          ways.push(...(made.length > 0 ? made : [{ node: e.dst, by: e, body: 'runs' as Body, ...common }]));
          continue;
        }
        if (!Members.has(t.kind)) { ways.push({ node: e.dst, by: e, body: 'runs', ...common }); continue; }
        const same = e.attrs.self === true || e.attrs.base === true;
        const receivers = list(e.attrs.receivers);
        let self: string | undefined, exact: boolean | undefined;
        if (same && e.attrs.other_receivers !== true) { self = at.self; exact = at.exact; }
        else if (receivers.length === 1 && e.attrs.other_receivers !== true) { const reg = this.registered(receivers[0]); self = reg?.impl ?? receivers[0]; exact = reg !== null; }
        // An object the code types as the class that declares the member, where the container has one class registered for that class.
        else if (!same && receivers.length === 0) { const own = this.typeOf(e.dst); const reg = own !== null && Types.has(this.g.node(own)?.kind ?? '') ? this.registered(own) : null; if (reg) { self = reg.impl; exact = true; } }
        const typed = concrete(e.attrs.type_arguments);
        const types = typed.length > 0 ? typed : at.types;
        const next: At = { self: at.self, exact: at.exact, call: e, from: id, types };
        ways.push({ node: e.dst, by: e, ...common, self, exact, call: e, types, body: t.kind === 'constructor' ? 'runs' : this.bodyOf(e.dst, next) });
        // An object the container hands over was built by it: its constructor ran for this use, when it has code.
        if (!same && t.kind !== 'constructor' && !this.static(e.dst)) ways.push(...this.built(e, this.typeOf(e.dst), id, type));
      }
      if (n.kind === 'constructor' && type !== null && !this.static(id)) {
        // A constructor that hands on to another of its class (`: this(...)`) leaves the initialisers and the base to that one.
        const chained = this.g.from(id, ['calls']).some(e => this.g.node(e.dst)?.kind === 'constructor');
        const own = this.g.from(id, ['calls']).some(e => this.g.node(e.dst)?.kind === 'constructor' && this.typeOf(e.dst) === type);
        if (!own) ways.push(...this.before(type, id, null, { self: at.self ?? type, exact: at.exact }).filter(w => !chained || this.g.node(w.node)?.kind !== 'constructor'));
      }
    }
    // The members that run for this one: the class the container chose, the override of the object's class.
    if (Members.has(n.kind) && n.kind !== 'constructor' && (this.family(id, !!at.from && !!this.g.inTests?.(at.from)).length > 1 || this.abstract(id))) {
      // Asked about by itself (no call led here), a member with code of its own stands for itself alone.
      if (at.call || this.abstract(id))
        for (const c of this.dispatch(id, at)) {
          if (c.node === id || c.by === null) continue;
          ways.push({ node: c.node, by: c.by, conditional: false, background: false, possible: c.possible, self: c.self, exact: c.exact, types: at.types, body: 'runs', line: at.call?.line ?? null });
          if (c.by.attrs.rule === 'di.registration' || c.by.attrs.rule === 'di.only-implementation') ways.push(...this.built(at.call ?? c.by, this.typeOf(c.node), at.from ?? id, at.from ? this.typeOf(at.from) : null, c.possible));
        }
    }
    return { ways, notRun };
  }

  /** The constructor the container ran to hand over an object of this class, said with the registration it rests on. */
  private built(call: E, cls: string | null, from: string, fromType: string | null, possible?: boolean): Way[] {
    if (cls === null || cls === fromType || !Types.has(this.g.node(cls)?.kind ?? '')) return [];
    const reg = this.g.from(cls, ['registered_as'])[0];
    if (!reg || !this.builds(cls)) return [];
    const life = typeof reg.attrs.lifetime === 'string' ? reg.attrs.lifetime : '';
    const by: E = { id: did(reg.id, from, cls), src: from, rel: 'creates', dst: cls, provenance: 'inferred', file: reg.file, line: reg.line,
      attrs: { rule: 'di.constructs', via: `the container makes the ${last(this.g.node(cls)?.name ?? cls)} this code is given${life ? ` (${life}${life === 'singleton' ? ': once, not with every use' : ''})` : ''}; registered at ${reg.file}:${reg.line}` } };
    return this.made(by, cls, [], { line: call.line, conditional: life === 'singleton', possible: possible || undefined });
  }

  // ---- up

  /** The code that reaches one piece of code, one step back; and the calls of it that the reader's analysis says do not run. */
  up(id: string, at: { for?: string } = {}): { ways: Back[]; notRun: E[] } {
    const ways: Back[] = [], notRun: E[] = [];
    const n = this.g.node(id);
    if (!n) return { ways, notRun };
    const asked = at.for ?? id;
    const member = Members.has(n.kind) && n.kind !== 'constructor';
    const hasFamily = member && (this.family(id, true).length > 1 || this.abstract(id));
    for (const e of this.g.to(id, n.kind === 'property' ? [...Calls, 'uses'] : Calls)) {
      if (e.src === id) continue;
      if (typeof e.attrs.unreachable === 'string') { notRun.push(e); continue; }
      let possible: boolean | undefined;
      if (hasFamily) {
        // A call of a member that others override or implement reaches this one only where the object can be of its class.
        const c = this.dispatch(id, { call: e, from: e.src, types: concrete(e.attrs.type_arguments) }).find(x => x.node === asked);
        // A member with no code of its own is called wherever it is named: the call is written against it.
        if (!c && !(asked === id && this.abstract(id))) continue;
        possible = c?.possible;
      } else if (at.for !== undefined) continue;
      ways.push({ node: e.src, by: e, conditional: e.attrs.cond === true, background: e.attrs.background !== undefined, possible });
    }
    if (member && at.for === undefined) {
      // Called through the interface member or base method it stands behind: that member is passed through, for this one.
      const stored = this.g.to(id, ['resolves_to']);
      for (const a of this.above(id)) {
        const by = stored.find(r => r.src === a) ?? this.g.from(id, ['overrides', 'implements']).find(x => x.dst === a) ?? this.g.from(id, ['overrides', 'implements'])[0];
        if (by) ways.push({ node: a, by, conditional: false, background: false, for: id, possible: by.attrs.possible === true || undefined });
      }
    }
    // Asked about a member with no code of its own: code that holds the class and calls its member directly counts too.
    if (member && at.for === undefined && this.abstract(id))
      for (const m of this.family(id, true).slice(1)) for (const e of this.g.to(m, Calls)) {
        if (e.src === id || e.src === m) continue;
        if (typeof e.attrs.unreachable === 'string') { notRun.push(e); continue; }
        ways.push({ node: e.src, by: e, conditional: e.attrs.cond === true, background: e.attrs.background !== undefined, through: m });
      }
    const type = this.typeOf(id);
    if (type !== null && (n.kind === 'constructor' || n.kind === 'field' || n.kind === 'static_block' || (n.kind === 'property' && n.attrs.initialiser === true)) && at.for === undefined) {
      if (n.kind === 'constructor' && !this.static(id)) {
        const only = this.constructors(type).length === 1;
        for (const e of this.g.to(type, ['creates'])) {
          if (typeof e.attrs.unreachable === 'string') { notRun.push(e); continue; }
          const named = list(e.attrs.constructors);
          if (named.length > 0 ? !named.includes(id) : false) continue;
          ways.push({ node: e.src, by: e, conditional: e.attrs.cond === true, background: e.attrs.background !== undefined, possible: named.length === 0 && !only || undefined });
        }
        // A class derived from this one whose constructor names no other: this one runs first.
        if (list(n.attrs.parameters).length === 0 || only)
          for (const d of this.g.to(type, ['inherits'])) {
            if (!Types.has(this.g.node(d.src)?.kind ?? '')) continue;
            const ctors = this.constructors(d.src);
            for (const c of ctors) if (!this.g.from(c, ['calls']).some(x => this.g.node(x.dst)?.kind === 'constructor'))
              ways.push({ node: c, by: { id: did(d.id, c, id), src: c, rel: 'calls', dst: id, provenance: 'inferred', file: d.file, line: d.line, attrs: { rule: 'ctor.implicit-base', via: 'the base class\'s constructor runs first; no call of it is written' } }, conditional: false, background: false });
            if (ctors.length === 0) for (const e of this.g.to(d.src, ['creates'])) if (typeof e.attrs.unreachable !== 'string') ways.push({ node: e.src, by: e, conditional: e.attrs.cond === true, background: false });
          }
        // The container makes it for the code that is given one: who calls its members reaches its constructor, by the registration.
        const reg = this.g.from(type, ['registered_as'])[0];
        if (reg) {
          const users = new Map<string, E>();
          for (const m of this.members(type, ['method', 'property'])) {
            for (const e of this.g.to(m, Calls)) if (this.typeOf(e.src) !== type && typeof e.attrs.unreachable !== 'string' && !users.has(e.src)) users.set(e.src, e);
            for (const a of this.above(m)) for (const e of this.g.to(a, Calls)) if (this.typeOf(e.src) !== type && typeof e.attrs.unreachable !== 'string' && !users.has(e.src) && this.dispatch(a, { call: e, from: e.src }).some(c => c.node === m)) users.set(e.src, e);
          }
          const life = typeof reg.attrs.lifetime === 'string' ? reg.attrs.lifetime : '';
          for (const [src, e] of [...users].slice(0, 200))
            ways.push({ node: src, by: { id: did(reg.id, src, type), src, rel: 'creates', dst: type, provenance: 'inferred', file: e.file, line: e.line, attrs: { rule: 'di.constructs', via: `the container makes the ${last(this.g.node(type)?.name ?? type)} this code is given${life ? ` (${life})` : ''}; registered at ${reg.file}:${reg.line}` } }, conditional: life === 'singleton', background: false });
        }
      } else {
        // An initialiser, or the code that runs once for the type: reached by whatever makes an object of the class.
        const ctors = this.static(id) ? [] : this.constructors(type);
        const member = this.g.to(id, ['has_member'])[0];
        const cite = (src: string, rule: string, via: string): E => ({ id: did(member?.id ?? '', src, id), src, rel: 'calls', dst: id, provenance: 'inferred', file: n.file, line: n.line_start, attrs: { rule, via } });
        if (this.static(id)) for (const c of this.constructors(type)) ways.push({ node: c, by: cite(c, 'ctor.static', 'runs once, when the type is first used: not with every object'), conditional: true, background: false });
        for (const c of ctors) if (!this.g.from(c, ['calls']).some(x => this.g.node(x.dst)?.kind === 'constructor' && this.typeOf(x.dst) === type))
          ways.push({ node: c, by: cite(c, 'ctor.field-initialiser', 'its initialiser runs when an object is made, before the constructor\'s own code'), conditional: false, background: false });
        if (this.constructors(type).length === 0) for (const e of this.g.to(type, ['creates'])) if (typeof e.attrs.unreachable !== 'string') ways.push({ node: e.src, by: e, conditional: e.attrs.cond === true, background: false });
      }
    }
    return { ways, notRun };
  }
}
