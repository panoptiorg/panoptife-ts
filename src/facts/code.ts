// The base of the walk over a function: values, variables, constants, texts.
import ts from 'typescript';
import { DeriveHow, NodeKind, Op, TypeClass } from '../flowir/pb.js';
import {
  Builder,
  capture,
  CONTENT,
  field,
  FUNCTION,
  ITEMS,
  NO_TYPE,
  NUMBER,
  Site,
  TEXT,
  Value,
  YES_NO,
  type Block,
  type Fn,
  type Part,
  type Place,
  type TypeFact,
  type Variable,
} from './ir.js';
import { bare, functionIn, isFunctionNode, isMember, type CodeNode, type Project } from './project.js';

/** So many arguments of a call go into the list of a rest parameter. */
export const REST = 8;

export type TextPart = { text: string } | { value: Value };

/** Makes the functions that the code does not have: a method that keeps its
 *  object, a library function as a value. */
export interface Extra {
  bound(method: Fn, receiver: TypeFact): Fn;
  /** `like`: the code that names the function. A route can end in it. */
  library(name: string, s: ts.Signature | undefined, receiver: TypeFact | undefined, like: { file: string; at: Place }): Fn;
  /** What a library does later with the object that stays under the name. */
  again(does: Fn, name: string, type: TypeFact, file: string, at: Place): Fn;
  /** a function that keeps another function and its first `count` arguments */
  partial(count: number): Fn;
  /** a function that keeps a place and puts its argument there */
  setter(): Fn;
}

export abstract class Code {
  readonly b = new Builder();
  private readonly constants = new Map<string, Value>();
  private readonly globals = new Map<string, Value>();
  private readonly cells = new Map<Variable, Value>();

  constructor(
    readonly p: Project,
    readonly fn: Fn,
    readonly node: CodeNode,
    readonly extra: Extra,
  ) {}

  // ---- values ----

  value(type: TypeFact, at?: ts.Node): Value {
    return new Value(type, at && this.p.place(at));
  }

  valueOf(at: ts.Node): Value {
    return this.value(this.p.types.at(at), at);
  }

  constant(text: string, type: TypeFact = TEXT): Value {
    const key = `${type.cls} ${text}`;
    let v = this.constants.get(key);
    if (!v) {
      v = new Value(type);
      v.kind = NodeKind.CONST;
      v.text = text;
      this.constants.set(key, v);
    }
    return v;
  }

  nothing(): Value {
    return this.constant('undefined', NO_TYPE);
  }

  /** The constant that the code gives the expression. A type can say it too,
   *  after a test (`if (x === 'asc')`) or with a cast (`x as 'asc'`). This does
   *  not count: the value came from another place. */
  constantAt(n: ts.Node): Value | undefined {
    const c = this.constantOf(this.p.checker.getTypeAtLocation(n));
    return c && this.p.types.written.constant(n) ? c : undefined;
  }

  constantOf(t: ts.Type): Value | undefined {
    if (t.isStringLiteral()) return this.constant(t.value);
    if (t.isNumberLiteral()) return this.constant(String(t.value), NUMBER);
    if (t.flags & ts.TypeFlags.BooleanLiteral) return this.constant(this.p.checker.typeToString(t), YES_NO);
    return undefined;
  }

  load(from: Value, part: Part, type: TypeFact, at?: ts.Node, declared?: readonly string[]): Value {
    const to = this.value(type, at);
    this.b.add({ op: Op.LOAD, from, to, part, at: at && this.p.place(at), declared });
    return to;
  }

  store(value: Value, to: Value, part: Part, at?: ts.Node, declared?: readonly string[]): void {
    this.b.add({ op: Op.STORE, from: value, to, part, at: at && this.p.place(at), declared });
  }

  derive(from: Value, how: number, type: TypeFact, at?: ts.Node): Value {
    const to = this.value(type, at);
    if (!from.isConst) this.b.add({ op: Op.DERIVE, from, to, how });
    return to;
  }

  /** The value of an expression that goes one of several ways. Each way starts
   *  its own block. */
  either(type: TypeFact, ways: ReadonlyArray<() => Value | undefined>): Value {
    const after = this.b.newBlock();
    const found: Array<{ from: Block; value: Value }> = [];
    for (const way of ways) {
      const value = way();
      if (!this.b.block.open) continue;
      if (value) found.push({ from: this.b.block, value });
      this.b.jump(after);
    }
    this.b.enter(after);
    if (found.length === 0) return this.nothing();
    return this.b.meet(type, found, after);
  }

  // ---- functions as values ----

  functionValue(fn: Fn, at?: ts.Node): Value {
    const v = this.value(FUNCTION, at);
    v.kind = NodeKind.FUNC_REF;
    v.fn = fn;
    fn.captures.forEach((c, i) => this.b.add({ op: Op.STORE, from: this.cell(c), to: v, part: capture(i) }));
    return v;
  }

  /** A function that keeps one object: `obj.method` without a call. */
  keeping(fn: Fn, object: Value, at?: ts.Node): Value {
    const v = this.value(FUNCTION, at);
    v.kind = NodeKind.FUNC_REF;
    v.fn = fn;
    this.b.add({ op: Op.STORE, from: object, to: v, part: capture(0) });
    return v;
  }

  // ---- variables ----

  /** The place that holds a variable which more than one function uses. */
  private cell(v: Variable): Value {
    if (v.global) return this.global(v.global, { cls: TypeClass.POINTER, name: v.type().name });
    if (v.owner !== this.node) return this.fn.captured[this.fn.captures.indexOf(v)] ?? this.lost(v);
    let c = this.cells.get(v);
    if (!c) {
      c = new Value({ cls: TypeClass.POINTER, name: v.type().name });
      this.cells.set(v, c);
    }
    return c;
  }

  /** A variable that is not in reach: the code around it is not known. */
  private lost(v: Variable): Value {
    return new Value({ cls: TypeClass.POINTER, name: v.type().name });
  }

  /** The object with the exports of a CommonJS file. */
  exportsOf(sf: ts.SourceFile, at?: ts.Node): Value {
    return this.load(this.exportsPlace(sf), CONTENT, { cls: TypeClass.STRUCT_POINTER, name: 'object' }, at);
  }

  exportsPlace(sf: ts.SourceFile): Value {
    return this.global(`${this.p.pathOf(sf)}:exports`, { cls: TypeClass.POINTER, name: '' });
  }

  global(symbol: string, type: TypeFact): Value {
    let g = this.globals.get(symbol);
    if (!g) {
      g = new Value(type);
      g.kind = NodeKind.GLOBAL;
      g.symbol = symbol;
      this.globals.set(symbol, g);
    }
    return g;
  }

  readVariable(v: Variable, at?: ts.Node): Value {
    if (v.owner === this.node && !v.changedInside) {
      const value = this.b.read(v);
      if (value) return value;
      if (!v.shared) return this.nothing();
    }
    const type = at ? this.p.types.at(at) : v.type();
    return this.load(this.cell(v), CONTENT, type, at);
  }

  writeVariable(v: Variable, value: Value): void {
    if (v.owner === this.node) this.b.write(v, value);
    if (v.owner !== this.node || v.shared) this.store(value, this.cell(v), CONTENT);
  }

  /** The object of the function, or of the function around it. */
  thisValue(owner: CodeNode | undefined): Value {
    if (!owner) return this.nothing();
    if (owner === this.node) return this.receiver();
    return this.readVariable(this.p.thisVariable(owner));
  }

  // ---- texts ----

  /** The text that a value becomes in a template or next to `+`. */
  asText(v: Value, at: ts.Node): Value {
    const c = v.type.cls;
    if (c === TypeClass.COLLECTION) return this.load(v, ITEMS, TEXT, at);
    if (c === TypeClass.ERROR || this.isError(at)) {
      return this.load(v, field('message'), TEXT, at, ['Error']);
    }
    if (c === TypeClass.STRUCT_POINTER || c === TypeClass.INTERFACE) {
      const print = this.printer(v, at);
      if (print) return print;
    }
    return v;
  }

  protected abstract printer(v: Value, at: ts.Node): Value | undefined;
  /** The object of this function. */
  protected abstract receiver(): Value;

  private isError(n: ts.Node): boolean {
    let t: ts.Type | undefined = this.p.checker.getTypeAtLocation(n);
    for (let i = 0; t && i < 8; i++) {
      const s: ts.Symbol | undefined = t.getSymbol();
      if (s?.name === 'Error' && !s.declarations?.some((d) => this.p.isOwn(d))) return true;
      t = t.isClassOrInterface() ? this.p.checker.getBaseTypes(t)[0] : undefined;
    }
    return false;
  }

  build(parts: readonly TextPart[], at: ts.Node): Value {
    const texts = parts.map((p) => ('text' in p ? p.text : p.value.isConst ? p.value.text! : undefined));
    if (texts.every((t) => t !== undefined)) return this.constant(texts.join(''));
    const to = this.value(TEXT, at);
    let before = '';
    let part = 0;
    parts.forEach((p, i) => {
      if (texts[i] !== undefined) before += texts[i];
      else {
        const from = (p as { value: Value }).value;
        part++;
        this.b.add({ op: Op.DERIVE, from, to, how: DeriveHow.CONCAT, text: { part, before, exact: part === 1 } });
      }
    });
    return to;
  }

  // ---- symbols ----

  /** The types that declare a property. */
  declared(s: ts.Symbol | undefined): string[] | undefined {
    if (!s) return undefined;
    const out: string[] = [];
    for (const d of s.declarations ?? []) {
      const p = d.parent;
      if (!p || this.p.isRead(d)) continue;
      if (ts.isInterfaceDeclaration(p) || ts.isClassLike(p)) {
        const owner = this.p.checker.getSymbolAtLocation(p.name ?? p);
        if (owner) out.push(this.p.types.nameOf(owner));
      } else if (ts.isTypeLiteralNode(p) && ts.isTypeAliasDeclaration(p.parent)) {
        const owner = this.p.checker.getSymbolAtLocation(p.parent.name);
        if (owner) out.push(this.p.types.nameOf(owner));
      }
    }
    return out.length ? [...new Set(out)] : undefined;
  }

  /** The types that have the property: by its declaration, or by the way in
   *  which the code reaches the object. */
  protected ownersOf(s: ts.Symbol | undefined, at: ts.Node): string[] | undefined {
    const declared = this.declared(s);
    if (declared || s) return declared;
    const owner = this.p.library.ownerOf(at);
    return owner === undefined ? undefined : [owner];
  }

  /** The code of the function that a declaration names. */
  codeOf(d: ts.Node | undefined): Fn | undefined {
    if (!d) return undefined;
    const n = ts.isPropertyAssignment(d) ? bare(d.initializer) : ts.isExpression(d) && !isFunctionNode(d) ? this.p.commonJs.function(d) : (functionIn(d) ?? d);
    if (!n) return undefined;
    return isFunctionNode(n) ? this.p.code.get(n) : undefined;
  }

  /** The declaration with the code: an overload has none. */
  withCode(s: ts.Symbol): ts.Node | undefined {
    const all = s.declarations ?? [];
    return all.find((d) => (d as ts.FunctionDeclaration).body !== undefined) ?? s.valueDeclaration ?? all[0];
  }

  newSite(at: ts.Node, builtin = false): Site {
    const site = new Site(this.p.place(at), builtin);
    site.byFramework = this.fn.isFramework;
    return site;
  }

  get isMethod(): boolean {
    return isMember(this.node);
  }
}
