// Writes the functions as facts: tables of names and types, and for each
// function its values, steps, calls and blocks by number.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fnIID, hex } from '../hash.js';
import { Dispatch, loadFlowIrCodec, NodeKind, Op } from '../flowir/pb.js';
import { FlowIrPackage, type BlockObj, type ContentObj, type EndpointObj, type FlowFunctionObj, type MessagePartObj, type NodeObj, type SiteObj, type StepObj } from '../flowir/package.js';
import { Checks } from './checks.js';
import { field, Site, Value, type Block, type Fn, type Part, type Step } from './ir.js';
import type { Entry, Taken } from './entries.js';
import type { Project } from './project.js';
import type { MessagePart } from './requests.js';

export function writeFacts(fns: readonly Fn[], p: Project, loops: ReadonlySet<string>, out: string, version: string): number {
  const codec = loadFlowIrCodec();
  const entries = new Map([...p.entries.of].map(([n, all]) => [p.code.get(n), { all, taken: p.entries.taken.get(n) ?? [] }]));
  const packages = new Map<string, FlowIrPackage>();
  for (const fn of fns) {
    const key = path.posix.dirname(fn.file || 'made');
    let pkg = packages.get(key);
    if (!pkg) packages.set(key, (pkg = new FlowIrPackage(key, version)));
    new FunctionWriter(pkg, fn, entries.get(fn)).write();
  }
  fs.mkdirSync(out, { recursive: true });
  for (const [key, pkg] of packages) {
    for (const f of pkg.pb.fields) if (loops.has(f.name)) f.loops = true;
    fs.writeFileSync(path.join(out, `${hex(fnIID('', key, '')).slice(0, 32)}.pb`), pkg.marshal(codec, p.types.textFree));
  }
  return packages.size;
}

class FunctionWriter {
  private readonly out: FlowFunctionObj;
  private readonly sites = new Map<Site, number>();
  private readonly numbers = new Map<Value, number>();
  private readonly checks: Checks;

  constructor(
    private readonly pkg: FlowIrPackage,
    private readonly fn: Fn,
    private readonly entry?: { all: readonly Entry[]; taken: readonly Taken[] },
  ) {
    this.checks = new Checks(fn, (v) => this.node(v), this.sites);
    this.out = {
      iid: fn.iid,
      nodes: [],
      steps: [],
      sites: [],
      symbol: pkg.str(fn.name),
      file: pkg.str(fn.file),
      line: fn.at.line,
    };
  }

  write(): void {
    const { fn, out } = this;
    if (fn.receiver) this.node(fn.receiver);
    for (const v of [...fn.params, ...fn.captured]) this.node(v);
    this.node(fn.result);
    if (fn.throws) this.node(fn.error);
    for (const b of fn.blocks) {
      for (const x of b.items) {
        if (!(x instanceof Site)) continue;
        this.sites.set(x, this.sites.size);
        this.resultOf(x, x.result, 0);
        if (x.thrown) {
          x.result ??= new Value(fn.result.type);
          this.resultOf(x, x.result, 0);
          this.resultOf(x, x.thrown, 1);
        }
      }
    }
    out.blocks = fn.blocks.map((b) => this.block(b));
    out.endpoints = this.entry?.all.map((e) => this.endpoint(e, this.entry!.taken));
    this.pkg.addFunction(out, fn.failed);
  }

  private endpoint(e: Entry, taken: readonly Taken[]): EndpointObj {
    const holds = taken.filter((t) => t.part.length && !e.params.includes(t.param));
    const whole = taken.filter((t) => !t.part.length).map((t) => t.param);
    return {
      kind: this.pkg.str(e.kind),
      contract: this.pkg.str(e.contract),
      params: [...new Set([...e.params, ...whole, ...holds.map((t) => t.param)])].sort((a, b) => a - b),
      requests: [...holds, ...taken.filter((t) => !t.part.length && t.place)].flatMap((t) => this.taken(t)),
      answer: e.answer && this.part(e.answer),
    };
  }

  /** A part of the request, and the fields that its type declares. */
  private taken(t: Taken): MessagePartObj[] {
    const part = { at: t.param, path: t.part, place: t.place, names: t.names ?? [], isObject: !t.isText };
    const below = (t.fields ?? []).map((name) => ({ ...part, path: [...t.part, field(name)], names: [...part.names, name] }));
    return [part, ...below].map((x) => this.part(x));
  }

  private part(m: MessagePart): MessagePartObj {
    const { pkg } = this;
    return {
      param: m.at,
      path: m.path.map((x) => this.content(x)),
      type: m.isObject && m.place ? pkg.typ('object') : 0,
      place: m.place ? pkg.str(m.place) : 0,
      names: m.names?.map((n) => pkg.str(n)) ?? [],
      contract: m.contract ? pkg.str(m.contract) : 0,
      result: m.inResult,
    };
  }

  private resultOf(site: Site, v: Value | undefined, index: number): void {
    if (!v) return;
    v.kind = NodeKind.RESULT;
    v.site = site;
    v.index = index;
  }

  private block(b: Block): BlockObj {
    const { out } = this;
    const steps = out.steps.length;
    const sites = out.sites.length;
    for (const j of b.joins) {
      if (j.now !== j) continue;
      for (const { from, value } of j.joined!) {
        if (value.now === j) continue;
        out.steps.push({ from: this.node(value), to: this.node(j), op: Op.COPY, fromBlock: from ? from.id + 1 : undefined });
      }
    }
    for (const x of b.items) {
      if (x instanceof Site) out.sites.push(this.site(x, out.steps.length - steps));
      else this.step(x);
    }
    const succs = b.succs.map((s) => s.id);
    // each call can end with an exception
    const canThrow = b.end === 'throw' || out.sites.length > sites;
    if (b.handler && canThrow) succs.push(b.handler.block.id, b.handler.block.id);
    const block: BlockObj = {
      steps: out.steps.length - steps,
      sites: out.sites.length - sites,
      succs,
      panics: b.end === 'throw' && !b.handler ? true : undefined,
    };
    this.checks.state(b, block);
    return block;
  }

  private step(x: Step): void {
    const to = x.to.now;
    if (to === this.fn.error && !this.fn.throws) return;
    const s: StepObj = { from: this.node(x.from), to: this.node(to), op: x.op };
    if (x.part) s.content = this.content(x.part);
    if (x.how) s.how = x.how;
    if (x.without) s.clear = this.content(x.without);
    if (x.at) {
      s.line = x.at.line;
      s.col = x.at.col;
    }
    if (x.declared) s.declTypes = x.declared.map((t) => this.pkg.typ(t));
    if (x.text) {
      s.part = x.text.part;
      s.prefix = this.pkg.konst(x.text.before);
      s.prefixExact = x.text.exact;
    }
    this.out.steps.push(s);
  }

  private site(x: Site, step: number): SiteObj {
    const { pkg } = this;
    const args = [...(x.receiver ? [x.receiver] : []), ...x.args].map((v) => this.node(v));
    const results = [x.result, x.thrown].filter((v) => v !== undefined).map((v) => this.node(v));
    const isValue = x.dispatch === Dispatch.FUNC_VALUE;
    const targets = x.targets.map((t) => pkg.callee(t.fn?.iid ?? '', pkg.str(t.name), t.receiver ? pkg.typ(t.receiver) : 0));
    if (!isValue && targets.length === 0) targets.push(pkg.callee('', pkg.str(x.callee), 0));
    return {
      cgfSite: this.sites.get(x)!,
      dispatch: x.dispatch,
      funcValue: isValue ? this.node(x.value!) : undefined,
      hasReceiver: x.receiver ? true : undefined,
      args,
      results,
      line: x.at.line,
      col: x.at.col,
      callee: pkg.str(x.callee),
      targets: isValue ? [] : targets,
      like: x.like ? pkg.str(x.like) : undefined,
      rpc: x.remote && pkg.str(x.remote.contract),
      host: x.remote && pkg.str(x.remote.host),
      request: x.remote?.request.map((m) => this.part(m)),
      response: x.remote?.response.map((m) => this.part(m)),
      byFramework: x.byFramework || undefined,
      step,
    };
  }

  private content(p: Part): ContentObj {
    switch (p.is) {
      case 'field':
        return { field: this.pkg.fieldName(p.name) };
      case 'item':
        return { mapValueAt: this.pkg.konst(p.key) };
      case 'items':
        return { mapValue: true };
      case 'key':
        return { mapKey: true };
      case 'deref':
        return { deref: true };
      case 'any':
        return { unknown: true };
      case 'capture':
        return { capture: p.index };
    }
  }

  private node(v0: Value): number {
    const v = v0.now;
    let id = this.numbers.get(v);
    if (id !== undefined) return id;
    id = this.out.nodes.length;
    this.numbers.set(v, id);
    const n: NodeObj = { kind: v.kind, typeClass: v.type.cls, type: this.pkg.typ(v.type.name) };
    if (v.index) n.index = v.index;
    if (v.kind === NodeKind.RESULT) n.site = this.sites.get(v.site!);
    if (v.at) {
      n.line = v.at.line;
      n.col = v.at.col;
    }
    if (v.kind === NodeKind.CONST) n.constText = this.pkg.konst(v.text!);
    if (v.fn) n.func = v.fn.iid;
    if (v.symbol) n.symbol = v.symbol;
    this.out.nodes.push(n);
    return id;
  }
}
