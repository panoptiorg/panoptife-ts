// A function of the project that sends a request for its caller:
//
//   const api = (path, options) => fetch(BASE + path, options).then((r) => r.json());
//   const user = await api(`/users/${id}`);
//
// Only the call says the address. So the call has the contract, and this file
// reads the code of the function as this one call runs it.
import ts from 'typescript';
import type { Request } from './clients.js';
import { bare, codeAround, isFunctionNode, propertyName, type FunctionNode, type Project } from './project.js';
import { assignmentsIn, resultsOf, type AnyCall } from './shapes.js';

/** A part of the result of a call: `path` leads to it from the result, and
 *  `names` from the body of the answer. */
export interface Given {
  readonly path: readonly string[];
  readonly names: readonly string[];
}

/** Where a request goes. */
interface Said {
  readonly contract: string;
  readonly host: string;
}

/** The request of a call, and what the call gives of the answer. */
export interface Through<T> extends Said {
  readonly sent: T;
  readonly answer: readonly Given[];
}

/** A call in the function that sends a request, itself or by a function of the project. */
interface Inner {
  readonly call: AnyCall;
  /** the function of the library */
  readonly name?: string;
  readonly before: number;
  /** the requests as the function says them for all callers */
  readonly alone: readonly Said[];
  /** the function of the project */
  readonly fn?: FunctionNode;
}

/** How many functions stand between the caller and the library. */
const DEPTH = 5;
/** A function with more requests than this is no way to send one request. */
const MOST = 6;

export class Wrappers {
  private readonly inner = new Map<FunctionNode, readonly Inner[]>();

  constructor(private readonly p: Project) {}

  /** The name of the function that the call runs. */
  nameOf(call: ts.CallExpression): string {
    const fn = this.p.clients.shapes.functionOf(call.expression);
    return (fn && this.p.code.get(fn)?.name) ?? call.expression.getText();
  }

  /** The requests that the functions behind the call send, when the call says more about them
   *  than their own code. `read` runs while the parameters have the values of the call. */
  requestsOf<T>(call: ts.CallExpression, read: (r: Request) => T): Array<Through<T>> {
    const { shapes } = this.p.clients;
    const fn = shapes.functionOf(call.expression);
    if (!fn) {
      const r = this.p.clients.requestOfMade(call);
      return r ? [{ contract: r.contract, host: r.host, sent: read(r), answer: r.answer ? [{ path: r.answer.names, names: [] }] : [] }] : [];
    }
    if (!this.callsOf(fn).length) return [];
    const all = shapes.inside(() => this.follow(fn, call, [], read));
    return [...new Map(all.reverse().map((t) => [t.contract, t])).values()].reverse();
  }

  private follow<T>(fn: FunctionNode, call: AnyCall, chain: readonly FunctionNode[], read: (r: Request) => T): Array<Through<T>> {
    const { shapes } = this.p.clients;
    if (chain.includes(fn) || chain.length >= DEPTH) return [];
    const f = bare(call.expression);
    if (ts.isPropertyAccessExpression(f)) shapes.bindObject(f.expression);
    shapes.bind(fn.parameters, call.arguments);
    return this.callsOf(fn).flatMap((x) =>
      shapes.inside(() => {
        if (x.fn) {
          const all = shapes.inside(() => this.follow(x.fn!, x.call, [...chain, fn], read));
          return all.filter((t) => saysMore(t, x.alone)).map((t) => ({ ...t, answer: this.given(fn, x.call, t.answer) }));
        }
        const r = this.p.clients.requestOf(x.name!, x.call, x.before);
        if (!r || !saysMore(r, x.alone)) return [];
        const answer: Given[] = r.answer?.of === 'Return' ? [{ path: r.answer.names, names: [] }] : [];
        return [{ contract: r.contract, host: r.host, sent: read(r), answer: this.given(fn, x.call, answer) }];
      }),
    );
  }

  /** The calls in the function that send a request. */
  private callsOf(fn: FunctionNode): readonly Inner[] {
    const known = this.inner.get(fn);
    if (known) return known;
    this.inner.set(fn, []); // for a function that calls itself
    const { clients } = this.p;
    const out: Inner[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const own = clients.shapes.functionOf(n.expression);
        if (own && own !== fn) {
          if (this.callsOf(own).length) out.push({ call: n, before: 0, fn: own, alone: this.requestsOf(n, () => undefined) });
        } else {
          const callee = this.p.library.callee(n);
          const before = callee?.object ? 1 : 0;
          const r = callee && clients.isClient(callee.name) ? clients.requestOf(callee.name, n, before) : undefined;
          if (callee && clients.isClient(callee.name)) out.push({ call: n, name: callee.name, before, alone: r ? [r] : [] });
        }
      }
      // the call runs a function that is an argument in it, but not one that it only gives back
      if (n !== fn.body && isFunctionNode(n) && !(ts.isCallExpression(n.parent) && n.parent.expression !== n)) return;
      ts.forEachChild(n, visit);
    };
    if (fn.body) clients.shapes.outside(() => visit(fn.body!));
    const found = out.length > MOST ? [] : out;
    this.inner.set(fn, found);
    return found;
  }

  // ---- the answer ----

  /** What the function gives of the parts that the call inside of it gives. */
  private given(fn: FunctionNode, call: AnyCall, parts: readonly Given[]): readonly Given[] {
    return parts.length ? unique(resultsOf(fn).flatMap((e) => this.read(e, call, parts, 0))) : [];
  }

  private read(e0: ts.Expression, call: AnyCall, parts: readonly Given[], depth: number): readonly Given[] {
    const e = bare(e0);
    if (e === call) return parts;
    if (depth > DEPTH * 4) return [];
    const next = (x: ts.Expression): readonly Given[] => this.read(x, call, parts, depth + 1);
    if (ts.isAwaitExpression(e)) return next(e.expression);
    if (ts.isConditionalExpression(e)) return unique([...next(e.whenTrue), ...next(e.whenFalse)]);
    if (ts.isBinaryExpression(e)) return unique([...next(e.left), ...next(e.right)]);
    if (ts.isObjectLiteralExpression(e)) {
      return e.properties.flatMap((m) => {
        const name = ts.isPropertyAssignment(m) || ts.isShorthandPropertyAssignment(m) ? propertyName(m.name) : undefined;
        if (name === undefined) return ts.isSpreadAssignment(m) ? next(m.expression) : [];
        return next(ts.isPropertyAssignment(m) ? m.initializer : (m.name as ts.Identifier)).map((x) => ({ ...x, path: [name, ...x.path] }));
      });
    }
    if (ts.isIdentifier(e)) return this.ofName(e, next);
    if (ts.isPropertyAccessExpression(e)) return member(next(e.expression), e.name.text);
    return ts.isCallExpression(e) ? this.ofCall(e, next) : [];
  }

  private ofName(e: ts.Identifier, next: (x: ts.Expression) => readonly Given[]): readonly Given[] {
    const s = this.p.symbolAt(e);
    const d = s?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return [];
    if (ts.isBindingElement(d)) {
      const names: string[] = [];
      let at: ts.Node = d;
      for (; ts.isBindingElement(at); at = at.parent.parent) {
        const name = ts.isObjectBindingPattern(at.parent) && !at.dotDotDotToken ? propertyName(at.propertyName ?? at.name) : undefined;
        if (name === undefined) return [];
        names.unshift(name);
      }
      const from = ts.isVariableDeclaration(at) ? at.initializer : ts.isParameter(at) ? this.p.clients.shapes.valueOf(at) : undefined;
      return from ? names.reduce<readonly Given[]>(member, next(from)) : [];
    }
    if (ts.isParameter(d)) {
      const from = this.p.clients.shapes.valueOf(d);
      return from ? next(from) : [];
    }
    if (!ts.isVariableDeclaration(d)) return [];
    // let data; try { data = await r.json() } …
    const later = assignmentsIn(codeAround(d)).filter((x) => ts.isIdentifier(x.left) && this.p.symbolAt(x.left) === s);
    return unique([...(d.initializer ? next(d.initializer) : []), ...later.flatMap((x) => next(x.right))]);
  }

  private ofCall(e: ts.CallExpression, next: (x: ts.Expression) => readonly Given[]): readonly Given[] {
    const { shapes } = this.p.clients;
    const f = bare(e.expression);
    const [first] = e.arguments;
    const own = shapes.functionOf(f);
    if (own) {
      return shapes.inside(() => {
        shapes.bind(own.parameters, e.arguments);
        return resultsOf(own).flatMap(next);
      });
    }
    if (!ts.isPropertyAccessExpression(f)) return [];
    if (f.getText() === 'JSON.parse' && first) return next(first);
    if (/^(json|text)$/.test(f.name.text)) return next(f.expression).map((x) => (x.path[0] === 'body' ? { ...x, path: x.path.slice(1) } : x));
    if (/^(catch|finally)$/.test(f.name.text)) return next(f.expression);
    if (f.name.text !== 'then' || !first) return [];
    const then = isFunctionNode(bare(first)) ? (bare(first) as FunctionNode) : shapes.functionOf(first);
    if (!then) return [];
    return shapes.inside(() => {
      shapes.bind(then.parameters, [f.expression]);
      return resultsOf(then).flatMap(next);
    });
  }
}

/** The part of the parts under a name. */
function member(parts: readonly Given[], name: string): readonly Given[] {
  return parts.flatMap((x) => (x.path.length === 0 ? [{ path: [], names: [...x.names, name] }] : x.path[0] === name ? [{ ...x, path: x.path.slice(1) }] : []));
}

const unique = (all: readonly Given[]): readonly Given[] => [...new Map(all.map((x) => [`${x.path.join('.')} ${x.names.join('.')}`, x])).values()];

/** The method, and the parts of the path that are texts */
function readContract(contract: string): { readonly method: string; readonly path: readonly string[] } {
  const [method = '', address = ''] = contract.replace(/^http:/, '').split(' ');
  return { method, path: address.split('/').filter((x) => x) };
}

/** Words that stand in front of the addresses of all things. */
const COMMON = /^(api|rest|v\d+|\{\}|\{\*\})$/;

/** Does the caller say what the function itself leaves open? */
const saysMore = (r: Said, all: readonly Said[]): boolean => all.every((alone) => isMore(r, alone));

/** Not only a name such as `{ORDERS_URL}` */
const isHost = (host: string): boolean => host !== '' && !host.startsWith('{');

function isMore(r: Said, alone: Said): boolean {
  if (!isHost(alone.host) && isHost(r.host)) return true;
  if (alone.contract === r.contract || !alone.contract.startsWith('http:')) return false;
  if (!r.contract.startsWith('http:')) return true;
  const [a, b] = [readContract(alone.contract), readContract(r.contract)];
  return (a.method === '*' && b.method !== '*') || b.path.length > a.path.length || a.path[0] === '{}' || a.path.every((x) => COMMON.test(x));
}
