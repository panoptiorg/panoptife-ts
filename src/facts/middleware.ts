// What runs before a handler: `app.use(authenticate)`, a hook, the functions in
// front of it in the same call. They get the same objects as the handler, so a
// value that one of them leaves there (`res.locals.user = …`) reaches the ones
// behind it. No file of the project has this order, so a function of the
// framework is made here for each handler: it calls them one after the other.
import ts from 'typescript';
import { fnIID, hex } from '../hash.js';
import { NodeKind, TypeClass } from '../flowir/pb.js';
import type { LibraryCall } from './entries.js';
import { Builder, Fn, NO_TYPE, Site, Value } from './ir.js';
import { codeAround, isMember, type FunctionNode, type Project } from './project.js';
import type { Level, Routers } from './routers.js';

/** A function that a router gets. */
interface Hung {
  readonly fn: FunctionNode;
  /** the types of its parameters */
  readonly gives: readonly string[];
  readonly call: LibraryCall;
  /** the router; a decorator has none */
  readonly on: ts.Expression;
  /** it runs before the handlers of the router, and has no address of its own */
  readonly before: boolean;
  /** a handler for each method: `app.all('/api/*', authenticate)` can hand on to the next one */
  readonly all: boolean;
  /** the paths of a handler, or the paths below which the other one runs */
  readonly paths: readonly string[];
}

/** One handler with more functions in front of it than this is not a program. */
const MOST = 40;

export class Middleware {
  private readonly hung: Hung[] = [];

  constructor(
    private readonly p: Project,
    private readonly routers: Routers,
  ) {}

  add(hung: Hung): void {
    this.hung.push(hung);
  }

  /** The functions of the framework, one for each handler with something in
   *  front of it. The handler has it as `later`: who reads the handler needs it. */
  callers(): Fn[] {
    const byRouter = new Map<ts.Node, Hung[]>();
    const byCall = new Map<LibraryCall, Hung[]>();
    for (const h of this.hung) {
      push(byCall, h.call, h);
      const router = h.before || (h.all && h.fn.parameters.length > h.gives.length) ? this.routers.made(h.on) : undefined;
      if (router) push(byRouter, router, h);
    }
    const out: Fn[] = [];
    for (const h of this.hung) {
      if (h.before) continue;
      const inCall = byCall.get(h.call)!;
      const first = [...inCall.filter((x) => x.before), ...inCall.slice(0, inCall.indexOf(h)).filter((x) => !x.before)];
      const all = [...this.around(h, byRouter), ...first].filter((x) => x.fn !== h.fn);
      const caller = all.length ? this.caller([...new Map(all.map((x) => [x.fn, x])).values()].slice(-MOST), h) : undefined;
      if (caller) out.push(caller);
    }
    return out;
  }

  /** What the router of the handler and the routers above it run first, the
   *  outermost ones at the start. */
  private around(h: Hung, byRouter: ReadonlyMap<ts.Node, readonly Hung[]>): Hung[] {
    const paths = h.paths.flatMap((x) => this.routers.prefixes(h.on).map((front) => `${front}/${x}`));
    const runs = (x: Hung, level: Level): boolean =>
      x.call !== h.call &&
      isBefore(x.call, level.at) &&
      (!x.paths.length || this.routers.prefixes(x.on).some((front) => x.paths.some((path) => paths.some((to) => isBelow(to, `${front}/${path}`, x.before)))));
    return this.routers.levels(h.on, h.call).flatMap((level) => (byRouter.get(level.router) ?? []).filter((x) => runs(x, level)));
  }

  private caller(first: readonly Hung[], last: Hung): Fn | undefined {
    const handler = this.p.code.get(last.fn);
    if (!handler) return undefined;
    const { line, col } = this.p.place(last.call);
    const name = `${handler.name}$request:${line}:${col}`;
    const fn = new Fn(hex(fnIID(this.p.name, handler.file, name)), name, handler.file, handler.at, NO_TYPE);
    fn.isFramework = true;
    const b = new Builder();
    const objects = new Map<string, Value>();
    const object = (type: string): Value => {
      let v = objects.get(type);
      if (!v) objects.set(type, (v = new Value(type ? { cls: TypeClass.STRUCT_POINTER, name: type } : NO_TYPE)));
      return v;
    };
    for (const x of [...first, last]) {
      const code = this.p.code.get(x.fn);
      if (!code) continue;
      const site = new Site(this.p.place(x.call));
      site.callee = code.name;
      site.targets = [{ fn: code, name: code.name }];
      if (isMember(x.fn)) site.receiver = nothing();
      site.args = x.gives.map((type) => (type ? object(type) : nothing()));
      site.byFramework = true;
      b.add(site);
    }
    b.stop('return');
    fn.blocks = b.finish();
    handler.later.push(fn);
    return fn;
  }
}

function nothing(): Value {
  const v = new Value(NO_TYPE);
  v.kind = NodeKind.CONST;
  v.text = 'undefined';
  return v;
}

/** In one function the order of the calls counts. Of two functions nothing says
 *  which one the program calls first. */
export function isBefore(a: ts.Node, b: ts.Node): boolean {
  return codeAround(a) !== codeAround(b) || a.pos < b.pos;
}

/** `/admin/users/{}` is below `/admin`, `/admin/*` and `/{}`. A handler that is
 *  no middleware needs the whole path. */
function isBelow(path: string, front: string, isPart: boolean): boolean {
  const all = parts(path);
  for (const [i, x] of parts(front).entries()) {
    if (x.includes('*')) return true;
    const at = all[i];
    if (at === undefined) return false;
    if (at !== x && !isOpen(x) && !isOpen(at)) return false;
  }
  return isPart || all.length === parts(front).length;
}

const parts = (path: string): string[] => path.split('/').filter((x) => x !== '');
const isOpen = (part: string): boolean => /^:|[{}*]/.test(part);

function push<K, V>(to: Map<K, V[]>, key: K, value: V): void {
  const all = to.get(key);
  if (all) all.push(value);
  else to.set(key, [value]);
}
