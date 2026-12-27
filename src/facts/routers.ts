// Where the program hangs a router: `app.use('/orders', orders)` puts
// `/orders` in front of each address of `orders`. The rows `mount` say which
// library functions do this. A router is known by the code that makes it, or by
// the parameter that gets it: `function routes(app) { app.get(…) }`.
import ts from 'typescript';
import { assignedBy, isAssignment } from './commonjs.js';
import type { Entries, LibraryCall } from './entries.js';
import type { Callee } from './library.js';
import { bare, codeAround, isFunctionNode, isStatic, propertyName, type FunctionNode, type Project } from './project.js';
import { isBefore } from './middleware.js';
import { placeOf } from './places.js';
import type { MountRow } from './rows.js';
import { HOLE } from './texts.js';

/** One router below another one; without `up` the router has the path of its own. */
interface Mount {
  readonly up?: ts.Expression;
  readonly path: string;
  readonly at: LibraryCall;
}

/** A router, and the call that hangs the one below it there. */
export interface Level {
  readonly router: ts.Node;
  readonly at: ts.Node;
}

/** How many names and calls the search follows from an expression to a router. */
const DEPTH = 10;

/** A program with more addresses for one router than this makes them in a loop. */
const MOST = 32;

export class Routers {
  private readonly mounts = new Map<ts.Node, Mount[]>();
  private readonly known = new Map<ts.Node, readonly string[]>();
  /** the routers of plugins that work on the router outside: `fastifyPlugin(async (app) => …)` */
  private readonly open = new Set<ts.Node>();
  private calls?: Map<FunctionNode, LibraryCall[]>;

  constructor(
    private readonly p: Project,
    private readonly entries: Entries,
  ) {}

  /** The call has this row: it hangs routers below its object. */
  add(row: MountRow, call: LibraryCall, callee: Callee): void {
    const args = call.arguments ?? [];
    const up = callee.object;
    const before = up ? 1 : 0;
    const put = (router: ts.Node | undefined, path: string, up: ts.Expression | undefined): void => {
      if (!router) return;
      const all = this.mounts.get(router) ?? [];
      all.push({ up, path, at: call });
      this.mounts.set(router, all);
    };
    if (row.router === 'Return(0)') return this.paths(row, args, before).forEach((x) => put(call, x, up));
    if (row.router === 'Arg(0)') return this.paths(row, args, before).forEach((x) => put(callee.object && this.made(callee.object), x, undefined));
    const place = placeOf(row.router);
    if (!place) return;
    const given = args.slice(place.argument - before);
    if (place.parameter !== undefined) {
      const plugins = place.parts.length ? this.entries.held(given[0], place.parts).map((h) => h.fn) : given[0] ? this.entries.functions(given[0]) : [];
      for (const fn of plugins) {
        const router = fn.parameters[place.parameter];
        if (!router) continue;
        if (!up) this.open.add(router);
        else for (const x of this.paths(row, args, before)) put(router, x, up);
      }
      return;
    }
    for (const e of given) {
      const inList = this.fromList(e, args, row, before);
      for (const { router, path } of inList) put(router, path, up);
      if (inList.length) continue;
      const router = this.made(e);
      if (router) for (const x of this.paths(row, args, before)) put(router, x, up);
    }
  }

  /** What stands in front of the addresses of this router. */
  prefixes(router: ts.Expression): readonly string[] {
    const made = this.made(router);
    return made ? this.of(made, new Set()) : [''];
  }

  /** The router of the expression and those above it, the outermost first. */
  levels(on: ts.Expression, at: ts.Node): Level[] {
    const out: Level[] = [];
    const seen = new Set<ts.Node>();
    const add = (router: ts.Node | undefined, at: ts.Node): void => {
      if (!router || seen.has(router)) return;
      seen.add(router);
      for (const m of this.mounts.get(router) ?? []) if (m.up) add(this.made(m.up), m.at);
      if (ts.isParameter(router)) for (const e of this.givenTo(router)) add(this.made(e), e);
      // what a plugin adds to the router outside
      for (const [other, all] of this.mounts) {
        if (!this.open.has(other) || seen.has(other)) continue;
        for (const m of all) if (m.up && this.made(m.up) === router && (at === m.at || isBefore(m.at, at))) out.push({ router: other, at: m.at });
      }
      out.push({ router, at });
    };
    add(this.made(on), at);
    return out;
  }

  private of(router: ts.Node, around: Set<ts.Node>): readonly string[] {
    const ready = this.known.get(router);
    if (ready) return ready;
    if (around.has(router)) return [];
    around.add(router);
    const all = this.mounts.get(router) ?? [];
    const own = all.filter((m) => !m.up).map((m) => m.path).join('/');
    const out = new Set<string>();
    const below = (up: ts.Expression, path: string): void => {
      const above = this.made(up);
      for (const x of above ? this.of(above, around) : ['']) if (out.size < MOST) out.add(joined(x, path, own));
    };
    for (const m of all) if (m.up) below(m.up, this.open.has(router) ? '' : m.path);
    if (ts.isParameter(router)) for (const e of this.givenTo(router)) below(e, '');
    around.delete(router);
    const found = out.size ? [...out] : [own];
    if (around.size === 0) this.known.set(router, found);
    return found;
  }

  // ---- paths ----

  private paths(row: MountRow, args: readonly ts.Expression[], before: number): string[] {
    const place = placeOf(row.address);
    if (!place) return [''];
    const at = args[place.argument - before];
    if (!at) return [''];
    if (place.parts.length) {
      const value = place.parts.reduce<ts.Expression | undefined>((e, name) => (e && name !== undefined ? this.entries.member(e, name) : undefined), at);
      return value ? [this.p.texts.of(value) ?? HOLE] : [''];
    }
    const texts = this.entries.texts(at);
    if (texts.length) return texts;
    return this.isPath(at, args) ? [HOLE] : [''];
  }

  /** Is the first argument a path that the code does not say, or is it the
   *  first function of the call? */
  private isPath(e0: ts.Expression, args: readonly ts.Expression[]): boolean {
    const e = bare(e0);
    const t = this.p.checker.getTypeAtLocation(e);
    if (t.flags & ts.TypeFlags.StringLike || ts.isRegularExpressionLiteral(e)) return true;
    if (!(t.flags & ts.TypeFlags.Any) || args.length < 2) return false;
    return (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) && !this.p.library.reached(e) && !this.entries.functions(e).length;
  }

  /** `routes.forEach((r) => app.use(r.path, r.router))` and the same with
   *  `for … of`, when the code writes the list. */
  private fromList(e0: ts.Expression, args: readonly ts.Expression[], row: MountRow, before: number): Array<{ router: ts.Node; path: string }> {
    const e = bare(e0);
    const place = placeOf(row.address);
    const at = place && !place.parts.length ? args[place.argument - before] : undefined;
    const from = this.listPart(e);
    if (!from) return [];
    const path = at && this.listPart(bare(at));
    return from.list.flatMap((x) => {
      const value = this.entries.member(x, from.name);
      const router = value && this.made(value);
      const text = path && this.entries.member(x, path.name);
      return router ? [{ router, path: text ? (this.p.texts.of(text) ?? HOLE) : at && at !== e0 ? (this.p.texts.of(at) ?? HOLE) : '' }] : [];
    });
  }

  /** `r.path` and `path` of `({ path }) => …`, where `r` is each element of a list. */
  private listPart(e: ts.Expression): { list: readonly ts.Expression[]; name: string } | undefined {
    const from = ts.isPropertyAccessExpression(e) ? bare(e.expression) : e;
    if (!ts.isIdentifier(from)) return undefined;
    let d = this.p.symbolAt(from)?.valueDeclaration;
    let name = ts.isPropertyAccessExpression(e) ? e.name.text : undefined;
    if (d && name === undefined && ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent)) {
      name = propertyName(d.propertyName ?? d.name);
      d = d.parent.parent;
    }
    if (!d || name === undefined) return undefined;
    const list = this.listOf(d);
    return list && { list, name };
  }

  private listOf(d: ts.Declaration): readonly ts.Expression[] | undefined {
    let from: ts.Expression | undefined;
    if (ts.isVariableDeclaration(d) && ts.isForOfStatement(d.parent.parent)) from = d.parent.parent.expression;
    if (ts.isParameter(d) && d.parent.parameters[0] === d) {
      const call = d.parent.parent;
      const f = call && ts.isCallExpression(call) ? bare(call.expression) : undefined;
      if (f && ts.isPropertyAccessExpression(f) && /^(forEach|map)$/.test(f.name.text)) from = f.expression;
    }
    const list = from && this.entries.literal(from);
    return list && ts.isArrayLiteralExpression(list) ? list.elements : undefined;
  }

  // ---- which router ----

  /** The code that makes the object, or the declaration that gets it. */
  made(e0: ts.Expression, depth = 0): ts.Node | undefined {
    if (depth > DEPTH) return undefined;
    const e = bare(e0);
    const next = (x: ts.Expression | undefined): ts.Node | undefined => x && this.made(x, depth + 1);
    if (ts.isAwaitExpression(e)) return next(e.expression);
    if (ts.isNewExpression(e)) return e;
    if (isAssignment(e)) return next(e.right);
    if (ts.isCallExpression(e)) {
      const module = this.entries.moduleValue(e);
      if (module) return this.ofDeclarations(module.declarations, depth);
      const callee = this.p.library.callee(e);
      // `router.get(…).get(…)` and `router.routes()` give the router again
      if (callee?.object && !this.mounts.has(e)) return next(callee.object) ?? e;
      const f = callee ? undefined : bare(e.expression);
      for (const fn of f ? this.entries.functions(f) : []) {
        for (const x of this.entries.returned(fn)) {
          const found = next(x);
          if (found) return found;
        }
      }
      return e;
    }
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return undefined;
    return this.ofDeclarations(this.p.symbolAt(ts.isIdentifier(e) ? e : e.name)?.declarations, depth);
  }

  private ofDeclarations(all: readonly ts.Declaration[] | undefined, depth: number): ts.Node | undefined {
    const d = all?.find((x) => this.p.isOwn(x));
    if (!d) return undefined;
    const next = (x: ts.Expression | undefined): ts.Node | undefined => x && this.made(x, depth + 1);
    if (ts.isVariableDeclaration(d)) return next(d.initializer) ?? d;
    if (ts.isPropertyAssignment(d)) return next(d.initializer);
    if (ts.isShorthandPropertyAssignment(d)) return this.ofDeclarations(this.p.symbolAt(d.name)?.declarations, depth + 1);
    if (ts.isExportAssignment(d)) return next(d.expression);
    if (ts.isPropertyDeclaration(d)) return next(d.initializer) ?? next(this.setBy(d)) ?? d;
    if (ts.isGetAccessor(d)) return next(this.entries.returned(d)[0]) ?? d;
    return next(assignedBy(d)) ?? d;
  }

  /** `this.router = Router()` in the constructor. */
  private setBy(d: ts.PropertyDeclaration): ts.Expression | undefined {
    const make = ts.isClassLike(d.parent) && !isStatic(d) ? d.parent.members.find(ts.isConstructorDeclaration) : undefined;
    for (const st of make?.body?.statements ?? []) {
      const set = ts.isExpressionStatement(st) ? st.expression : undefined;
      if (!set || !ts.isBinaryExpression(set) || set.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (ts.isPropertyAccessExpression(set.left) && this.p.symbolAt(set.left.name)?.valueDeclaration === d) return set.right;
    }
    return undefined;
  }

  /** `module.exports = (app) => { app.get(…) }`: nothing says what the
   *  parameter is, but a call gives it an object of a library. Says if a
   *  parameter got a type. */
  handOn(): boolean {
    let isNew = false;
    this.calls ??= this.findCalls();
    for (const [fn, calls] of this.calls) {
      fn.parameters.forEach((x, i) => {
        if (x.type || !ts.isIdentifier(x.name) || this.p.library.given.has(x) || !(this.p.checker.getTypeAtLocation(x).flags & ts.TypeFlags.Any)) return;
        for (const c of calls) {
          const from = c.arguments?.[i] && this.p.library.reached(c.arguments[i]!);
          if (!from?.isType) continue;
          this.p.library.given.set(x, from.name);
          isNew = true;
          return;
        }
      });
    }
    return isNew;
  }

  /** What the calls in the project give to a parameter. */
  private givenTo(x: ts.ParameterDeclaration): ts.Expression[] {
    const fn = x.parent;
    if (!isFunctionNode(fn)) return [];
    const at = fn.parameters.indexOf(x);
    this.calls ??= this.findCalls();
    return (this.calls.get(fn) ?? []).flatMap((c) => c.arguments?.[at] ?? []);
  }

  private findCalls(): Map<FunctionNode, LibraryCall[]> {
    const out = new Map<FunctionNode, LibraryCall[]>();
    const visit = (n: ts.Node): void => {
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && n.arguments?.length) {
        const c = ts.isNewExpression(n) ? this.p.classAt(n.expression)?.node.members.find(ts.isConstructorDeclaration) : undefined;
        for (const fn of c ? [c] : this.entries.functions(n.expression)) {
          if (codeAround(n) !== fn) out.set(fn, [...(out.get(fn) ?? []), n]);
        }
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of this.p.files) visit(sf);
    return out;
  }
}

/** A path of the parts. An empty part changes nothing. */
export const joined = (...parts: readonly string[]): string => {
  const all = parts.map((x) => x.replace(/^\/+|\/+$/g, '')).filter((x) => x !== '');
  return all.length ? `/${all.join('/')}` : '';
};
