// What the calls of methods can reach, and which functions end with an
// exception that carries data.
import ts from 'typescript';
import { Dispatch } from '../flowir/pb.js';
import { ERROR, Site, Value, type Block, type Fn, type OpenMethod } from './ir.js';
import { propertyName, type ClassInfo, type Project } from './project.js';

interface Found {
  /** the methods of classes, with the class of the object */
  classes: Array<{ fn: Fn; on: ClassInfo }>;
  /** an object of the program can have a function under this name */
  inObjects: boolean;
}

export class Calls {
  private readonly found = new Map<ts.Type, Map<string, Found>>();
  private readonly objects = new Map<string, ts.ObjectLiteralExpression[]>();
  private readonly instances = new Map<ClassInfo, ts.Type>();
  /** the names of properties that get a function by an assignment */
  private readonly assigned = new Set<string>();

  constructor(
    private readonly p: Project,
    private readonly fns: readonly Fn[],
  ) {
    for (const sf of p.files) this.findObjects(sf);
    for (const c of p.classes.values()) {
      const s = c.node.name ? p.checker.getSymbolAtLocation(c.node.name) : (c.node as unknown as { symbol?: ts.Symbol }).symbol;
      if (s && !isAbstract(c.node)) this.instances.set(c, p.models.declared.get(c) ?? p.checker.getDeclaredTypeOfSymbol(s));
    }
  }

  run(): void {
    for (const fn of this.fns) {
      for (const b of fn.blocks) {
        for (let i = 0; i < b.items.length; i++) {
          const x = b.items[i]!;
          if (x instanceof Site && x.open) i += this.resolve(x, x.open, b, i);
        }
      }
    }
    this.exceptions();
  }

  // ---- methods ----

  private findObjects(sf: ts.SourceFile): void {
    const visit = (n: ts.Node): void => {
      if (ts.isObjectLiteralExpression(n)) {
        for (const m of n.properties) {
          const name = !ts.isSpreadAssignment(m) && propertyName(m.name);
          if (!name || !this.canBeFunction(m)) continue;
          const all = this.objects.get(name);
          if (all) all.push(n);
          else this.objects.set(name, [n]);
        }
      } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)) {
        if (this.p.checker.getTypeAtLocation(n.right).getCallSignatures().length) this.assigned.add(n.left.name.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  private canBeFunction(m: ts.ObjectLiteralElementLike): boolean {
    if (ts.isMethodDeclaration(m) || ts.isAccessor(m)) return true;
    const t = this.p.checker.getTypeAtLocation(ts.isPropertyAssignment(m) ? m.initializer : m);
    return !!(t.flags & ts.TypeFlags.Any) || t.getCallSignatures().length > 0;
  }

  private find(on: ts.Type, name: string): Found {
    let byName = this.found.get(on);
    if (!byName) this.found.set(on, (byName = new Map()));
    let f = byName.get(name);
    if (!f) byName.set(name, (f = this.search(on, name)));
    return f;
  }

  private search(type: ts.Type, name: string): Found {
    const of = this.p.classOfType(type);
    const on = (of && this.p.models.declared.get(of)) ?? type;
    const classes: Found['classes'] = [];
    for (const [c, made] of this.instances) {
      const fn = this.p.methodOf(c, name);
      if (fn && this.fits(made, on, this.p.models.declared.has(c) ? undefined : c.node)) classes.push({ fn, on: c });
    }
    const literals = this.objects.get(name.replace(/^[gs]et /, '')) ?? [];
    const inObjects = this.assigned.has(name) || literals.some((n) => this.fits(this.p.checker.getTypeAtLocation(n), on, n));
    return { classes, inObjects };
  }

  /** Can an object with the type `made` stand where the code wants `on`? In
   *  JavaScript the types are not exact, so there the names must be enough. */
  private fits(made: ts.Type, on: ts.Type, at: ts.Node | undefined): boolean {
    const ch = this.p.checker;
    if (ch.isTypeAssignableTo(made, on)) return true;
    if (!at || !/\.[cm]?jsx?$/.test(at.getSourceFile().fileName)) return false;
    const wanted = ch.getPropertiesOfType(on).filter((s) => !(s.flags & ts.SymbolFlags.Optional));
    return wanted.length > 0 && wanted.every((s) => ch.getPropertyOfType(made, s.name));
  }

  /** Gives the call its targets; the number of steps and calls that this adds. */
  private resolve(site: Site, open: OpenMethod, b: Block, at: number): number {
    const { classes, inObjects } = this.find(open.on, open.name);
    site.open = undefined;
    if (open.isUnknown && !inObjects && classes.length === 0) {
      site.dispatch = Dispatch.STATIC;
      return 0;
    }
    const byValue = inObjects || classes.length === 0;
    if (!byValue || open.member.isConst) {
      site.targets = classes.map(({ fn, on }) => ({ fn, name: fn.name, receiver: on.name }));
      return 0;
    }
    if (classes.length === 0) {
      site.dispatch = Dispatch.FUNC_VALUE;
      site.value = open.member;
      site.receiver = undefined;
      // the object was argument 0: the other arguments move one place to the front
      const sent = site.remote;
      if (sent) site.remote = { ...sent, request: sent.request.filter((x) => x.at > 0).map((x) => ({ ...x, at: x.at - 1 })) };
      return 0;
    }
    site.targets = classes.map(({ fn, on }) => ({ fn, name: fn.name, receiver: on.name }));
    const other = new Site(site.at);
    other.dispatch = Dispatch.FUNC_VALUE;
    other.value = open.member;
    other.args = site.args;
    other.handler = site.handler;
    const both = site.result;
    if (!both) {
      b.items.splice(at + 1, 0, other);
      return 1;
    }
    site.result = new Value(both.type, both.at);
    other.result = new Value(both.type, both.at);
    b.items.splice(at + 1, 0, other, copyOf(site.result, both), copyOf(other.result, both));
    return 3;
  }

  // ---- exceptions ----

  /** A call of a function that throws data has the exception as its second
   *  result: it goes to the `catch` around the call or out of the caller. */
  private exceptions(): void {
    interface Use {
      site: Site;
      in: Fn;
      block: Block;
    }
    const uses = new Map<Fn, Use[]>();
    const byValue: Use[] = [];
    const isValue = new Set<Fn>();
    const work: Fn[] = [];
    for (const fn of this.fns) {
      for (const block of fn.blocks) {
        for (const x of block.items) {
          if (!(x instanceof Site)) {
            if (x.to === fn.error && !x.from.isConst) fn.throws = true;
            if (x.from.now.fn) isValue.add(x.from.now.fn);
            continue;
          }
          const use = { site: x, in: fn, block };
          if (x.dispatch === Dispatch.FUNC_VALUE) byValue.push(use);
          for (const a of [...x.args, x.value, x.receiver]) if (a?.now.fn) isValue.add(a.now.fn);
          for (const t of x.targets) {
            if (!t.fn) continue;
            const all = uses.get(t.fn);
            if (all) all.push(use);
            else uses.set(t.fn, [use]);
          }
        }
      }
      if (fn.throws) work.push(fn);
    }
    let valueThrows = false;
    const reach = (u: Use): void => {
      if (u.site.thrown || u.site.isAlone) return;
      const thrown = new Value(ERROR, u.site.at);
      u.site.thrown = thrown;
      const to = u.site.handler?.error ?? u.in.error;
      u.block.items.splice(u.block.items.indexOf(u.site) + 1, 0, copyOf(thrown, to));
      if (!u.site.handler && !u.in.throws) {
        u.in.throws = true;
        work.push(u.in);
      }
    };
    while (work.length) {
      const fn = work.pop()!;
      for (const u of uses.get(fn) ?? []) reach(u);
      if (!valueThrows && isValue.has(fn)) {
        valueThrows = true;
        for (const u of byValue) reach(u);
      }
    }
    // a library function can throw what it got
    for (const fn of this.fns) {
      for (const b of fn.blocks) {
        for (const x of [...b.items]) {
          if (x instanceof Site && x.handler && x.dispatch === Dispatch.STATIC && x.targets.length === 0) reach({ site: x, in: fn, block: b });
        }
      }
    }
  }
}

function copyOf(from: Value, to: Value) {
  return { op: 0, from, to };
}

function isAbstract(c: ts.ClassLikeDeclaration): boolean {
  return ts.canHaveModifiers(c) && !!ts.getModifiers(c)?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword);
}
