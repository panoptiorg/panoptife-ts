// Writes a small project into a temporary folder, runs `facts` on it, and
// answers questions about the result.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeProject } from '../../src/facts/command.js';
import type { CheckObj, ContentObj, EndpointObj, FlowFunctionObj, FlowPackageObj, MessagePartObj, SiteObj } from '../../src/flowir/package.js';
import { Dispatch, loadFlowIrCodec, NodeKind, Op, Outcome, TypeClass } from '../../src/flowir/pb.js';
import type { Rows } from '../../src/facts/rows.js';

// a mistake in the program must fail the test, not leave out a function
process.env.PC_FACTS_STOP = '1';

/** A source and an end that each project can import: `import { remote, log } from './api'`. */
export const API = `export function remote(): string { return ''; }
export function log(...all: unknown[]): void {}
`;

export interface Options {
  rows?: Partial<Record<keyof Rows, unknown>>;
  leaveOut?: RegExp;
}

export function facts(files: Record<string, string>, options: Options = {}): Facts {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'facts-'));
  try {
    const folder = path.join(top, 'project');
    write(folder, files);
    const rows = path.join(top, 'rows.json');
    fs.writeFileSync(rows, JSON.stringify(options.rows ?? {}));
    return read(folder, path.join(top, 'facts'), rows, options.leaveOut);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
}

export function write(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries({ 'package.json': '{"name": "shop"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
}

/** The facts of a folder that is there. */
export function read(folder: string, out: string, rows?: string, leaveOut?: RegExp): Facts {
  const said: string[] = [];
  writeProject({ folder, out, rows, leaveOut, version: 'test', say: (line) => said.push(line) });
  const codec = loadFlowIrCodec();
  const packages = fs.readdirSync(out).sort().map((f) => codec.decodePackage(fs.readFileSync(path.join(out, f))) as FlowPackageObj);
  return new Facts(packages, said);
}

export class Facts {
  readonly functions: Fn[];
  private readonly byIid: Map<string, Fn>;
  private flows?: Flows;

  constructor(
    packages: readonly FlowPackageObj[],
    /** what the command says to the user */
    readonly said: readonly string[],
  ) {
    this.functions = packages.flatMap((p) => p.functions.map((f) => new Fn(p, f)));
    this.byIid = new Map(this.functions.map((f) => [f.iid, f]));
  }

  /** The names of all functions: `src/a.ts:save`. */
  get names(): string[] {
    return this.functions.map((f) => f.name);
  }

  /** The one function with this name: `save`, `a.ts:save`, `src/a.ts:save`. */
  fn(name: string): Fn {
    const all = this.functions.filter((f) => f.name === name || f.name.endsWith(`/${name}`) || f.name.endsWith(`:${name}`));
    if (all.length !== 1) throw new Error(`${all.length} functions ${name} in ${this.names.join(', ')}`);
    return all[0]!;
  }

  /** `src/a.ts:save http:POST /orders`, for each entry. */
  get entries(): string[] {
    return this.functions.flatMap((f) => f.entries.map((e) => `${f.name} ${e.contract || e.kind}`)).sort();
  }

  /** The lines of the calls of `log` that a value of `remote()` can reach: over
   *  calls, objects and variables. It does not look at the names of the parts,
   *  so it only tells that the code is joined. */
  reached(from = 'remote', to = 'log'): string[] {
    this.flows ??= new Flows(this.functions, this.byIid);
    return this.flows.ends(from, to);
  }
}

export interface Call {
  /** the name for the rules */
  readonly name: string;
  readonly line: number;
  /** the object of the method; it is also the first argument */
  readonly receiver?: number;
  /** the values, with the object of a method first */
  readonly args: readonly number[];
  readonly result?: number;
  readonly thrown?: number;
  readonly targets: readonly string[];
  /** one more name for the rules */
  readonly like: string;
  readonly contract: string;
  readonly host: string;
  /** the parts of the request: `1.name in body.name` */
  readonly request: readonly string[];
  readonly response: readonly string[];
  readonly site: SiteObj;
}

export interface Step {
  readonly op: 'copy' | 'read' | 'write' | 'make';
  readonly from: number;
  readonly to: number;
  /** `name`, `["key"]`, `[]` for each element, `{key}`, `*` for a variable, `?` */
  readonly part: string;
  /** the types that declare the field */
  readonly owners: readonly string[];
  /** the constant text before this part of a joined text */
  readonly before?: string;
  readonly without?: string;
}

const OPS = { [Op.COPY]: 'copy', [Op.LOAD]: 'read', [Op.STORE]: 'write', [Op.DERIVE]: 'make' } as const;

export class Fn {
  readonly iid: string;
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly calls: Call[];
  readonly steps: Step[];

  constructor(
    private readonly p: FlowPackageObj,
    readonly f: FlowFunctionObj,
  ) {
    this.iid = f.iid;
    this.name = p.strings[f.symbol ?? 0]!;
    this.file = p.strings[f.file ?? 0]!;
    this.line = f.line ?? 0;
    this.calls = (f.sites ?? []).map((s) => this.callOf(s));
    this.steps = (f.steps ?? []).map((s) => ({
      op: OPS[(s.op ?? 0) as keyof typeof OPS],
      from: s.from ?? 0,
      to: s.to ?? 0,
      part: this.part(s.content),
      owners: (s.declTypes ?? []).map((t) => p.types[t]!),
      before: s.part ? p.consts[s.prefix ?? 0] : undefined,
      without: s.clear && this.part(s.clear),
    }));
  }

  // ---- calls ----

  /** The names of the functions that it calls, in the order of the code. */
  get callees(): string[] {
    return this.calls.map((c) => c.name);
  }

  /** The first call of the function with this name. */
  call(name: string): Call {
    const found = this.calls.find((c) => c.name === name);
    if (!found) throw new Error(`no call of ${name} in ${this.name}: ${this.callees.join(', ')}`);
    return found;
  }

  private callOf(s: SiteObj): Call {
    const text = (i = 0): string => this.p.strings[i]!;
    const results = s.results ?? [];
    const byIndex = (index: number): number | undefined => results.find((r) => (this.f.nodes[r]!.index ?? 0) === index);
    return {
      name: text(s.callee),
      line: s.line ?? 0,
      receiver: s.hasReceiver ? s.args![0] : undefined,
      args: s.args ?? [],
      result: byIndex(0),
      thrown: byIndex(1),
      targets: (s.targets ?? []).map((t) => text(this.p.callees[t]!.symbol)),
      like: text(s.like),
      contract: text(s.rpc),
      host: text(s.host),
      request: (s.request ?? []).map((m) => this.message(m)).sort(),
      response: (s.response ?? []).map((m) => this.message(m)).sort(),
      site: s,
    };
  }

  /** `1.name in body.name`, `0 in args.input of graphql:Mutation.save` */
  private message(m: MessagePartObj): string {
    const at = [m.result ? 'result' : (m.param ?? 0), ...(m.path ?? []).map((c) => this.part(c))].join('.');
    const where = m.place ? `${at} in ${[m.place, ...(m.names ?? [])].map((i) => this.p.strings[i]).join('.')}` : at;
    const contract = m.contract ? ` of ${this.p.strings[m.contract]}` : '';
    return `${where}${contract}`;
  }

  targetIid(target: number): string {
    return this.p.callees[target]!.iid ?? '';
  }

  // ---- values ----

  /** Parameter number `index`; captured variables come after the parameters. */
  param(index: number): number {
    return this.node(NodeKind.PARAM, index);
  }

  get self(): number {
    return this.node(NodeKind.RECEIVER, 0);
  }

  get result(): number {
    return this.node(NodeKind.RETURN, 0);
  }

  /** What goes out with an exception. */
  get error(): number | undefined {
    const at = this.f.nodes.findIndex((n) => n.kind === NodeKind.RETURN && n.index === 1);
    return at < 0 ? undefined : at;
  }

  private node(kind: number, index: number): number {
    const at = this.f.nodes.findIndex((n) => (n.kind ?? 0) === kind && (n.index ?? 0) === index);
    if (at < 0) throw new Error(`${this.name} has no value ${kind}[${index}]`);
    return at;
  }

  isConst(node: number): boolean {
    return this.f.nodes[node]!.kind === NodeKind.CONST;
  }

  typeOf(node: number): string {
    return this.p.types[this.f.nodes[node]!.type ?? 0]!;
  }

  /** It can hold parts: no text, number or yes/no value. */
  isObject(node: number): boolean {
    const cls = this.f.nodes[node]!.typeClass ?? 0;
    return cls !== TypeClass.STRING && cls !== TypeClass.NUMBER && cls !== TypeClass.BOOL;
  }

  /** The text of a constant. */
  constant(node: number): string | undefined {
    const n = this.f.nodes[node]!;
    return n.kind === NodeKind.CONST ? this.p.consts[n.constText ?? 0] : undefined;
  }

  /** The names of the variables of modules that it reads or writes. */
  get globals(): string[] {
    return this.f.nodes.filter((n) => n.kind === NodeKind.GLOBAL).map((n) => n.symbol!);
  }

  // ---- steps ----

  /** Do the steps of this function lead from one value to the other? `parts` are
   *  the parts on a way that is allowed; without them each way counts. */
  leads(from: number, to: number, parts?: readonly string[]): boolean {
    const seen = new Set([from]);
    for (const at of seen) for (const s of this.steps) if (s.from === at && (!parts || s.part === '' || parts.includes(s.part))) seen.add(s.to);
    return seen.has(to);
  }

  /** The parts that it reads, or writes, with an order as in the code. */
  parts(op: 'read' | 'write'): string[] {
    return this.steps.filter((s) => s.op === op).map((s) => s.part);
  }

  private part(c: ContentObj | undefined): string {
    if (!c) return '';
    if (c.field !== undefined) return this.p.fields[c.field]!.name;
    if (c.mapValueAt !== undefined) return `[${JSON.stringify(this.p.consts[c.mapValueAt])}]`;
    if (c.capture !== undefined) return `capture ${c.capture}`;
    return c.mapValue ? '[]' : c.mapKey ? '{key}' : c.deref ? '*' : '?';
  }

  // ---- entries and checks ----

  get entries(): Array<{ kind: string; contract: string; params: number[]; request: string[]; answer?: string }> {
    return (this.f.endpoints ?? []).map((e: EndpointObj) => ({
      kind: this.p.strings[e.kind ?? 0]!,
      contract: this.p.strings[e.contract ?? 0]!,
      params: e.params ?? [],
      request: (e.requests ?? []).map((m) => this.message(m)).sort(),
      answer: e.answer && this.message(e.answer),
    }));
  }

  /** What is true at a call because of the branches before it: `isId is true`,
   *  `value 0 is a constant`. A branch counts when each way to the call goes through it. */
  checksAt(call: Call): string[] {
    const blocks = this.f.blocks ?? [];
    let sites = 0;
    const at = blocks.findIndex((b) => (sites += b.sites ?? 0) > this.calls.indexOf(call));
    const out: string[] = [];
    blocks.forEach((b, from) => {
      for (const c of b.checks ?? []) {
        const seen = new Set([0]);
        for (const x of seen) (blocks[x]!.succs ?? []).forEach((to, way) => x === from && way === (c.way ?? 0) ? undefined : seen.add(to));
        if (!seen.has(at)) out.push(this.check(c));
      }
    });
    return out;
  }

  /** How the function can end: `true when isId is true`. */
  get endings(): string[] {
    return (this.f.blocks ?? []).flatMap((b) => (b.endings ?? []).map((e) => [OUTCOMES[e.outcome], ...(e.onlyWhen ?? []).map((c) => `when ${this.check(c)}`)].join(' ')));
  }

  private check(c: CheckObj): string {
    if (c.joined) return `value ${c.value ?? 0} is ${OUTCOMES[c.outcome!]}`;
    return c.outcome ? `${this.calls[c.site ?? 0]!.name} is ${OUTCOMES[c.outcome]}` : `value ${c.value ?? 0} is a constant`;
  }
}

const OUTCOMES: Record<number, string> = { [Outcome.TRUE]: 'true', [Outcome.FALSE]: 'false', [Outcome.NIL]: 'empty', [Outcome.NOT_NIL]: 'not empty' };

/** Which values and functions can come to which place, in the whole project. */
class Flows {
  private readonly next = new Map<string, Set<string>>();
  private readonly holds = new Map<string, Set<string>>();
  private readonly work: Array<[at: string, what: string]> = [];
  private readonly called = new Map<string, Array<(fn: string) => void>>();

  constructor(
    private readonly functions: readonly Fn[],
    private readonly byIid: ReadonlyMap<string, Fn>,
  ) {
    for (const fn of functions) this.add(fn);
    for (let x = this.work.pop(); x; x = this.work.pop()) {
      const [at, what] = x;
      for (const to of this.next.get(at) ?? []) this.put(to, what);
      if (byIid.has(what)) for (const call of this.called.get(at) ?? []) call(what);
    }
  }

  ends(from: string, to: string): string[] {
    const out = new Set<string>();
    for (const fn of this.functions) {
      for (const c of fn.calls) {
        if (c.name.split(/[.:]/).pop() !== to) continue;
        if (c.args.some((a) => [...(this.holds.get(this.at(fn, a)) ?? [])].some((w) => w === `call ${from}`))) out.add(`${fn.file.split('/').pop()}:${c.line}`);
      }
    }
    return [...out].sort();
  }

  /** A variable of a module is one place for all functions. */
  private at(fn: Fn, node: number): string {
    const n = fn.f.nodes[node]!;
    return n.kind === NodeKind.GLOBAL ? n.symbol! : `${fn.iid} ${node}`;
  }

  private put(at: string, what: string): void {
    let all = this.holds.get(at);
    if (!all) this.holds.set(at, (all = new Set()));
    if (all.has(what)) return;
    all.add(what);
    this.work.push([at, what]);
  }

  private link(from: string, to: string): void {
    let all = this.next.get(from);
    if (!all) this.next.set(from, (all = new Set()));
    if (all.has(to)) return;
    all.add(to);
    for (const what of this.holds.get(from) ?? []) this.put(to, what);
  }

  private add(fn: Fn): void {
    fn.f.nodes.forEach((n, i) => {
      if (n.func) this.put(this.at(fn, i), n.func);
    });
    for (const s of fn.steps) {
      this.link(this.at(fn, s.from), this.at(fn, s.to));
      // who holds the object sees what the code puts into it later
      if ((s.op === 'read' || s.op === 'copy') && fn.isObject(s.to)) this.link(this.at(fn, s.to), this.at(fn, s.from));
      const inner = s.part.startsWith('capture') ? this.byIid.get(fn.f.nodes[s.to]!.func ?? '') : undefined;
      if (inner) this.capture(fn, s, inner);
    }
    for (const c of fn.calls) {
      const enter = (to: Fn): void => this.enter(fn, c, to);
      if (c.name.split(/[.:]/).pop() === 'remote' && c.result !== undefined) this.put(this.at(fn, c.result), 'call remote');
      for (const t of c.site.targets ?? []) {
        const to = this.byIid.get(fn.targetIid(t));
        if (to) enter(to);
      }
      if (c.site.dispatch === Dispatch.FUNC_VALUE) {
        const at = this.at(fn, c.site.funcValue ?? 0);
        this.called.set(at, [...(this.called.get(at) ?? []), (iid) => enter(this.byIid.get(iid)!)]);
      }
    }
  }

  private capture(fn: Fn, s: Step, inner: Fn): void {
    const count = Math.max(...fn.steps.filter((x) => x.to === s.to && x.part.startsWith('capture')).map((x) => Number(x.part.slice(8)))) + 1;
    const params = inner.f.nodes.filter((n) => n.kind === NodeKind.PARAM).length;
    const to = this.at(inner, inner.param(params - count + Number(s.part.slice(8))));
    this.link(this.at(fn, s.from), to);
    this.link(to, this.at(fn, s.from));
  }

  private enter(fn: Fn, c: Call, to: Fn): void {
    const hasSelf = to.f.nodes.some((n) => n.kind === NodeKind.RECEIVER);
    c.args.forEach((a, i) => {
      const index = i - (c.receiver === undefined ? 0 : 1);
      const n = to.f.nodes.findIndex((x) => (index < 0 ? hasSelf && x.kind === NodeKind.RECEIVER : x.kind === NodeKind.PARAM && (x.index ?? 0) === index));
      if (n < 0) return;
      this.link(this.at(fn, a), this.at(to, n));
      if (fn.isObject(a)) this.link(this.at(to, n), this.at(fn, a));
    });
    for (const [out, result] of [[to.result, c.result], [to.error, c.thrown]] as const) if (out !== undefined && result !== undefined) this.link(this.at(to, out), this.at(fn, result));
  }
}
