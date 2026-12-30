// The requests that a function sends to other services: their contract, and
// where each value of the function goes in them.
import ts from 'typescript';
import type { Request, Sent } from './clients.js';
import { Site } from './ir.js';
import type { OperationField } from './operations.js';
import type { Given } from './wrappers.js';
import { FunctionCode } from './function.js';
import { field, NO_TYPE, type Part, type Value } from './ir.js';
import { bare, isFunctionNode, propertyName } from './project.js';
import { awaited, EACH, isPlainObject, stepTo, type AnyCall, type Spot } from './shapes.js';

/** A part of an argument or of a result, and its place on the wire. */
export interface MessagePart {
  /** the number of the argument or of the result */
  readonly at: number;
  readonly path: readonly Part[];
  /** `body`, `query`, `path`, `headers`, `args`, `data`, `value`, `key`; undefined: not known */
  readonly place?: string;
  /** the names from the place to the part */
  readonly names?: readonly string[];
  /** the part is an object, and its fields have their names on the wire */
  readonly isObject?: boolean;
  /** the contract, when it is not the one of the call */
  readonly contract?: string;
  /** only for the answer of a handler: `at` is no parameter, the part is in the result */
  readonly inResult?: boolean;
}

/** What a call sends to another service, and what it gets back. */
export interface Remote {
  readonly contract: string;
  readonly host: string;
  readonly request: MessagePart[];
  readonly response: MessagePart[];
}

/** Objects of the platform that take one name and one value at a time. */
const FILLED = /^(URLSearchParams|FormData|Headers|URL\.searchParams)\.(set|append)$/;

/** The parts of a request that no argument has come behind this number of
 *  arguments. `fetch(address)` has one argument, and a rule for its second one
 *  must not read a part of the address there. */
const LISTED = 8;

/** The names of an object are in the text or in the object that these make of it. */
const KEEPS_NAMES = /^(JSON\.stringify|URLSearchParams|Headers|FormData)$/;

/** How many names and calls the search follows. */
const REACH = 12;

/** A value of this function, and the names from it. */
interface Reached {
  readonly value: Value;
  readonly path: readonly string[];
  readonly expr: ts.Expression;
}

export class RequestCode extends FunctionCode {
  /** the value of each expression that the function has run */
  private readonly values = new Map<ts.Expression, Value>();
  /** `form.append('file', data)`: what the code puts into an object under a name */
  private readonly put = new Map<ts.Symbol, Array<{ name: string; value: Value }>>();

  /** the calls whose functions are read */
  private readonly isSeen = new Set<ts.Node>();

  override expr(e: ts.Expression): Value {
    const value = super.expr(e);
    this.values.set(bare(e), value);
    return value;
  }

  protected override done(site: Site, at: ts.Node): Value {
    let request: Request | undefined;
    if (site.callee && (ts.isCallExpression(at) || ts.isNewExpression(at))) {
      if (FILLED.test(site.callee)) this.notePut(at);
      request = this.p.clients.requestOf(site.callee, at, site.receiver ? 1 : 0);
      if (request) site.remote = this.remote(request, site, at);
    }
    const result = super.done(site, at);
    if (request) this.alsoAsks(request, site.at);
    if (ts.isCallExpression(at) && !site.remote && !this.isSeen.has(at)) this.sentThrough(site, at, result);
    return result;
  }

  /** An operation can run several functions of other services, and a call has one contract. Each
   *  further contract gets one more call at the same place. It has no arguments and no result:
   *  the parts of the first call have the data. */
  private alsoAsks(r: Request, at: Site['at']): void {
    for (const contract of r.operation?.contracts ?? []) {
      if (contract === r.contract) continue;
      const more = new Site(at);
      more.callee = `<request>:${contract}`;
      more.remote = { contract, host: '', request: [], response: [] };
      this.b.add(more);
    }
  }

  /** The functions behind the call send a request, and this call says to which
   *  address. One more call has the request: the call of the function runs its code. */
  private sentThrough(site: Site, call: ts.CallExpression, result: Value): void {
    this.isSeen.add(call);
    const all = this.p.wrappers.requestsOf(call, (r) => {
      const sent = new Site(site.at);
      sent.callee = `<request>:${this.p.wrappers.nameOf(call)}`;
      sent.remote = { contract: r.contract, host: r.host, request: this.partsThrough(r, sent), response: [] };
      return { sent, request: r };
    });
    for (const { sent: { sent, request }, answer } of all) {
      this.b.add(sent);
      this.alsoAsks(request, site.at);
      if (result.isConst || !answer.length) continue;
      sent.result = this.value(NO_TYPE, call);
      sent.remote!.response.push(...answersOf(answer, request.operation?.fields));
      this.b.copy(sent.result, result);
    }
  }

  /** The parts of a request that has another function. The values are those of this one. */
  private partsThrough(r: Request, sent: Site): MessagePart[] {
    const out: MessagePart[] = [];
    const add = (value: Value): number => sent.args.push(value) - 1;
    if (r.operation) this.variables(r, out, add);
    for (const { hole, place, name } of r.inAddress) this.sentParts(place, hole.expr, name === undefined ? [] : [name], out, add);
    for (const { place, expr, name, contract } of r.sent) if (expr) this.sentParts(place, expr, name === undefined ? [] : [name], out, add, contract);
    return out;
  }

  /** The values of this function in an expression of any function, with their names on the wire. */
  private sentParts(place: string, e0: ts.Expression, names: readonly string[], out: MessagePart[], add: (v: Value) => number, contract?: string): void {
    const { shapes } = this.p.clients;
    const made = shapes.origin(withoutText(shapes.origin(e0)));
    if ((ts.isCallExpression(made) || ts.isNewExpression(made)) && KEEPS_NAMES.test(made.expression.getText())) {
      const [first] = made.arguments ?? [];
      if (first) this.sentParts(place, first, names, out, add, contract);
      this.putInto(place, e0, out, add);
      return;
    }
    if (ts.isConditionalExpression(made)) {
      for (const x of [made.whenTrue, made.whenFalse]) this.sentParts(place, x, names, out, add, contract);
      return;
    }
    if (ts.isObjectLiteralExpression(made) && !this.values.has(made)) {
      for (const m of made.properties) {
        const name = ts.isSpreadAssignment(m) ? undefined : propertyName(m.name);
        if (ts.isSpreadAssignment(m)) this.sentParts(place, m.expression, names, out, add, contract);
        else if (name !== undefined && ts.isPropertyAssignment(m)) this.sentParts(place, m.initializer, [...names, name], out, add, contract);
        else if (name !== undefined && ts.isShorthandPropertyAssignment(m)) this.sentParts(place, m.name, [...names, name], out, add, contract);
      }
      return;
    }
    const found = this.reach(e0, 0);
    if (!found || found.value.isConst) return;
    const at = { at: add(found.value), path: found.path.map(stepTo), place, names, contract };
    if (place === 'path') out.push(at);
    else out.push({ ...at, isObject: !this.isText(found.expr) }, ...this.fields(at, found.expr));
  }

  /** The value of this function that an expression of a function behind the call has. */
  private reach(e0: ts.Expression, depth: number): Reached | undefined {
    const e = awaited(e0);
    const value = this.values.get(e);
    if (value) return { value, path: [], expr: e };
    if (depth > REACH) return undefined;
    const next = (x: ts.Expression): Reached | undefined => this.reach(x, depth + 1);
    const { shapes } = this.p.clients;
    const caller = shapes.fromCaller(e);
    if (caller) return caller === 'nothing' ? undefined : next(caller);
    const from = shapes.origin(e);
    if (from !== e) return next(from);
    if (ts.isPropertyAccessExpression(e)) {
      const of = next(e.expression);
      return of && { ...of, path: [...of.path, e.name.text], expr: e };
    }
    const list = shapes.listOfParameter(e);
    if (list) {
      const of = next(list);
      return of && { ...of, path: [...of.path, EACH], expr: e };
    }
    // `clean(body)`, `body ?? {}`: the names stay when there is one value
    const parts = ts.isCallExpression(e) || ts.isNewExpression(e)
      ? [...(ts.isPropertyAccessExpression(e.expression) ? [e.expression.expression] : []), ...(e.arguments ?? [])]
      : ts.isBinaryExpression(e) ? [e.left, e.right] : ts.isTemplateExpression(e) ? e.templateSpans.map((s) => s.expression) : [];
    const all = parts.map(next).filter((x) => x && !x.value.isConst);
    return new Set(all.map((x) => x!.value)).size === 1 ? all[0] : undefined;
  }

  /** The arguments of the fields of a GraphQL operation. */
  private variables(r: Request, out: MessagePart[], add: (v: Value) => number): void {
    const { fields, variables, at } = r.operation!;
    const { shapes } = this.p.clients;
    for (const { contract, args } of fields) {
      for (const { names, variable } of args) {
        const found = typeof variables === 'string' ? variables : shapes.member(variables, [variable]);
        if (found === 'nothing') continue;
        if (typeof found !== 'string') this.sentParts('args', found, names, out, add, contract);
        else if (typeof variables !== 'string') {
          const of = this.reach(variables, 0);
          if (of) out.push({ at: add(of.value), path: [...of.path, variable].map(stepTo), place: 'args', names, contract, isObject: true });
        } else if (at) out.push({ at: at.index, path: [...at.names, variable].map(field), place: 'args', names, contract, isObject: true });
      }
    }
  }

  /** `return { saved }` in a handler that also has an object for its answer:
   *  the library puts the result into this object. */
  protected override leave(value: Value | undefined): void {
    const node = this.node;
    const also = value && isFunctionNode(node) && this.p.entries.of.has(node) ? this.p.entries.answers.alsoResult(node) : undefined;
    const reply = also && this.fn.params[also.param];
    if (value && reply && value.type.name !== reply.type.name) this.store(value, reply, field(also.part));
    super.leave(value);
  }

  private notePut(call: ts.CallExpression | ts.NewExpression): void {
    const f = bare(call.expression);
    const [key, data] = call.arguments ?? [];
    const s = ts.isPropertyAccessExpression(f) ? this.holder(f.expression) : undefined;
    const name = key && this.p.texts.of(key);
    const value = data && this.values.get(bare(data));
    if (!s || name === undefined || !value) return;
    const all = this.put.get(s);
    if (all) all.push({ name, value });
    else this.put.set(s, [{ name, value }]);
  }

  /** The variable with the object: `url` of `url.searchParams`, `params` of `params.toString()`. */
  private holder(e0: ts.Expression): ts.Symbol | undefined {
    let e = awaited(e0);
    if (ts.isCallExpression(e)) e = bare(e.expression);
    while (ts.isPropertyAccessExpression(e) && /^(searchParams|href|search|toString)$/.test(e.name.text)) e = bare(e.expression);
    return ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) ? this.p.symbolAt(ts.isIdentifier(e) ? e : e.name) : undefined;
  }

  private remote(r: Request, site: Site, call: AnyCall): Remote {
    const request: MessagePart[] = [];
    const add = (value: Value): number => {
      while (site.args.length < LISTED) site.args.push(this.nothing());
      site.args.push(value);
      return site.args.length - 1 + (site.receiver ? 1 : 0);
    };
    if (r.operation) {
      this.variables(r, request, add);
      const response: MessagePart[] = [];
      const remote = { contract: r.contract, host: '', request, response };
      if (r.answer) for (const { contract, name } of r.operation.fields) response.push({ at: r.answer.index, path: [...r.answer.names, ...name.split('.')].map(stepTo), place: 'data', isObject: true, contract });
      return remote;
    }
    if (r.contract.startsWith('kafka:')) {
      for (const s of r.sent) {
        const before = request.length;
        if (s.expr) this.sentParts(s.place, s.expr, [], request, add, s.contract);
        const isConstant = s.expr && this.p.texts.of(s.expr) !== undefined;
        if (request.length === before && !isConstant) request.push({ at: s.spot.index, path: s.spot.names.map(stepTo), place: s.place, contract: s.contract, isObject: true });
      }
      return { contract: r.contract, host: '', request, response: [] };
    }
    let isAll = true;
    for (const { hole, place, name } of r.inAddress) {
      if (place === 'query' && name === undefined && this.withNames('query', hole.expr, request, add)) continue;
      const value = this.values.get(bare(hole.expr));
      if (!value) isAll = false;
      else if (!value.isConst) request.push({ at: add(value), path: [], place, names: name === undefined ? [] : [name] });
    }
    if (r.address) {
      const { address } = r;
      const text = this.p.clients.shapes.at(call, address, site.receiver ? 1 : 0);
      if (typeof text !== 'string') this.putInto('query', text, request, add);
      const path = address.names.map(field);
      if (!isAll) for (const place of ['path', 'query']) request.push({ at: address.index, path, place });
    }
    for (const s of r.sent) this.data(s, request, add);
    return { contract: r.contract, host: r.host, request, response: r.answer ? [ofAnswer(r.answer)] : [] };
  }

  /** The parts of the body, of the query or of the headers. */
  private data(s: Sent, out: MessagePart[], add: (v: Value) => number): void {
    const { place, spot, expr } = s;
    const names = s.name === undefined ? [] : [s.name];
    if (expr && this.withNames(place, expr, out, add)) return;
    const at = { at: spot.index, path: spot.names.map(field), place, names };
    if (!expr || names.length) {
      out.push({ ...at, isObject: !expr });
      return;
    }
    out.push({ ...at, isObject: !this.isText(expr) }, ...this.fields(at, expr));
    this.putInto(place, expr, out, add);
  }

  /** `JSON.stringify(x)`, `new URLSearchParams(x)`, `new Headers(x)`: the text
   *  or the object that goes out has lost the names in x, so x is one more argument. */
  private withNames(place: string, expr: ts.Expression, out: MessagePart[], add: (v: Value) => number): boolean {
    const made = this.p.clients.shapes.origin(withoutText(expr));
    if (!ts.isCallExpression(made) && !ts.isNewExpression(made)) return false;
    const name = made.expression.getText();
    if (!KEEPS_NAMES.test(name)) return false;
    const [first] = made.arguments ?? [];
    const value = first && this.values.get(bare(first));
    if (first && !value) return false;
    if (first && value && !value.isConst) {
      const at = { at: add(value), path: [], place, names: [] };
      out.push({ ...at, isObject: !this.isText(first) }, ...this.fields(at, first));
    }
    this.putInto(place, expr, out, add);
    return true;
  }

  private putInto(place: string, expr: ts.Expression, out: MessagePart[], add: (v: Value) => number): void {
    const s = this.holder(expr);
    for (const { name, value } of (s && this.put.get(s)) ?? []) {
      if (!value.isConst) out.push({ at: add(value), path: [], place, names: [name] });
    }
  }

  /** The fields that the type of an object declares. The engine knows those of an
   *  object that this function writes. */
  private fields(at: MessagePart, expr: ts.Expression): MessagePart[] {
    const { shapes } = this.p.clients;
    if (isPlainObject(shapes.origin(expr))) return [];
    return shapes.fieldsOf(expr).map((name) => ({ ...at, path: [...at.path, field(name)], names: [...(at.names ?? []), name] }));
  }
}

const ofAnswer = (s: Spot): MessagePart => ({ at: s.index, path: s.names.map(stepTo), place: 'body', isObject: true });

/** What the result of a call has of the answer of a function behind it. */
function answersOf(all: readonly Given[], fields: readonly OperationField[] | undefined): MessagePart[] {
  const part = (path: readonly string[], place: string, names: readonly string[], contract?: string): MessagePart => ({ at: 0, path: path.map(stepTo), place, names, isObject: true, contract });
  if (!fields) return all.map((x) => part(x.path, 'body', x.names));
  // each field of a GraphQL operation has its own function in the other service
  return all.flatMap(({ path, names }) =>
    fields.flatMap((f) => {
      const key = f.name.split('.');
      // the whole answer is in the result, or the code reads the answer by its
      // names and the field is a start of them
      if (names.length === 0) return [part([...path, ...key], 'data', [], f.contract)];
      return key.every((k, i) => names[i] === k) ? [part(path, 'data', names.slice(key.length), f.contract)] : [];
    }),
  );
}

/** `params` of `params.toString()` and `String(params)` */
function withoutText(e0: ts.Expression): ts.Expression {
  const e = awaited(e0);
  if (!ts.isCallExpression(e)) return e;
  const f = bare(e.expression);
  if (ts.isPropertyAccessExpression(f) && f.name.text === 'toString') return f.expression;
  if (f.getText() === 'Buffer.from' && e.arguments[0]) return e.arguments[0];
  return ts.isIdentifier(f) && f.text === 'String' && e.arguments[0] ? e.arguments[0] : e;
}
