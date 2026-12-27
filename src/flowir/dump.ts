// The facts of a file as text, one line for each: for a person who looks for
// the reason of a result.
import type { CheckObj, ContentObj, FlowFunctionObj, FlowPackageObj, MessagePartObj, NodeObj, SiteObj, StepObj } from './package.js';
import { BodyState, DeriveHow, Dispatch, FactKind, NodeKind, Op, Outcome, TypeClass } from './pb.js';

const nameIn = (all: Readonly<Record<string, number>>, n = 0): string => Object.keys(all).find((k) => all[k] === n) ?? String(n);
const numbers = (all: readonly number[] = []): string => `[${all.join(' ')}]`;

export function dumpText(p: FlowPackageObj): string {
  const d = new Dump(p);
  const { schemaVersion, frontend, frontendVersion, facts } = p.manifest;
  const lines = [`package ${p.package} schema=${schemaVersion} frontend=${frontend} ${frontendVersion} facts=${facts.map((f) => nameIn(FactKind, f)).join(',')}`];
  for (const f of p.functions) lines.push(...d.functionLines(f));
  for (const t of p.textFreeTypes ?? []) lines.push(`text-free ${p.types[t]}`);
  return `${lines.join('\n')}\n`;
}

class Dump {
  constructor(private readonly p: FlowPackageObj) {}

  private text(i = 0): string {
    return this.p.strings[i]!;
  }

  private constant(i = 0): string {
    return JSON.stringify(this.p.consts[i]);
  }

  functionLines(f: FlowFunctionObj): string[] {
    const { nodes = [], steps = [], sites = [], blocks = [] } = f;
    const out = [`function ${f.iid} ${nameIn(BodyState, f.body)} ${this.text(f.symbol)} ${this.text(f.file)}:${f.line ?? 0}`];
    for (const e of f.endpoints ?? []) {
      const parts = (e.requests ?? []).map((r) => ` request=${this.part(r)}`).join('');
      out.push(`  endpoint ${this.text(e.kind)} ${JSON.stringify(this.text(e.contract))} params=${numbers(e.params)}${parts}${e.answer ? ` answer=${this.part(e.answer)}` : ''}`);
    }
    nodes.forEach((n, i) => out.push(`  node ${i} ${this.node(n)}`));
    let step = 0;
    let site = 0;
    blocks.forEach((b, i) => {
      out.push(`  block ${i} next=${numbers(b.succs)}${b.panics ? ' throws' : ''}`);
      const first = step;
      for (const last = site + (b.sites ?? 0); site < last; site++) {
        for (; step < first + (sites[site]!.step ?? 0); step++) out.push(`  step ${this.step(steps[step]!)}`);
        out.push(...this.site(sites[site]!, site));
      }
      for (; step < first + (b.steps ?? 0); step++) out.push(`  step ${this.step(steps[step]!)}`);
      for (const c of b.checks ?? []) out.push(`    when ${c.way ? 'no' : 'yes'}: ${this.check(c)}`);
      for (const e of b.endings ?? []) out.push(`    returns ${nameIn(Outcome, e.outcome)}${this.onlyWhen(e.onlyWhen)}`);
      for (const j of b.joined ?? []) out.push(`    node ${j.value ?? 0} is ${nameIn(Outcome, j.outcome)}${this.onlyWhen(j.onlyWhen)}`);
    });
    return out;
  }

  private node(n: NodeObj): string {
    let out = nameIn(NodeKind, n.kind);
    if (n.kind === NodeKind.PARAM || n.kind === NodeKind.RETURN) out += `[${n.index ?? 0}]`;
    if (n.kind === NodeKind.RESULT) out += `[site ${n.site ?? 0}, ${n.index ?? 0}]`;
    if (n.kind === NodeKind.CONST) out += ` ${this.constant(n.constText)}`;
    if (n.func) out += ` ${n.func}`;
    if (n.symbol) out += ` ${n.symbol}`;
    out += ` ${nameIn(TypeClass, n.typeClass)} ${JSON.stringify(this.p.types[n.type ?? 0])}`;
    return n.line ? `${out} ${n.line}:${n.col}` : out;
  }

  private step(s: StepObj): string {
    let out = `${s.from ?? 0} -> ${s.to ?? 0} ${nameIn(Op, s.op)}`;
    if (s.content) out += ` ${this.content(s.content)}`;
    if (s.declTypes?.length) out += ` decl=[${s.declTypes.map((t) => this.p.types[t]).join(',')}]`;
    if (s.op === Op.DERIVE) out += ` ${nameIn(DeriveHow, s.how)}`;
    if (s.part) out += ` part=${s.part} prefix=${this.constant(s.prefix)}${s.prefixExact ? ' exact' : ''}`;
    if (s.clear) out += ` clear ${this.content(s.clear)}`;
    if (s.fromBlock) out += ` from block ${s.fromBlock - 1}`;
    return s.line ? `${out} @${s.line}:${s.col ?? 0}` : out;
  }

  private site(s: SiteObj, i: number): string[] {
    const value = s.dispatch === Dispatch.FUNC_VALUE ? `(${s.funcValue ?? 0})` : '';
    let line = `  site ${i} CALL ${nameIn(Dispatch, s.dispatch)}${value} receiver=${!!s.hasReceiver} args=${numbers(s.args)} results=${numbers(s.results)} ${s.line ?? 0}:${s.col ?? 0}`;
    if (s.rpc) line += ` rpc=${this.text(s.rpc)}`;
    if (s.host) line += ` host=${this.text(s.host)}`;
    if (s.callee) line += ` callee=${this.text(s.callee)}`;
    if (s.like) line += ` like=${this.text(s.like)}`;
    if (s.byFramework) line += ' by-framework';
    const targets = (s.targets ?? []).map((t) => this.p.callees[t]!);
    return [
      line,
      ...(s.request ?? []).map((m) => `    request ${this.part(m)}`),
      ...(s.response ?? []).map((m) => `    response ${this.part(m)}`),
      ...targets.map((t) => `    target ${JSON.stringify(t.iid ?? '')} ${this.text(t.symbol)}${t.receiverType ? ` receiver=${this.p.types[t.receiverType]}` : ''}`),
    ];
  }

  private onlyWhen(all: readonly CheckObj[] = []): string {
    return all.length ? ` only when ${all.map((c) => this.check(c)).join(', ')}` : '';
  }

  /** `site 2 gave TRUE`, `node 4 is a constant` */
  private check(c: CheckObj): string {
    if (c.joined) return `node ${c.value ?? 0} is ${nameIn(Outcome, c.outcome)}`;
    return c.outcome ? `site ${c.site ?? 0} gave ${nameIn(Outcome, c.outcome)}` : `node ${c.value ?? 0} is a constant`;
  }

  /** `1.field(body) object in body.note` */
  private part(m: MessagePartObj): string {
    let out = [m.result ? 'result' : String(m.param ?? 0), ...(m.path ?? []).map((c) => this.content(c))].join('.');
    out += ` ${this.p.types[m.type ?? 0]}`;
    if (m.place) out += ` in ${[m.place, ...(m.names ?? [])].map((i) => this.text(i)).join('.')}`;
    return m.contract ? `${out} of ${this.text(m.contract)}` : out;
  }

  private content(c: ContentObj): string {
    if (c.field !== undefined) return `field(${this.p.fields[c.field]!.name})`;
    if (c.mapValueAt !== undefined) return `map_value_at(${this.constant(c.mapValueAt)})`;
    if (c.capture !== undefined) return `capture(${c.capture})`;
    return c.mapValue ? 'map_value' : c.mapKey ? 'map_key' : c.deref ? 'deref' : 'unknown';
  }
}
