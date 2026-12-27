// The body of a function: its parameters, its statements, its ways out.
import ts from 'typescript';
import { DeriveHow, NodeKind, Op, TypeClass } from '../flowir/pb.js';
import { REST } from './code.js';
import { Expressions } from './expressions.js';
import { CONTENT, ERROR, field, item, ITEMS, KEYS, LIST, NO_TYPE, TEXT, YES_NO, type Block, type Handler, type TypeFact, type Value } from './ir.js';
import { fieldMethod, isFunctionNode, isStatic, makerNode, propertyName, type FunctionNode } from './project.js';

const K = ts.SyntaxKind;

/** Something that a `break`, a `continue` or a `return` leaves. */
interface Way {
  label?: string;
  /** only a `break` with the label leaves it */
  named?: boolean;
  break?: Block;
  continue?: Block;
  /** the code of a `finally`: it runs on each way out */
  last?: { code: ts.Block; handler: Handler };
}

export class FunctionCode extends Expressions {
  private readonly ways: Way[] = [];
  /** a generator gives this list */
  private given?: Value;

  run(): void {
    this.start();
    const n = this.node;
    if (ts.isSourceFile(n) && this.p.commonJs.isModule(n)) this.store(this.value({ cls: TypeClass.STRUCT_POINTER, name: 'object' }, n), this.exportsPlace(n), CONTENT);
    if (ts.isSourceFile(n)) this.statements(n.statements);
    else if (ts.isClassLike(n)) this.plainConstructor(n);
    else if (ts.isBlock(n.body!)) this.statements(n.body.statements);
    else this.leave(this.expr(n.body as ts.Expression));
    if (this.b.block.open) this.leave(undefined);
    this.fn.blocks = this.b.finish();
  }

  // ---- the start ----

  private start(): void {
    const n = this.node;
    const declared = isFunctionNode(n) ? n.parameters.filter((p) => p.name.getText() !== 'this') : [];
    const first: Array<() => void> = [];
    for (const p of declared) {
      if (p.dotDotDotToken) {
        const list = this.value(LIST, p);
        for (let i = 0; i < REST; i++) {
          const v = this.param(NO_TYPE, p);
          first.push(() => this.store(v, list, item(i)));
        }
        first.push(() => this.bind(p.name, list));
      } else {
        const v = this.param(this.p.types.at(p), p.name);
        first.push(() => this.bind(p.name, p.initializer ? this.orDefault(v, p.initializer) : v));
      }
    }
    const open = ts.isClassLike(n) || this.p.usesArguments.has(n);
    while (open && this.fn.params.length < REST) this.param(NO_TYPE, n);
    for (const [i, c] of this.fn.captures.entries()) {
      const v = this.value({ cls: TypeClass.POINTER, name: c.type().name });
      v.kind = NodeKind.PARAM;
      v.index = this.fn.params.length + i;
      this.fn.captured.push(v);
    }
    if (this.isMethod) this.receiver();
    const self = this.p.thisVariable(n);
    if (self.shared) this.writeVariable(self, this.receiver());
    if (isFunctionNode(n) && n.asteriskToken) this.given = this.value(LIST, n);
    for (const f of first) f();
    if (ts.isConstructorDeclaration(n) && !extendsOther(n.parent)) this.fieldsStart(n.parent);
  }

  private param(type: TypeFact, at: ts.Node): Value {
    const v = this.value(type, at);
    v.kind = NodeKind.PARAM;
    v.index = this.fn.params.length;
    this.fn.params.push(v);
    return v;
  }

  protected receiver(): Value {
    const kept = this.p.objectKeptBy(this.node);
    if (kept) return this.readVariable(kept);
    if (!this.fn.receiver) {
      const v = this.value(this.p.types.ofThis(this.node), this.node);
      v.kind = NodeKind.RECEIVER;
      this.fn.receiver = v;
    }
    return this.fn.receiver;
  }

  /** A class without a constructor hands its arguments to the class above. */
  private plainConstructor(c: ts.ClassLikeDeclaration): void {
    const info = this.p.classes.get(c)!;
    if (info.base) {
      this.callOwn(info.base.maker, this.receiver(), this.fn.params, c);
    } else if (info.outside) {
      const sig = this.p.checker.getTypeAtLocation(info.outside).getConstructSignatures()[0];
      this.libraryBase(info.outside, sig, this.fn.params, c);
    }
    this.fieldsStart(c);
  }

  /** A library calls the methods that its class or interface knows, for example
   *  `_write` of a stream. It finds them as fields of the object. */
  private methodsForLibrary(c: ts.ClassLikeDeclaration): void {
    const info = this.p.classes.get(c)!;
    const known = this.p.libraryTypes(info);
    if (known.length === 0) return;
    const self = this.receiver();
    for (const [name, fn] of info.methods) {
      if (!known.some((t) => t.getProperty(name))) continue;
      this.store(this.keeping(this.extra.bound(fn, self.type), self, c), self, field(name), c);
    }
  }

  protected fieldsStart(c: ts.ClassLikeDeclaration): void {
    const self = this.receiver();
    const maker = makerNode(c);
    if (ts.isConstructorDeclaration(maker)) {
      // constructor(private readonly db: Db)
      for (const p of maker.parameters) {
        if (!ts.isParameterPropertyDeclaration(p, maker) || !ts.isIdentifier(p.name)) continue;
        this.store(this.expr(p.name), self, field(p.name.text), p.name);
      }
    }
    this.methodsForLibrary(c);
    for (const m of c.members) {
      if (!ts.isPropertyDeclaration(m) || isStatic(m) || !m.initializer || fieldMethod(m)) continue;
      const value = this.expr(m.initializer);
      const name = propertyName(m.name);
      if (name !== undefined) this.store(value, self, field(name), m.name);
    }
  }

  protected classStart(c: ts.ClassLikeDeclaration): void {
    const decorators = (n: ts.Node): void => {
      if (ts.canHaveDecorators(n)) for (const d of ts.getDecorators(n) ?? []) this.expr(d.expression);
    };
    decorators(c);
    for (const m of c.members) {
      decorators(m);
      if (ts.isPropertyDeclaration(m) && isStatic(m) && m.initializer) {
        this.store(this.expr(m.initializer), this.staticField(m), CONTENT, m.name);
      } else if (ts.isClassStaticBlockDeclaration(m)) this.statements(m.body.statements);
    }
  }

  // ---- the ways out ----

  protected leave(value: Value | undefined): void {
    const all = [...this.ways];
    this.runLast(0);
    this.ways.splice(0, this.ways.length, ...all);
    const out = this.given ?? value;
    if (out && !(out.isConst && out.text === 'undefined')) this.b.copy(out, this.fn.result);
    this.b.block.returns = out;
    this.b.stop('return');
  }

  raise(error: Value): void {
    this.b.copy(error, this.b.block.handler?.error ?? this.fn.error);
    this.b.stop('throw');
  }

  protected give(e: ts.YieldExpression): Value {
    if (e.expression && this.given) {
      const value = this.expr(e.expression);
      this.store(e.asteriskToken ? this.itemOf(value, e.expression) : value, this.given, ITEMS, e);
    }
    return this.valueOf(e);
  }

  /** Runs the `finally` blocks that stand between here and the depth `to`. */
  private runLast(to: number): void {
    for (let i = this.ways.length - 1; i >= to; i--) {
      const { last } = this.ways[i]!;
      this.ways.length = i;
      if (last) this.b.outside(last.handler.outer, () => this.inOwnBlock(last.code));
    }
  }

  private inOwnBlock(code: ts.Block): void {
    const b = this.b.newBlock();
    this.b.jump(b);
    this.b.enter(b);
    this.statements(code.statements);
  }

  private exit(kind: 'break' | 'continue', label: string | undefined): void {
    for (let i = this.ways.length - 1; i >= 0; i--) {
      const w = this.ways[i]!;
      const to = w[kind];
      if (!to || (label === undefined ? w.named : w.label !== label)) continue;
      const all = [...this.ways];
      this.runLast(i + 1);
      this.ways.splice(0, this.ways.length, ...all);
      this.b.jump(to);
      break;
    }
    this.b.stop();
  }

  // ---- statements ----

  private statements(list: readonly ts.Statement[]): void {
    for (const s of list) if (ts.isFunctionDeclaration(s)) this.declare(s);
    for (const s of list) this.statement(s);
  }

  /** The code can call a function before the line that declares it. */
  private declare(d: ts.FunctionDeclaration): void {
    const fn = this.p.code.get(d);
    const s = d.name && this.p.symbolAt(d.name);
    const v = s && this.p.variableOf(s);
    if (fn && v && !this.fixed(s)) this.writeVariable(v, this.functionValue(fn, d));
  }

  private statement(s: ts.Statement, label?: string): void {
    switch (s.kind) {
      case K.VariableStatement:
        return this.declarations((s as ts.VariableStatement).declarationList);
      case K.ExpressionStatement:
        this.expr((s as ts.ExpressionStatement).expression);
        return;
      case K.Block:
        return this.statements((s as ts.Block).statements);
      case K.IfStatement:
        return this.condition(s as ts.IfStatement);
      case K.ForStatement:
        return this.forLoop(s as ts.ForStatement, label);
      case K.ForOfStatement:
      case K.ForInStatement:
        return this.forEach(s as ts.ForOfStatement | ts.ForInStatement, label);
      case K.WhileStatement:
        return this.whileLoop(s as ts.WhileStatement, label);
      case K.DoStatement:
        return this.doLoop(s as ts.DoStatement, label);
      case K.SwitchStatement:
        return this.choice(s as ts.SwitchStatement);
      case K.ReturnStatement: {
        const e = (s as ts.ReturnStatement).expression;
        return this.leave(e && this.expr(e));
      }
      case K.ThrowStatement:
        return this.raise(this.expr((s as ts.ThrowStatement).expression));
      case K.TryStatement:
        return this.attempt(s as ts.TryStatement);
      case K.BreakStatement:
        return this.exit('break', (s as ts.BreakStatement).label?.text);
      case K.ContinueStatement:
        return this.exit('continue', (s as ts.ContinueStatement).label?.text);
      case K.LabeledStatement:
        return this.labeled(s as ts.LabeledStatement);
      case K.ClassDeclaration:
        return this.classStart(s as ts.ClassDeclaration);
      case K.ExportAssignment: {
        const value = this.expr((s as ts.ExportAssignment).expression);
        return this.store(value, this.defaultOf(s.getSourceFile()), CONTENT);
      }
      case K.ModuleDeclaration: {
        const body = (s as ts.ModuleDeclaration).body;
        if (body && ts.isModuleBlock(body)) this.statements(body.statements);
        return;
      }
      default:
        return;
    }
  }

  private declarations(list: ts.VariableDeclarationList): void {
    for (const d of list.declarations) {
      if (d.initializer) this.bind(d.name, this.expr(d.initializer));
      else if (ts.isIdentifier(d.name) && list.flags & ts.NodeFlags.BlockScoped) {
        const s = this.p.symbolAt(d.name);
        const v = s && this.p.variableOf(s);
        if (v) this.b.write(v, this.nothing());
      }
    }
  }

  private condition(s: ts.IfStatement): void {
    const yes = this.b.newBlock();
    const no = this.b.newBlock();
    const after = this.b.newBlock();
    this.when(s.expression, yes, no);
    this.b.enter(yes);
    this.statement(s.thenStatement);
    this.b.jump(after);
    this.b.enter(no);
    if (s.elseStatement) this.statement(s.elseStatement);
    this.b.jump(after);
    this.b.enter(after);
  }

  private labeled(s: ts.LabeledStatement): void {
    const label = s.label.text;
    if (ts.isIterationStatement(s.statement, false)) return this.statement(s.statement, label);
    const after = this.b.newBlock();
    this.inside({ label, named: true, break: after }, () => this.statement(s.statement));
    this.b.jump(after);
    this.b.enter(after);
  }

  private inside(way: Way, f: () => void): void {
    this.ways.push(way);
    f();
    this.ways.pop();
  }

  /** The body of a loop, and what runs after each round. */
  private round(body: Block, s: ts.IterationStatement, label: string | undefined, after: Block, end: () => void): void {
    const next = this.b.newBlock();
    this.b.enter(body);
    this.inside({ label, break: after, continue: next }, () => this.statement(s.statement));
    this.b.jump(next);
    this.b.enter(next);
    end();
  }

  private forLoop(s: ts.ForStatement, label?: string): void {
    const i = s.initializer;
    if (i) {
      if (ts.isVariableDeclarationList(i)) this.declarations(i);
      else this.expr(i);
    }
    this.loop(s, label, (body, after) => (s.condition ? this.when(s.condition, body, after) : this.b.jump(body)), () => {
      if (s.incrementor) this.expr(s.incrementor);
    });
  }

  private whileLoop(s: ts.WhileStatement, label?: string): void {
    this.loop(s, label, (body, after) => this.when(s.expression, body, after), () => {});
  }

  private loop(s: ts.IterationStatement, label: string | undefined, test: (body: Block, after: Block) => void, end: () => void): void {
    const head = this.b.newBlock();
    const body = this.b.newBlock();
    const after = this.b.newBlock();
    this.b.jump(head);
    this.b.enterLoop(head);
    test(body, after);
    this.round(body, s, label, after, end);
    this.b.jump(head);
    this.b.seal(head);
    this.b.enter(after);
  }

  private doLoop(s: ts.DoStatement, label?: string): void {
    const body = this.b.newBlock();
    const next = this.b.newBlock();
    const after = this.b.newBlock();
    this.b.jump(body);
    this.b.enterLoop(body);
    this.inside({ label, break: after, continue: next }, () => this.statement(s.statement));
    this.b.jump(next);
    this.b.enter(next);
    this.when(s.expression, body, after);
    this.b.seal(body);
    this.b.enter(after);
  }

  private forEach(s: ts.ForOfStatement | ts.ForInStatement, label?: string): void {
    const from = this.expr(s.expression);
    this.loop(
      s,
      label,
      (body, after) => {
        this.b.fork(body, after);
        this.b.enter(body);
        const value = ts.isForInStatement(s) ? this.load(from, KEYS, TEXT, s.expression) : this.itemOf(from, s.expression);
        const i = s.initializer;
        if (ts.isVariableDeclarationList(i)) this.bind(i.declarations[0]!.name, value);
        else this.assign(i, value);
      },
      () => {},
    );
  }

  private choice(s: ts.SwitchStatement): void {
    const after = this.b.newBlock();
    const clauses = s.caseBlock.clauses;
    const bodies = clauses.map(() => this.b.newBlock());
    const isTrue = s.expression.kind === K.TrueKeyword;
    const value = this.expr(s.expression);
    let other = after;
    clauses.forEach((c, i) => {
      if (ts.isDefaultClause(c)) {
        other = bodies[i]!;
        return;
      }
      const next = this.b.newBlock();
      if (isTrue) this.when(c.expression, bodies[i]!, next);
      else {
        const test = this.value(YES_NO, c.expression);
        const said = this.tests.equal(s.expression, c.expression, true);
        for (const v of [value, this.expr(c.expression)]) {
          if (!v.isConst) this.b.add({ op: Op.DERIVE, from: v, to: test, how: DeriveHow.COMPARE });
        }
        if (said && !said.type) test.tells = { constant: value, when: true };
        this.split(test, said, bodies[i]!, next);
      }
      this.b.enter(next);
    });
    this.b.jump(other);
    this.inside({ break: after }, () => {
      clauses.forEach((c, i) => {
        this.b.jump(bodies[i]!);
        this.b.enter(bodies[i]!);
        this.statements(c.statements);
      });
    });
    this.b.jump(after);
    this.b.enter(after);
  }

  private attempt(s: ts.TryStatement): void {
    const after = this.b.newBlock();
    const last = s.finallyBlock;
    if (!last) {
      this.tryCatch(s, after);
    } else {
      const handler = this.b.openTry(this.value(ERROR, last));
      const end = this.b.newBlock();
      this.inside({ last: { code: last, handler } }, () => this.tryCatch(s, end));
      this.b.closeTry(handler);
      this.b.enter(end);
      this.inOwnBlock(last);
      this.b.jump(after);
      this.b.enter(handler.block);
      this.statements(last.statements);
      this.raise(handler.error);
    }
    this.b.enter(after);
  }

  /** The code of a `try` with its `catch`: goes on in `after`. */
  private tryCatch(s: ts.TryStatement, after: Block): void {
    const c = s.catchClause;
    if (!c) {
      this.statements(s.tryBlock.statements);
      this.b.jump(after);
      return;
    }
    const error = this.value(ERROR, c.variableDeclaration ?? c);
    const h = this.b.openTry(error);
    this.statements(s.tryBlock.statements);
    this.b.closeTry(h);
    this.b.jump(after);
    this.b.enter(h.block);
    if (c.variableDeclaration) this.bind(c.variableDeclaration.name, error);
    this.statements(c.block.statements);
    this.b.jump(after);
  }
}

function extendsOther(c: ts.ClassLikeDeclaration): boolean {
  return !!c.heritageClauses?.some((h) => h.token === K.ExtendsKeyword);
}

export type { FunctionNode };
