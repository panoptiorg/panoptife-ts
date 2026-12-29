// Expressions: what each one reads, makes and calls.
import ts from 'typescript';
import { DeriveHow, Dispatch, NodeKind, Op, TypeClass } from '../flowir/pb.js';
import { REST, type TextPart } from './code.js';
import type { Model } from './models.js';
import { Pages } from './pages.js';
import {
  ANY_PART,
  CONTENT,
  ERROR,
  field,
  FUNCTION,
  item,
  ITEMS,
  LIST,
  NO_TYPE,
  NUMBER,
  OBJECT,
  PARTS,
  TEXT,
  YES_NO,
  type Block,
  type Fn,
  type Part,
  type Site,
  type TypeFact,
  type Value,
  type Place,
} from './ir.js';
import { answerName, bodyName } from './pages-sent.js';
import { initialFunction } from './commonjs.js';
import { bare, fieldMethod, isFunctionNode, isNamed, isStatic, propertyName, thisOwner, type ClassInfo, type FunctionNode } from './project.js';
import { Tests, type Said } from './tests.js';
import { isPlain, isScalar } from './types.js';

const K = ts.SyntaxKind;
type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type Args = readonly ts.Expression[] | undefined;

/** React Router: the entry in the same file whose data the function gives. */
const LOADED: Record<string, string> = { useLoaderData: 'loader', useActionData: 'action' };

/** SvelteKit: gives the data of the layouts above. The function is in the event
 *  that `kit.ts` writes for each page. */
const PARENT = /^@sveltejs\/kit\.\w*Event\.parent$/;

/** The methods of texts, lists and the other objects of the language. */
const BUILTIN = new Set([Array, String, Map, Set, Promise, RegExp, Date, Number, Function, Object, URLSearchParams].flatMap((c) => Object.getOwnPropertyNames(c.prototype)));

const COMPARISONS = new Set([
  K.EqualsEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken,
  K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.InKeyword, K.InstanceOfKeyword,
]);
const LOGIC = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
/** `x ||= y` is `x = x || y`. */
const LOGIC_OF = new Map([
  [K.AmpersandAmpersandEqualsToken, K.AmpersandAmpersandToken],
  [K.BarBarEqualsToken, K.BarBarToken],
  [K.QuestionQuestionEqualsToken, K.QuestionQuestionToken],
]);

const PROCESS = /^(node:)?process(\.default|\.process)?$/;

/** All programs of a project use the object `process`. Its parts have nothing to
 *  do with each other: what a logger writes to `process.stdout` is not in
 *  `process.argv`. So each part that the code names is a variable of its own. */
function partOfProcess(at: ts.Node): string {
  const { parent } = at;
  return ts.isPropertyAccessExpression(parent) && parent.expression === at ? `process.${parent.name.text}` : 'process';
}

export abstract class Expressions extends Pages {
  protected readonly tests = new Tests(this.p);

  expr(e0: ts.Expression): Value {
    const e = bare(e0);
    switch (e.kind) {
      case K.Identifier:
        return this.name(e as ts.Identifier);
      case K.ThisKeyword:
        return this.thisValue(thisOwner(e));
      case K.StringLiteral:
      case K.NoSubstitutionTemplateLiteral:
        return this.constant((e as ts.StringLiteral).text);
      case K.NumericLiteral:
      case K.BigIntLiteral:
        return this.constant((e as ts.NumericLiteral).text, NUMBER);
      case K.TrueKeyword:
        return this.constant('true', YES_NO);
      case K.FalseKeyword:
        return this.constant('false', YES_NO);
      case K.NullKeyword:
        return this.nothing();
      case K.RegularExpressionLiteral:
        return this.constant((e as ts.RegularExpressionLiteral).text, this.p.types.at(e));
      case K.TemplateExpression:
        return this.template(e as ts.TemplateExpression);
      case K.TaggedTemplateExpression:
        return this.tagged(e as ts.TaggedTemplateExpression);
      case K.PropertyAccessExpression:
      case K.ElementAccessExpression:
        return this.access(e as Access);
      case K.CallExpression:
        return this.told(e, this.call(e as ts.CallExpression));
      case K.NewExpression:
        return this.make(e as ts.NewExpression);
      case K.BinaryExpression:
        return this.told(e, this.binary(e as ts.BinaryExpression));
      case K.PrefixUnaryExpression:
      case K.PostfixUnaryExpression:
        return this.unary(e as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression);
      case K.ConditionalExpression:
        return this.conditional(e as ts.ConditionalExpression);
      case K.ObjectLiteralExpression:
        return this.object(e as ts.ObjectLiteralExpression);
      case K.ArrayLiteralExpression:
        return this.list((e as ts.ArrayLiteralExpression).elements, e);
      case K.ArrowFunction:
      case K.FunctionExpression: {
        const fn = this.p.code.get(e as ts.ArrowFunction);
        return fn ? this.functionValue(fn, e) : this.nothing();
      }
      case K.ClassExpression:
        this.classStart(e as ts.ClassExpression);
        return this.functionValue(this.p.classes.get(e as ts.ClassExpression)!.maker, e);
      case K.AwaitExpression:
        return this.expr((e as ts.AwaitExpression).expression);
      case K.YieldExpression:
        return this.give(e as ts.YieldExpression);
      case K.TypeOfExpression:
        this.expr((e as ts.TypeOfExpression).expression);
        return this.value(TEXT, e);
      case K.VoidExpression:
        this.expr((e as ts.VoidExpression).expression);
        return this.nothing();
      case K.DeleteExpression:
        return this.remove((e as ts.DeleteExpression).expression);
      case K.JsxElement:
      case K.JsxSelfClosingElement:
      case K.JsxFragment:
        return this.element(e as ts.JsxElement);
      case K.MetaProperty:
        return this.global(e.getText(), this.p.types.at(e));
      default:
        return this.nothing();
    }
  }

  /** Runs the code of a class that does not wait for an object: its static fields. */
  protected abstract classStart(c: ts.ClassLikeDeclaration): void;
  /** `yield` */
  protected abstract give(e: ts.YieldExpression): Value;
  /** The first lines of a constructor: the fields that have a value in the class. */
  protected abstract fieldsStart(c: ts.ClassLikeDeclaration): void;
  abstract raise(error: Value): void;

  // ---- names ----

  private name(e: ts.Identifier): Value {
    const c = this.constantAt(e);
    if (c) return c;
    if (e.text === 'undefined') return this.nothing();
    if (e.text === 'arguments') return this.allArguments(e);
    const file = this.p.commonJs.fileAt(e);
    if (file) return this.exportsOf(file, e);
    const s = this.p.symbolAt(e);
    return s ? this.symbolValue(s, e) : this.global(e.text === 'process' ? partOfProcess(e) : e.text, NO_TYPE);
  }

  private allArguments(e: ts.Identifier): Value {
    const list = this.value(LIST, e);
    this.fn.params.forEach((v, i) => this.store(v, list, item(i)));
    return list;
  }

  /** A function that needs no variable of a function around it. */
  protected fixed(s: ts.Symbol): Fn | undefined {
    const fn = this.codeOf(this.withCode(s)) ?? this.codeOf(initialFunction(s.valueDeclaration));
    if (!fn || fn.captures.length > 0) return undefined;
    return this.p.variableOf(s)?.changes ? undefined : fn;
  }

  private symbolValue(s: ts.Symbol, at: ts.Node): Value {
    const fn = this.fixed(s);
    if (fn) return this.functionValue(fn, at);
    const c = this.p.classOf(s);
    if (c) return this.functionValue(c.maker, at);
    const v = this.p.variableOf(s);
    const d = s.valueDeclaration ?? s.declarations?.[0];
    // `const total = $derived(a + b)`: each use computes it again
    if (v) return isDerived(d) ? this.callValue(this.readVariable(v), [], at) : this.readVariable(v, at);
    // an import from a package that is not installed
    if (!d) {
      const name = this.p.library.variable(at) ?? s.name;
      return this.global(PROCESS.test(name) ? partOfProcess(at) : name, NO_TYPE);
    }
    if (this.p.isOwn(d)) {
      const file = this.p.commonJs.fileOf(s);
      if (file) return this.exportsOf(file, at);
      if (this.p.commonJs.isPart(d)) return this.load(this.exportsOf(d.getSourceFile()), field(s.name), this.p.types.at(at), at);
      if (ts.isExportAssignment(d)) return this.load(this.defaultOf(d.getSourceFile()), CONTENT, this.p.types.at(at), at);
      return this.valueOf(at);
    }
    const name = this.p.types.names.of(d);
    const inPackage = this.p.models.variable(name);
    if (inPackage) return this.readVariable(inPackage, at);
    const type = this.p.checker.getTypeOfSymbolAtLocation(s, at);
    const call = type.getCallSignatures()[0];
    if (call) return this.functionValue(this.p.models.get(name)?.fn ?? this.extra.library(name, call, undefined, this.here(at)), at);
    return this.global(PROCESS.test(name) ? partOfProcess(at) : name, this.p.types.of(type));
  }

  /** `export default <expression>` */
  protected defaultOf(sf: ts.SourceFile): Value {
    return this.global(`${this.p.pathOf(sf)}:default`, { cls: TypeClass.POINTER, name: '' });
  }

  // ---- parts of objects ----

  /** The name of a property that the code reads: `a.b`, `a['b']`. */
  private keyOf(e: Access): string | undefined {
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    const key = bare(e.argumentExpression);
    if (ts.isPropertyAccessExpression(key) && key.expression.getText() === 'Symbol') return `[${key.getText()}]`;
    const c = this.constantAt(key);
    return c?.type.cls === TypeClass.STRING ? c.text : undefined;
  }

  private propertyAt(e: Access): ts.Symbol | undefined {
    if (ts.isPropertyAccessExpression(e)) {
      const s = this.p.symbolAt(e.name);
      if (s) return s;
      // the code does not ask if the object is there: `client.query(…)` with `client?: Client`
      const type = this.p.checker.getTypeAtLocation(e.expression);
      return type.isUnion() ? this.p.checker.getNonNullableType(type).getProperty(e.name.text) : undefined;
    }
    const key = bare(e.argumentExpression);
    if (!ts.isPropertyAccessExpression(key)) return this.p.symbolAt(key);
    // a[Symbol.iterator]
    return this.p.checker.getTypeAtLocation(e.expression).getProperties().find((s) => s.name.startsWith(`__@${key.name.text}@`));
  }

  private access(e: Access): Value {
    const file = this.p.commonJs.fileAt(e);
    if (file) return this.exportsOf(file, e);
    const name = this.keyOf(e);
    const s = name === undefined ? undefined : this.propertyAt(e);
    if (this.p.isHolder(e.expression) && !this.isInExports(e.expression, s)) {
      const c = this.constantAt(e);
      if (c) return c;
      if (s) return this.heldValue(s, e);
    }
    const base = this.expr(e.expression);
    const c = this.constantAt(e);
    if (c) return c;
    if (name === undefined) return this.elementOf(base, (e as ts.ElementAccessExpression).argumentExpression, e);
    return this.property(base, name, s, e);
  }

  /** A value in the object that a CommonJS file exports, and no function or class. */
  private isInExports(of: ts.Expression, s: ts.Symbol | undefined): boolean {
    const holder = this.p.symbolAt(ts.isPropertyAccessExpression(bare(of)) ? (bare(of) as ts.PropertyAccessExpression).name : bare(of));
    return !!holder && !!this.p.commonJs.fileOf(holder) && !(s && (this.fixed(s) ?? this.p.classOf(s)));
  }

  /** A member of a module or a class: `config.port`, `Limits.max`. */
  private heldValue(s: ts.Symbol, at: ts.Node): Value {
    const d = s.valueDeclaration;
    if (d && ts.isPropertyDeclaration(d) && this.p.isOwn(d)) {
      return this.load(this.staticField(d), CONTENT, this.p.types.at(at), at);
    }
    if (d && ts.isGetAccessor(d) && this.p.code.has(d)) return this.callOwn(this.p.code.get(d)!, undefined, [], at);
    return this.symbolValue(s, at);
  }

  /** The place of a static field: one for the whole program. */
  protected staticField(d: ts.PropertyDeclaration): Value {
    const c = this.p.classes.get(d.parent)!;
    return this.global(`${c.name}.${propertyName(d.name) ?? '?'}`, { cls: TypeClass.POINTER, name: '' });
  }

  /** The value of the property `name`. */
  protected property(base: Value, name: string, s: ts.Symbol | undefined, at: ts.Node, type?: TypeFact): Value {
    const d = s && this.withCode(s);
    if (d && this.p.isOwn(d)) {
      if (ts.isGetAccessor(d)) return this.callAccessor(base, `get ${name}`, d, [], at);
      const fn = this.memberCode(d);
      if (fn) return this.keeping(this.extra.bound(fn, base.type), base, at);
      const exported = this.p.commonJs.isPart(d) ? this.fixed(s!) : undefined;
      if (exported) return this.functionValue(exported, at);
    } else if (d && (ts.isMethodSignature(d) || ts.isMethodDeclaration(d))) {
      const call = this.p.checker.getTypeOfSymbolAtLocation(s!, at).getCallSignatures()[0];
      return this.libraryMethod(base, this.p.types.names.of(d as ts.Declaration), this.p.types.names.isObjectMethod(d as ts.Declaration), call, at);
    } else if (!d) {
      const at0 = ts.isPropertyAccessExpression(at) ? this.p.library.method(at, name) : undefined;
      if (at0?.object && this.p.models.get(at0.name)) return this.libraryMethod(base, at0.name, true, undefined, at);
    }
    const cls = base.type.cls;
    if ((name === 'length' || name === 'size') && cls !== TypeClass.STRUCT_POINTER && cls !== TypeClass.INTERFACE) {
      return this.derive(base, DeriveHow.LEN, NUMBER, at);
    }
    return this.load(base, field(name), type ?? this.p.types.at(at), at, this.ownersOf(s, at));
  }

  private here(at: ts.Node): { file: string; at: Place } {
    return { file: this.fn.file, at: this.p.place(at) };
  }

  /** `store.set` without a call. */
  private libraryMethod(base: Value, name: string, ofObject: boolean, sig: ts.Signature | undefined, at: ts.Node): Value {
    const model = this.p.models.get(name);
    if (!ofObject) return this.functionValue(model?.fn ?? this.extra.library(name, sig, undefined, this.here(at)), at);
    return this.keeping(model ? this.extra.bound(model.fn, base.type) : this.extra.library(name, sig, base.type, this.here(at)), base, at);
  }

  /** `$cart`, `get(cart)`: what a store holds now. */
  protected readStore(e: ts.Expression, at: ts.Node): Value {
    const state = this.p.library.stateOf(e);
    if (state) return this.global(state, this.p.types.at(at));
    const base = this.expr(e);
    const ch = this.p.checker;
    const s = ch.getNonNullableType(ch.getTypeAtLocation(e)).getProperty('subscribe');
    const d = s && this.withCode(s);
    const name = d ? (this.p.isOwn(d) ? undefined : this.p.types.names.of(d as ts.Declaration)) : this.p.library.partOf(e, 'subscribe');
    const model = name && this.p.models.get(name.replace(/subscribe$/, '$value'));
    if (model) return this.callOwn(model.fn, base, [], at);
    const read = this.p.models.get('svelte/store.$read');
    if (name || !read) {
      const site = this.newSite(at);
      site.callee = 'svelte/store.get';
      site.args = [base];
      return this.done(site, at);
    }
    return this.callOwn(read.fn, undefined, [this.property(base, 'subscribe', s, at, FUNCTION)], at);
  }

  /** The code of a method, or of a function in a field, of a class. */
  private memberCode(d: ts.Node): Fn | undefined {
    if (!ts.isClassLike(d.parent)) return undefined;
    return this.p.code.get((fieldMethod(d) ?? d) as ts.MethodDeclaration);
  }

  /** `a[i]` with a key that is no constant text. */
  private elementOf(base: Value, key: ts.Expression, at: ts.Node): Value {
    this.expr(key);
    const cls = base.type.cls;
    if (cls === TypeClass.STRING || cls === TypeClass.BYTES) return this.derive(base, DeriveHow.SLICE, TEXT, at);
    return this.load(base, this.partAt(base, key), this.p.types.at(at), at);
  }

  private partAt(base: Value, key: ts.Expression): Part {
    const c = this.constantAt(key);
    const isList = base.type.cls === TypeClass.COLLECTION;
    if (c) return isList || c.type.cls === TypeClass.NUMBER ? item(c.text!) : field(c.text!);
    return isList || this.p.types.said(key).cls === TypeClass.NUMBER ? ITEMS : ANY_PART;
  }

  /** `a.b = v`, `a[i] = v` */
  protected setPart(e: Access, value: Value): void {
    const file = this.p.commonJs.fileAt(e);
    if (file) return this.store(value, this.exportsPlace(file), CONTENT, e);
    const name = this.keyOf(e);
    const s = name === undefined ? undefined : this.propertyAt(e);
    const d = s?.declarations?.find((x) => ts.isSetAccessor(x)) ?? s?.valueDeclaration;
    if (d && ts.isPropertyDeclaration(d) && isStatic(d) && this.p.isOwn(d)) {
      this.store(value, this.staticField(d), CONTENT, e);
      return;
    }
    const base = this.expr(e.expression);
    if (name === undefined) {
      const key = (e as ts.ElementAccessExpression).argumentExpression;
      this.expr(key);
      this.store(value, base, this.partAt(base, key), e);
    } else if (d && ts.isSetAccessor(d) && this.p.code.has(d)) {
      this.callAccessor(base, `set ${name}`, d, [value], e);
    } else {
      const owners = this.ownersOf(s, e);
      // The browser leaves the page here: the page that reads the address next has a new one.
      const leaves = (name === 'href' && owners?.includes('Location')) || (name === 'location' && !(d && this.p.isOwn(d)) && owners?.includes('Window'));
      this.store(value, leaves ? this.value(OBJECT, e) : base, field(name), e, owners);
      if (name === 'body' && owners && !(d && this.p.isOwn(d))) this.sendBody(e, base, value, owners[0]!);
    }
  }

  /** `ctx.body = text` sends an answer. */
  private sendBody(e: Access, base: Value, value: Value, owner: string): void {
    const set = e.parent;
    const like = ts.isBinaryExpression(set) && set.left === e ? bodyName(e, set.right, owner, this.p) : '';
    if (!like) return;
    const site = this.newSite(e);
    site.callee = 'answer.body';
    site.like = like;
    site.receiver = base;
    site.args = [value];
    this.b.add(site);
  }

  private remove(e0: ts.Expression): Value {
    const e = bare(e0);
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      const name = this.keyOf(e);
      if (name !== undefined) this.store(this.nothing(), this.expr(e.expression), field(name), e);
    }
    return this.constant('true', YES_NO);
  }

  /** The parts of an object without some of its properties. */
  protected partsOf(from: Value, without: Iterable<string> = []): Value {
    let last = from;
    for (const name of without) {
      const next = this.value(PARTS);
      this.b.copy(last, next, field(name));
      last = next;
    }
    if (last !== from) return last;
    const parts = this.value(PARTS);
    this.b.copy(from, parts);
    return parts;
  }

  /** Puts parts into an object. All at once: one more copy into an object
   *  would replace what it holds. */
  protected fill(to: Value, parts: readonly Value[]): void {
    if (parts.length === 0) return;
    if (parts.length === 1) return this.b.copy(parts[0]!, to);
    const from = this.b.block;
    const next = this.b.newBlock();
    this.b.jump(next);
    this.b.enter(next);
    this.b.copy(this.b.meet(PARTS, parts.map((value) => ({ from, value })), next), to);
  }

  /** The object gets the parts of others: `Object.assign(to, a, b)`. */
  protected spread(to: Value, all: readonly Value[]): void {
    this.fill(to, [to, ...all].map((v) => this.partsOf(v)));
  }

  // ---- literals ----

  private object(e: ts.ObjectLiteralExpression): Value {
    const to = this.value({ cls: TypeClass.STRUCT_POINTER, name: this.p.types.at(e).name || 'object' }, e);
    const values: Array<{ part: Part; value: Value; at: ts.Node }> = [];
    const parts: Array<{ from: Value; without: Set<string> }> = [];
    const reads: ts.GetAccessorDeclaration[] = [];
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) {
        const from = this.expr(p.expression);
        // what the object has for sure replaces an earlier value
        for (const s of this.sureParts(p.expression)) {
          for (const x of parts) x.without.add(s);
          for (let i = values.length - 1; i >= 0; i--) {
            const { part } = values[i]!;
            if (part.is === 'field' && part.name === s) values.splice(i, 1);
          }
        }
        // `{ sort: 'id', ...query }`: the later parts can replace the first ones
        const early = values.filter((v) => !v.value.fn);
        if (early.length > 0) {
          const first = this.value(OBJECT, e);
          for (const v of early) this.store(v.value, first, v.part, v.at);
          parts.push({ from: first, without: new Set() });
          values.splice(0, values.length, ...values.filter((v) => v.value.fn));
        }
        parts.push({ from, without: new Set() });
        continue;
      }
      let value: Value;
      let name = propertyName(p.name);
      const code = ts.isPropertyAssignment(p) ? bare(p.initializer) : p;
      const fn = isFunctionNode(code) && !ts.isArrowFunction(code) ? this.p.code.get(code) : undefined;
      if (fn) value = this.ofObject(fn, code as FunctionNode, to);
      else if (ts.isPropertyAssignment(p)) value = this.expr(p.initializer);
      else if (ts.isShorthandPropertyAssignment(p)) value = this.expr(p.name);
      else continue;
      if (fn && ts.isAccessor(p)) {
        if (name === undefined) continue;
        name = `${ts.isGetAccessor(p) ? 'get' : 'set'} ${name}`;
        if (ts.isGetAccessor(p)) reads.push(p);
      }
      if (name === undefined && ts.isComputedPropertyName(p.name)) {
        this.expr(p.name.expression);
        name = this.constantAt(p.name.expression)?.text;
      }
      if (name !== undefined) for (const x of parts) x.without.add(name);
      values.push({ part: name === undefined ? ANY_PART : field(name), value, at: p.name });
    }
    this.fill(to, parts.map((x) => this.partsOf(x.from, x.without)));
    for (const v of values) this.store(v.value, to, v.part, v.at);
    // code that does not see the getter reads the property
    for (const p of reads) this.store(this.callAccessor(to, `get ${propertyName(p.name)}`, p, [], p), to, field(propertyName(p.name)!), p.name);
    return to;
  }

  /** A function of an object literal. When it uses `this`, it keeps the object. */
  private ofObject(fn: Fn, code: FunctionNode, object: Value): Value {
    if (!this.p.isAboutObject(code)) return this.functionValue(fn, code);
    const kept = this.p.objectKeptBy(code);
    if (!kept) return this.keeping(this.extra.bound(fn, object.type), object, code);
    this.writeVariable(kept, object);
    return this.functionValue(fn, code);
  }

  /** A read or a write that calls a function: `get text()`, `set text(…)`. */
  private callAccessor(base: Value, name: string, d: ts.Node, args: Value[], at: ts.Node): Value {
    if (!ts.isObjectLiteralExpression(d.parent)) return this.callMethod(base, name, d, args, at);
    const fn = this.p.code.get(d as FunctionNode);
    if (fn && fn.captures.length === 0) return this.callOwn(fn, base, args, at);
    return this.callValue(this.load(base, field(name), FUNCTION, at), args, at);
  }

  /** The properties that each object of the type has. */
  private sureParts(e: ts.Expression): string[] {
    const t = this.p.checker.getTypeAtLocation(e);
    if (t.isUnion()) return [];
    return t.getProperties().filter((s) => !(s.flags & ts.SymbolFlags.Optional)).map((s) => s.name);
  }

  protected list(elements: readonly ts.Expression[], at: ts.Node): Value {
    const to = this.value(LIST, at);
    let known = true;
    elements.forEach((x, i) => {
      if (ts.isOmittedExpression(x)) return;
      if (ts.isSpreadElement(x)) {
        const from = this.expr(x.expression);
        this.store(this.itemOf(from, x.expression), to, ITEMS, x);
        known = false;
      } else this.store(this.expr(x), to, known ? item(i) : ITEMS, x);
    });
    return to;
  }

  /** The list of what a loop over the value gives. */
  private listOf(from: Value, e: ts.Expression): Value {
    const cls = from.type.cls;
    if (cls !== TypeClass.MAP && cls !== TypeClass.STRING && !this.iterator(e)) return this.libraryLoop(from, e) ?? from;
    const to = this.value(LIST, e);
    this.store(this.itemOf(from, e), to, ITEMS, e);
    return to;
  }

  /** The method of a class of the project that gives the elements for a loop. */
  private iterator(e: ts.Expression): Fn | undefined {
    const c = this.p.classOfType(this.p.checker.getTypeAtLocation(e));
    return c && (this.p.methodOf(c, '[Symbol.iterator]') ?? this.p.methodOf(c, '[Symbol.asyncIterator]'));
  }

  /** The elements that a library object gives to a loop, for example a stream. */
  private libraryLoop(from: Value, e: ts.Expression): Value | undefined {
    const cls = from.type.cls;
    if (cls === TypeClass.COLLECTION || cls === TypeClass.MAP || cls === TypeClass.STRING) return undefined;
    const all = this.p.checker.getTypeAtLocation(e).getProperties();
    const give = all.find((s) => s.name.startsWith('__@asyncIterator@')) ?? all.find((s) => s.name.startsWith('__@iterator@'));
    const d = give?.declarations?.find((x) => !this.p.isOwn(x));
    if (!d) return undefined;
    const site = this.newSite(e, true);
    site.callee = this.p.types.names.of(d);
    site.receiver = from;
    site.result = this.value(LIST, e);
    this.b.add(site);
    return site.result;
  }

  /** What a loop over the value gives. */
  protected itemOf(from: Value, at: ts.Expression, part: Part = ITEMS): Value {
    const cls = from.type.cls;
    const own = this.iterator(at);
    if (own) return this.load(this.callOwn(own, from, [], at), ITEMS, NO_TYPE, at);
    const given = this.libraryLoop(from, at);
    if (given) return this.load(given, part, NO_TYPE, at);
    if (cls === TypeClass.STRING) return this.derive(from, DeriveHow.SLICE, TEXT, at);
    if (cls === TypeClass.MAP && part === ITEMS) return this.entryOf(from, at);
    return this.load(from, part, this.itemType(at), at);
  }

  private itemType(list: ts.Expression): TypeFact {
    const t = this.p.checker.getTypeAtLocation(list);
    const by = this.p.checker.getIndexTypeOfType(t, ts.IndexKind.Number);
    const type = by ? this.p.types.of(by) : NO_TYPE;
    return isPlain(type) ? TEXT : type;
  }

  /** `[key, value]` of a map. */
  private entryOf(map: Value, at: ts.Node): Value {
    const entry = this.value(LIST, at);
    this.store(this.load(map, { is: 'key' }, NO_TYPE, at), entry, item(0));
    this.store(this.load(map, ITEMS, NO_TYPE, at), entry, item(1));
    return entry;
  }

  private template(e: ts.TemplateExpression): Value {
    const parts: TextPart[] = [{ text: e.head.text }];
    for (const s of e.templateSpans) {
      parts.push({ value: this.asText(this.expr(s.expression), s.expression) }, { text: s.literal.text });
    }
    return this.build(parts, e);
  }

  private tagged(e: ts.TaggedTemplateExpression): Value {
    const t = e.template;
    const texts = this.value(LIST, t);
    const all = ts.isTemplateExpression(t) ? [t.head.text, ...t.templateSpans.map((s) => s.literal.text)] : [t.text];
    all.forEach((x, i) => this.store(this.constant(x), texts, item(i)));
    const spans = ts.isTemplateExpression(t) ? t.templateSpans.map((s) => s.expression) : [];
    return this.invoke(bare(e.tag), spans, e, [texts]);
  }

  // ---- operators ----

  private binary(e: ts.BinaryExpression): Value {
    const op = e.operatorToken.kind;
    if (op === K.CommaToken) {
      this.expr(e.left);
      return this.expr(e.right);
    }
    if (op === K.EqualsToken) {
      const left = bare(e.left);
      const value = this.expr(e.right);
      this.assign(left, value);
      return value;
    }
    if (op >= K.FirstAssignment && op <= K.LastAssignment) return this.update(e, op);
    if (LOGIC.has(op)) return this.logic(op, e.left, () => this.expr(e.right), e);
    if (COMPARISONS.has(op)) {
      const to = this.value(YES_NO, e);
      const left = this.expr(e.left);
      const right = this.expr(e.right);
      for (const v of [left, right]) if (!v.isConst) this.b.add({ op: Op.DERIVE, from: v, to, how: DeriveHow.COMPARE });
      this.sameAs(to, left, right, op);
      return to;
    }
    if (op === K.PlusToken && this.isText(e)) {
      const parts: TextPart[] = [];
      this.textParts(e, parts);
      return this.build(parts, e);
    }
    return this.arithmetic([this.expr(e.left), this.expr(e.right)], e);
  }

  /** `isId(x) === true` is `isId(x)`. */
  private sameAs(to: Value, left: Value, right: Value, op: ts.SyntaxKind): void {
    const [x, c] = left.isConst ? [right, left] : [left, right];
    const isEqual = op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken;
    if (!isEqual && op !== K.ExclamationEqualsEqualsToken && op !== K.ExclamationEqualsToken) return;
    if (x.isConst || !c.isConst || c.type.cls !== TypeClass.BOOL) return;
    to.tells = { same: x, when: (c.text === 'true') === isEqual };
  }

  /** The value of the condition, with what it tells about another value. */
  private told(e: ts.Expression, v: Value): Value {
    const said = v.isConst || v.tells || v.type.cls !== TypeClass.BOOL ? undefined : this.tests.of(e);
    if (!said || !isPlace(said.of)) return v;
    if (!said.type) v.tells = { constant: this.expr(said.of), when: said.when };
    // a variable gets a new value on the way (`split`)
    else if (!ts.isIdentifier(said.of)) v.tells = { same: this.typeTest(said.of, said.type, e), when: said.when };
    return v;
  }

  /** `typeof a.b === 'number'` is a check of the place, like one of a library. */
  private typeTest(of: ts.Expression, type: TypeFact, at: ts.Node): Value {
    const site = this.newSite(at, true);
    site.callee = `typeof.${type.name}`;
    const value = this.expr(of);
    // the test only reads: without a type, a call could change the object
    if (value.kind === NodeKind.LOCAL && !isScalar(value.type)) value.type = TEXT;
    site.args = [value];
    site.result = this.value(YES_NO, at);
    this.b.add(site);
    return site.result;
  }

  protected isText(e: ts.Expression): boolean {
    const t = this.p.types.at(e);
    return t.cls === TypeClass.STRING || t.cls === TypeClass.INTERFACE;
  }

  /** `a + b + c` is one text. */
  private textParts(e0: ts.Expression, out: TextPart[]): void {
    const e = bare(e0);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken && this.isText(e)) {
      this.textParts(e.left, out);
      this.textParts(e.right, out);
    } else out.push({ value: this.asText(this.expr(e), e) });
  }

  private arithmetic(of: readonly Value[], at: ts.Node): Value {
    const to = this.value(NUMBER, at);
    for (const from of of) if (!from.isConst) this.b.add({ op: Op.DERIVE, from, to, how: DeriveHow.ARITH });
    return to;
  }

  /** `x += y`, `x ||= y` */
  private update(e: ts.BinaryExpression, op: ts.SyntaxKind): Value {
    const left = bare(e.left);
    const logic = LOGIC_OF.get(op);
    if (logic !== undefined) {
      return this.logic(logic, left, () => {
        const value = this.expr(e.right);
        this.assign(left, value);
        return value;
      }, e);
    }
    const old = this.expr(left);
    const right = this.expr(e.right);
    const isText = op === K.PlusEqualsToken && this.isText(e);
    const value = isText
      ? this.build([{ value: this.asText(old, left) }, { value: this.asText(right, e.right) }], e)
      : this.arithmetic([old, right], e);
    this.assign(left, value);
    return value;
  }

  /** `a && b`, `a || b`, `a ?? b`: the first value, or the second one. */
  private logic(op: ts.SyntaxKind, left: ts.Expression, right: () => Value, at: ts.Node): Value {
    const type = this.p.types.at(at);
    const go = this.b.newBlock(); // on to the right side
    const end = this.b.newBlock();
    const and = op === K.AmpersandAmpersandToken;
    let first: Value | undefined;
    if (this.p.types.said(left).cls === TypeClass.BOOL && op !== K.QuestionQuestionToken) {
      this.when(left, and ? go : end, and ? end : go);
      first = this.constant(and ? 'false' : 'true', YES_NO);
    } else {
      const v = this.expr(left);
      this.b.branch(v, and ? go : end, and ? end : go);
      // the first value of `a && b` is empty, 0 or null when it is the result
      first = and ? this.nothing() : v;
    }
    return this.either(type, [
      () => {
        this.b.enter(end);
        return first;
      },
      () => {
        this.b.enter(go);
        return right();
      },
    ]);
  }

  private conditional(e: ts.ConditionalExpression): Value {
    const yes = this.b.newBlock();
    const no = this.b.newBlock();
    this.when(e.condition, yes, no);
    return this.either(this.p.types.at(e), [
      () => {
        this.b.enter(yes);
        return this.expr(e.whenTrue);
      },
      () => {
        this.b.enter(no);
        return this.expr(e.whenFalse);
      },
    ]);
  }

  /** Goes to `yes` when the condition is true, else to `no`. */
  when(e0: ts.Expression, yes: Block, no: Block): void {
    const e = bare(e0);
    if (ts.isPrefixUnaryExpression(e) && e.operator === K.ExclamationToken) return this.when(e.operand, no, yes);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
        const next = this.b.newBlock();
        if (op === K.AmpersandAmpersandToken) this.when(e.left, next, no);
        else this.when(e.left, yes, next);
        this.b.enter(next);
        return this.when(e.right, yes, no);
      }
    }
    if (e.kind === K.TrueKeyword) return this.b.jump(yes);
    if (e.kind === K.FalseKeyword) return this.b.jump(no);
    const said = this.tests.of(e);
    this.split(this.expr(e), said, yes, no);
  }

  /** Goes to `yes` or `no`. After `typeof x === 'number'` the variable holds a
   *  number on one of the ways. A test for a constant changes no value: `tells`
   *  says it, and the engine marks the value as checked. */
  protected split(test: Value, said: Said | undefined, yes: Block, no: Block): void {
    const s = said && ts.isIdentifier(said.of) ? this.p.symbolAt(said.of) : undefined;
    const v = s && this.p.variableOf(s);
    if (!said?.type || !v || v.shared || v.global || !this.b.block.open) return this.b.branch(test, yes, no);
    const known = this.b.newBlock();
    this.b.branch(test, said.when ? known : yes, said.when ? no : known);
    this.b.enter(known);
    const value = this.value(said.type, said.of);
    const old = this.b.read(v);
    if (old && !old.isConst) this.b.copy(old, value);
    this.b.write(v, value);
    this.b.jump(said.when ? yes : no);
  }

  private unary(e: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): Value {
    if (e.operator === K.ExclamationToken) {
      const to = this.value(YES_NO, e);
      const from = this.expr(e.operand);
      if (!from.isConst) this.b.add({ op: Op.DERIVE, from, to, how: DeriveHow.COMPARE });
      to.tells = { same: from, when: false };
      return to;
    }
    const old = this.expr(e.operand);
    if (e.operator !== K.PlusPlusToken && e.operator !== K.MinusMinusToken) return this.arithmetic([old], e);
    const value = this.arithmetic([old], e);
    this.assign(bare(e.operand), value);
    return ts.isPostfixUnaryExpression(e) ? old : value;
  }

  // ---- assignments ----

  assign(target0: ts.Expression, value: Value): void {
    const target = bare(target0);
    if (ts.isIdentifier(target)) {
      const s = this.p.symbolAt(target);
      const v = s && this.p.variableOf(s);
      if (v) this.writeVariable(v, value);
      // exports = module.exports = {…}: the other name of the object
      else if (this.p.commonJs.fileAt(target)) return;
      else this.store(value, this.global('globalThis', OBJECT), field(target.text), target);
    } else if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      this.setPart(target, value);
    } else if (ts.isArrayLiteralExpression(target)) {
      target.elements.forEach((x, i) => {
        if (ts.isOmittedExpression(x)) return;
        if (ts.isSpreadElement(x)) this.assign(x.expression, this.tail(value, i, x));
        else this.assignOr(x, this.load(value, item(i), this.p.types.at(x), x));
      });
    } else if (ts.isObjectLiteralExpression(target)) {
      const names: string[] = [];
      for (const p of target.properties) {
        if (ts.isSpreadAssignment(p)) this.assign(p.expression, this.others(value, names, p));
        else if (ts.isShorthandPropertyAssignment(p)) {
          names.push(p.name.text);
          const read = this.load(value, field(p.name.text), this.p.types.at(p.name), p.name);
          this.assign(p.name, p.objectAssignmentInitializer ? this.orDefault(read, p.objectAssignmentInitializer) : read);
        } else if (ts.isPropertyAssignment(p)) {
          const name = propertyName(p.name);
          if (name !== undefined) names.push(name);
          this.assignOr(p.initializer, this.load(value, name === undefined ? ANY_PART : field(name), this.p.types.at(p.initializer), p));
        }
      }
    }
  }

  /** `[a = 1] = …` */
  private assignOr(x: ts.Expression, value: Value): void {
    const e = bare(x);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.EqualsToken) this.assign(e.left, this.orDefault(value, e.right));
    else this.assign(e, value);
  }

  /** The value, or the default when it is undefined. */
  protected orDefault(value: Value, other: ts.Expression): Value {
    const go = this.b.newBlock();
    const end = this.b.newBlock();
    this.b.branch(value, end, go);
    return this.either(value.type, [
      () => {
        this.b.enter(end);
        return value;
      },
      () => {
        this.b.enter(go);
        return this.expr(other);
      },
    ]);
  }

  /** The elements of a list from the place `first` on, as a new list. */
  protected tail(from: Value, first: number, at: ts.Node): Value {
    const to = this.value(LIST, at);
    for (let i = 0; i < REST; i++) this.store(this.load(from, item(first + i), NO_TYPE), to, item(i));
    return to;
  }

  /** The object without some of its properties. */
  protected others(from: Value, without: readonly string[], at: ts.Node): Value {
    const to = this.value(OBJECT, at);
    this.fill(to, [this.partsOf(from, without)]);
    return to;
  }

  bind(name: ts.BindingName, value: Value): void {
    if (ts.isIdentifier(name)) {
      const s = this.p.symbolAt(name);
      const v = s && this.p.variableOf(s);
      if (v) this.writeVariable(v, value);
    } else if (ts.isArrayBindingPattern(name)) {
      const isMap = value.type.cls === TypeClass.MAP;
      name.elements.forEach((x, i) => {
        if (ts.isOmittedExpression(x)) return;
        if (x.dotDotDotToken) return this.bind(x.name, this.tail(value, i, x));
        const read = this.load(value, isMap ? ITEMS : item(i), this.p.types.at(x.name), x);
        this.bind(x.name, x.initializer ? this.orDefault(read, x.initializer) : read);
      });
    } else {
      const type = this.p.checker.getTypeAtLocation(name);
      const names: string[] = [];
      for (const x of name.elements) {
        if (x.dotDotDotToken) {
          this.bind(x.name, this.others(value, names, x));
          continue;
        }
        const key = propertyName(x.propertyName ?? x.name);
        if (key === undefined) {
          this.bind(x.name, this.load(value, ANY_PART, this.p.types.at(x.name), x));
          continue;
        }
        names.push(key);
        const s = type.getProperty(key);
        const read = this.property(value, key, s, x, this.p.types.at(x.name));
        this.bind(x.name, x.initializer ? this.orDefault(read, x.initializer) : read);
      }
    }
  }

  // ---- calls ----

  private call(e: ts.CallExpression): Value {
    const callee = bare(e.expression);
    if (callee.kind === K.SuperKeyword) return this.superCall(e);
    if (callee.kind === K.ImportKeyword) {
      e.arguments.forEach((a) => this.expr(a));
      return this.valueOf(e);
    }
    const file = this.p.commonJs.fileAt(e);
    if (file) {
      const s = this.p.entries.moduleValue(e);
      return s ? this.symbolValue(s, e) : this.exportsOf(file, e);
    }
    const made = ts.isIdentifier(callee) && callee.text.startsWith('$$') ? this.svelte(callee.text, e) : undefined;
    return made ?? this.invoke(callee, e.arguments, e);
  }

  /** The call of the function that `callee` names. `first`: values in front of
   *  the arguments. */
  protected invoke(callee: ts.Expression, args: Args, at: ts.CallLikeExpression, first: Value[] = []): Value {
    const sig = this.p.checker.getResolvedSignature(at);
    if (ts.isIdentifier(callee)) {
      const s = this.p.symbolAt(callee);
      const fn = s && this.fixed(s);
      if (fn) return this.callOwn(fn, undefined, [...first, ...this.places(args)], at);
      if (s && this.p.variableOf(s)) {
        const from = this.p.library.member(s) ?? this.p.library.reached(callee);
        // a method that a model describes keeps its object
        const known = from && !PARENT.test(from.name) && (from.isMethod ? !this.p.models.get(from.name) : !from.object);
        if (known) return this.callLibrary(from.name, from.isMethod ? this.nothing() : undefined, args, sig, at, first);
        return this.callValue(this.symbolValue(s, callee), [...first, ...this.places(args)], at, this.p.library.valueName(sig, from));
      }
      // `export default debounce(save)`
      if (s?.valueDeclaration && ts.isExportAssignment(s.valueDeclaration) && this.p.isOwn(s.valueDeclaration)) return this.callValue(this.symbolValue(s, callee), [...first, ...this.places(args)], at);
      const d = sig?.getDeclaration() ?? s?.declarations?.[0];
      return this.callLibrary(this.p.library.outside(d, callee), undefined, args, sig, at, first);
    }
    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
      const name = this.keyOf(callee);
      if (name !== undefined) return this.callMember(callee, name, args, sig, at, first);
    }
    return this.callValue(this.expr(callee), [...first, ...this.places(args)], at, this.p.library.valueName(sig, this.p.library.reached(callee)));
  }

  /** `actions.remove` with `const actions: Actions = { remove: … }`: the type says
   *  nothing about the function, the object does. */
  private functionInConstant(e: Access, name: string): ts.Symbol | undefined {
    const of = bare(e.expression);
    const holder = this.p.symbolAt(ts.isPropertyAccessExpression(of) ? of.name : of);
    const d = holder?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !this.p.isOwn(d) || !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) || !d.initializer) return undefined;
    const object = bare(d.initializer);
    const member = ts.isObjectLiteralExpression(object) ? object.properties.find((p) => propertyName(p.name) === name) : undefined;
    const s = member?.name && this.p.checker.getSymbolAtLocation(member.name);
    return s && this.codeOf(this.withCode(s)) ? s : undefined;
  }

  private callMember(callee: Access, name: string, args: Args, sig: ts.Signature | undefined, at: ts.CallLikeExpression, first: Value[]): Value {
    const known = this.propertyAt(callee);
    const s = known?.valueDeclaration && this.p.isOwn(known.valueDeclaration) && this.codeOf(this.withCode(known)) ? known : (this.functionInConstant(callee, name) ?? known);
    const d = s && this.withCode(s);
    const values = (): Value[] => [...first, ...this.places(args)];
    if (callee.expression.kind === K.SuperKeyword) {
      const self = this.thisValue(thisOwner(callee));
      const fn = d && this.memberCode(d);
      if (fn) return this.callOwn(fn, self, values(), at);
      return this.callLibrary(d ? this.p.types.names.of(d as ts.Declaration) : name, self, args, sig, at, first);
    }
    if ((name === 'call' || name === 'apply' || name === 'bind') && isOfFunctions(d)) {
      const special = this.callThrough(callee, name, args, at);
      if (special) return special;
    }
    const oneOf = this.p.methodsOfUnion(callee.expression, name);
    if (oneOf) return this.callOneOf(oneOf, this.expr(callee.expression), values(), at);
    if (d && this.p.isOwn(d)) {
      if (this.p.isHolder(callee.expression)) {
        const fn = this.fixed(s!) ?? (ts.isPropertyDeclaration(d) ? this.p.code.get(fieldMethod(d)!) : undefined);
        if (fn && fn.captures.length === 0) return this.callOwn(fn, undefined, values(), at);
        return this.callValue(this.access(callee), values(), at, this.p.library.valueName(sig, this.p.library.reached(callee)));
      }
      const base = this.expr(callee.expression);
      if (ts.isObjectLiteralExpression(d.parent)) {
        // `slice.actions.put`: a library made another function with this name
        const form = sig?.getDeclaration() as ts.Declaration | undefined;
        const fn = form && !this.p.isOwn(form) ? undefined : this.codeOf(d);
        if (fn && fn.captures.length === 0) return this.callOwn(fn, base, values(), at);
        return this.callValue(this.load(base, field(name), FUNCTION, callee), values(), at);
      }
      const known = ts.isMethodDeclaration(d) || ts.isMethodSignature(d) ? '' : this.p.library.valueName(sig, this.p.library.reached(callee));
      if (known) return this.callValue(this.load(base, field(name), FUNCTION, callee), values(), at, known);
      return this.callMethod(base, name, d, values(), at);
    }
    if (this.isPromise(callee, name, args)) return this.afterPromise(name as 'then', callee.expression, args ?? [], at);
    if (!d) {
      const file = this.p.commonJs.requiredBy(callee.expression);
      const added = file && this.p.commonJs.added(file, name);
      const fn = added && this.p.code.get(added);
      if (fn && fn.captures.length === 0) return this.callOwn(fn, undefined, values(), at);
      const model = this.p.models.method(this.p.checker.getTypeAtLocation(callee.expression), name);
      if (model) return this.callOwn(model, this.expr(callee.expression), values(), at);
      // the type of the object is not known
      const lib = this.p.library.method(callee, name);
      if (!lib && !BUILTIN.has(name)) return this.callUnknown(this.expr(callee.expression), name, values(), at);
      const base = !lib || lib.object ? this.expr(callee.expression) : undefined;
      return this.callLibrary(lib?.name ?? `?.${name}`, base, args, sig, at, first);
    }
    const from = (sig?.getDeclaration() as ts.Declaration | undefined) ?? (d as ts.Declaration);
    const decl = this.p.isOwn(from) || !isNamed(from) ? (d as ts.Declaration) : from;
    const isMethod = this.p.library.isMethodOf(callee.expression, decl);
    const full = this.p.types.names.of(this.ofOneType(decl, name, callee.expression));
    if (!this.p.models.isRuled(full)) {
      const model = this.p.models.method(this.p.checker.getNonNullableType(this.p.checker.getTypeAtLocation(callee.expression)), name);
      if (model) return this.callOwn(model, this.expr(callee.expression), values(), at);
      if (this.p.isRead(d) && !this.p.isHolder(callee.expression)) return this.callMethod(this.expr(callee.expression), name, d, values(), at);
    }
    const base = isMethod || !this.p.isHolder(callee.expression) ? this.expr(callee.expression) : undefined;
    if (full === 'URLSearchParams.set' || full === 'URLSearchParams.append') {
      const address = this.addressOf(callee.expression);
      if (address) return this.callLibrary(`URL.searchParams.${name}`, base, args, sig, at, [this.expr(address), ...first]);
    }
    return this.callLibrary(full, isMethod ? base : undefined, args, sig, at, first);
  }

  /** The address that a change of these parameters changes too: `url` for
   *  `url.searchParams`, and for a constant that has this value. */
  private addressOf(params: ts.Expression): ts.Expression | undefined {
    const of = bare(params);
    if (ts.isPropertyAccessExpression(of)) {
      const part = this.p.symbolAt(of.name)?.valueDeclaration;
      return of.name.text === 'searchParams' && part && this.p.types.names.of(part as ts.Declaration) === 'URL.searchParams' ? of.expression : undefined;
    }
    const d = ts.isIdentifier(of) ? this.p.symbolAt(of)?.valueDeclaration : undefined;
    if (!d || !(ts.getCombinedNodeFlags(d as ts.Declaration) & ts.NodeFlags.Const) || ts.findAncestor(d, ts.isFunctionLike) !== ts.findAncestor(of, ts.isFunctionLike)) return undefined;
    // `const params = url.searchParams`, `const { searchParams } = url`: only for a name, which can be read again
    const made = ts.isVariableDeclaration(d) ? d.initializer && bare(d.initializer) : undefined;
    if (made && ts.isPropertyAccessExpression(made)) return ts.isIdentifier(bare(made.expression)) ? this.addressOf(made) : undefined;
    if (!ts.isBindingElement(d) || propertyName(d.propertyName ?? (d.name as ts.Identifier)) !== 'searchParams') return undefined;
    const from = ts.isVariableDeclaration(d.parent.parent) ? d.parent.parent.initializer : undefined;
    return from && ts.isIdentifier(bare(from)) && this.p.checker.getTypeAtLocation(from).getSymbol()?.name === 'URL' ? from : undefined;
  }


  /** `data.toString()` where `data` is a Buffer or an ArrayBuffer: the types
   *  give the method that all objects have, one of the types has its own. */
  private ofOneType(d: ts.Declaration, name: string, object: ts.Expression): ts.Declaration {
    const isOfAll = (x: ts.Node | undefined): boolean => !!x && ts.isInterfaceDeclaration(x.parent) && x.parent.name.text === 'Object';
    const type = this.p.checker.getTypeAtLocation(object);
    if (!isOfAll(d) || !type.isUnion()) return d;
    const own = type.types.map((t) => t.getProperty(name)?.valueDeclaration).find((x) => x && !isOfAll(x));
    return own ?? d;
  }

  /** `x.then(f)`: an object with `then` is a promise, whatever its library calls
   *  it. Without a known type the name and the function in the argument say it. */
  private isPromise(callee: Access, name: string, args: Args): boolean {
    if (!/^(then|catch|finally)$/.test(name) || args?.some(ts.isSpreadElement)) return false;
    const t = this.p.checker.getTypeAtLocation(callee.expression);
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return !!args?.length && !ts.isLiteralExpression(bare(args[0]!));
    return !!this.p.checker.getApparentType(t).getProperty('then');
  }

  /** `f.call(object, a)`, `f.apply(object, list)`, `f.bind(object, a)` */
  private callThrough(callee: Access, name: string, args: Args, at: ts.CallLikeExpression): Value | undefined {
    const f = bare(callee.expression);
    if (this.p.types.at(f).cls !== TypeClass.FUNCTION) return undefined;
    const isAccess = ts.isPropertyAccessExpression(f);
    const s = isAccess ? this.p.symbolAt(f.name) : ts.isIdentifier(f) ? this.p.symbolAt(f) : undefined;
    const d = s && this.withCode(s);
    const method = d && (this.memberCode(d) ?? (s && this.fixed(s)));
    const [self, ...others] = args ?? [];
    const object = self ? this.expr(self) : this.nothing();
    if (name === 'bind') {
      const values = this.places(others);
      if (method && values.length === 0) return this.keeping(this.extra.bound(method, object.type), object, at);
      const inner = method ? this.keeping(this.extra.bound(method, object.type), object, at) : this.expr(f);
      return values.length === 0 ? inner : this.partial(inner, values, at);
    }
    const values = name === 'call' ? this.places(others) : others[0] ? this.fromList(this.expr(others[0]), 0, REST) : [];
    if (method) return this.callOwn(method, object, values, at);
    return this.callValue(this.expr(f), values, at);
  }

  /** A function that keeps its first arguments. */
  private partial(f: Value, values: Value[], at: ts.Node): Value {
    const fn = this.extra.partial(values.length);
    const v = this.keeping(fn, f, at);
    values.forEach((x, i) => this.b.add({ op: Op.STORE, from: x, to: v, part: { is: 'capture', index: i + 1 } }));
    return v;
  }

  /** The arguments by their place. A list with `...` can fill each place behind
   *  it. */
  protected places(args: Args, most = REST): Value[] {
    const out: Value[] = [];
    const all = args ?? [];
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!;
      if (!ts.isSpreadElement(a)) {
        out.push(this.expr(a));
        continue;
      }
      const isLast = i === all.length - 1;
      const list = isLast ? this.expr(a.expression) : this.list(all.slice(i), a);
      out.push(...this.fromList(list, 0, Math.max(1, most - out.length)));
      break;
    }
    return out;
  }

  private fromList(list: Value, first: number, count: number): Value[] {
    return Array.from({ length: count }, (_, i) => this.load(list, item(first + i), NO_TYPE));
  }

  protected callOwn(fn: Fn, receiver: Value | undefined, args: Value[], at: ts.Node): Value {
    const site = this.newSite(at);
    site.targets = [{ fn, name: fn.name }];
    site.callee = fn.name;
    site.receiver = receiver;
    site.args = args;
    return this.done(site, at);
  }

  /** The model of a library function runs like code of the project. */
  protected callModel(m: Model, receiver: Value | undefined, args: Value[], at: ts.Node, key?: ts.Expression): Value {
    const given = m.site ? Array.from({ length: m.site.index }, (_, i) => args[i] ?? this.nothing()) : args;
    if (m.site) {
      // the object that stays for this place of the code
      const { line, col } = this.p.place(at);
      const name = m.site.byKey ? `${m.fn.file} ${this.nameOfKey(key)}` : `${this.fn.file}:${line}:${col} ${m.fn.name}`;
      const type = this.p.types.at(m.site.node);
      const cell = this.global(name, { cls: TypeClass.POINTER, name: type.name });
      given.push(this.load(cell, CONTENT, type, at));
      if (m.again) this.fn.later.push(this.extra.again(m.again, name, type, this.fn.file, { line, col }));
    }
    return m.makes ? this.objectOf(m.makes, given, at) : this.callOwn(m.fn, receiver, given, at);
  }

  /** The text of a key, or the variable that holds it: `const KEY = Symbol()`. */
  private nameOfKey(key: ts.Expression | undefined): string {
    if (!key) return '?';
    const text = this.p.texts.of(key);
    if (text !== undefined) return JSON.stringify(text);
    const s = this.p.symbolAt(ts.isPropertyAccessExpression(bare(key)) ? (bare(key) as ts.PropertyAccessExpression).name : bare(key));
    const v = s && this.p.variableOf(s);
    return v?.global ?? '?';
  }

  /** What an entry of the project gave to the framework: `useLoaderData()` gives
   *  the data of the `loader` in the same file. */
  private fromEntry(fn: Fn, at: ts.Node): Value {
    const site = this.newSite(at);
    site.callee = fn.name;
    site.targets = [{ fn, name: fn.name }];
    site.args = [this.nothing()];
    site.byFramework = true;
    return this.done(site, at);
  }

  callValue(f: Value, args: Value[], at: ts.Node, name = ''): Value {
    const model = name && this.p.models.get(`${name}.$call`);
    if (model) return this.callModel(model, f, args, at);
    const site = this.newSite(at);
    site.dispatch = Dispatch.FUNC_VALUE;
    site.callee = name;
    site.value = f;
    site.args = args;
    return this.done(site, at);
  }

  /** `x.save(order)`, and nothing says what `x` is: a method of a class of the
   *  project, a function in one of its objects, or the method of a library. */
  private callUnknown(base: Value, name: string, args: Value[], at: ts.Node): Value {
    const site = this.newSite(at);
    site.dispatch = Dispatch.INTERFACE;
    site.callee = `?.${name}`;
    site.open = { name, on: this.objectType(at), member: this.load(base, field(name), FUNCTION, at), isUnknown: true };
    site.receiver = base;
    site.args = args;
    return this.done(site, at);
  }

  /** A call of a method of an object of the project. */
  protected callMethod(base: Value, name: string, d: ts.Node, args: Value[], at: ts.Node): Value {
    const c = ts.isClassLike(d.parent) ? this.p.classes.get(d.parent) : undefined;
    const own = c && this.p.methodOf(c, name);
    const exact = own && !c.extended;
    if (exact || (own && ts.isPrivateIdentifier((d as ts.MethodDeclaration).name ?? d))) return this.callOwn(own!, base, args, at);
    const site = this.newSite(at);
    site.dispatch = Dispatch.INTERFACE;
    const holder = this.p.checker.getSymbolAtLocation((d.parent as ts.InterfaceDeclaration).name ?? d.parent);
    site.callee = holder ? `${this.p.types.nameOf(holder)}.${name}` : name;
    const isCall = !name.startsWith('get ') && !name.startsWith('set ');
    const member = isCall ? this.load(base, field(name), FUNCTION, at) : this.nothing();
    site.open = { name, on: this.objectType(at), member };
    site.receiver = base;
    site.args = args;
    return this.done(site, at);
  }

  /** The type of the object says that it is of one of several classes: each of
   *  them is a way of the code. */
  private callOneOf(methods: readonly Fn[], base: Value, args: Value[], at: ts.Node): Value {
    const blocks = methods.map(() => this.b.newBlock());
    this.b.fork(...blocks);
    return this.either(
      this.p.types.at(at),
      methods.map((fn, i) => () => {
        this.b.enter(blocks[i]!);
        return this.callOwn(fn, base, args, at);
      }),
    );
  }

  /** The type of the object in `object.method(…)`. */
  private objectType(at: ts.Node): ts.Type {
    let n: ts.Node = at;
    if (ts.isCallExpression(n)) n = bare(n.expression);
    if (ts.isTaggedTemplateExpression(n)) n = bare(n.tag);
    if (ts.isBindingElement(n)) n = n.parent;
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) n = n.expression;
    const type = this.p.checker.getTypeAtLocation(n);
    // `this`, and `x` of the type `T extends Shape`
    return this.p.checker.getNonNullableType(this.p.checker.getBaseConstraintOfType(type) ?? type);
  }

  /** `receiver`: undefined for a function that belongs to no object. */
  callLibrary(name: string, receiver: Value | undefined, args: Args, sig: ts.Signature | undefined, at: ts.Node, first: Value[] = []): Value {
    if (name === 'svelte/store.get' && args?.length === 1) return this.readStore(args[0]!, at);
    // the same function without its callback
    if (name === 'util.promisify' && args?.length === 1 && !ts.isSpreadElement(args[0]!)) return this.expr(args[0]!);
    const kept = receiver && /^hono\.Context\.[gs]et$/.test(name) ? this.contextVariable(receiver, args ?? [], at) : undefined;
    if (kept) return kept;
    const loader = LOADED[name.slice(name.lastIndexOf('.') + 1)];
    const load = loader && /^(@remix-run\/|react-router)/.test(name) ? this.p.entries.exported(this.node.getSourceFile(), loader)[0] : undefined;
    if (load) return this.fromEntry(this.p.code.get(load)!, at);
    if (PARENT.test(name) && receiver) return this.callValue(this.load(receiver, field('parent'), FUNCTION, at), [], at);
    const special = this.isBuiltin(sig) && first.length === 0 && !args?.some(ts.isSpreadElement) ? this.known(name, receiver, args ?? [], at) : undefined;
    if (special) return special;
    const model = this.p.models.ofCall(name, ts.isCallExpression(at) && !receiver ? bare(at.expression) : undefined, args?.length ?? 0);
    if (model) return this.callModel(model, receiver, [...first, ...this.places(args)], at, args?.[0]);
    const inPackage = receiver ? undefined : this.p.models.variable(name);
    if (inPackage) return this.callValue(this.readVariable(inPackage, at), [...first, ...this.places(args)], at);
    const site = this.newSite(at, this.isBuiltin(sig));
    site.callee = name;
    site.receiver = receiver;
    site.args = [...first, ...this.libraryPlaces(args, sig, first.length)];
    site.like = answerName(name, at, this.p);
    const result = this.done(site, at);
    this.calledLater(at, site.args.slice(first.length));
    return result;
  }

  /** Hono: `c.set('user', x)` and `c.get('user')` are `c.var.user`. */
  private contextVariable(context: Value, [key, value]: readonly ts.Expression[], at: ts.Node): Value | undefined {
    const name = key && this.p.texts.of(key);
    if (name === undefined) return undefined;
    const all = this.load(context, field('var'), OBJECT, at);
    if (!value) return this.load(all, field(name), this.p.types.at(at), at);
    this.store(this.expr(value), all, field(name), at);
    return this.nothing();
  }

  private isBuiltin(sig: ts.Signature | undefined): boolean {
    const d = sig?.getDeclaration() as ts.Node | undefined;
    return !!d && /[\\/]typescript[\\/]lib[\\/]lib\.[^\\/]*\.d\.ts$/.test(d.getSourceFile().fileName);
  }

  /** The arguments as the declaration names them: those of a rest parameter are
   *  one list. */
  private libraryPlaces(args: Args, sig: ts.Signature | undefined, before: number): Value[] {
    const params = sig?.getDeclaration()?.parameters.filter((p) => p.name.getText() !== 'this') ?? [];
    const last = params[params.length - 1];
    if (!last?.dotDotDotToken) {
      if (args?.some(ts.isSpreadElement)) return this.places(args, Math.max(params.length, 1));
      return (args ?? []).map((a, i) => (takesList(params[i + before]) ? this.listOf(this.expr(a), a) : this.expr(a)));
    }
    const rest = Math.max(0, params.length - 1 - before);
    const all = args ?? [];
    const fixed = all.slice(0, rest);
    if (fixed.some(ts.isSpreadElement)) return this.places(args, rest + REST);
    const out = fixed.map((a, i) => (takesList(params[i + before]) ? this.listOf(this.expr(a), a) : this.expr(a)));
    if (all.length > rest) out.push(this.list(all.slice(rest), all[rest]!));
    return out;
  }

  /** Calls of the language that are an operation on objects, and no black box. */
  private known(name: string, receiver: Value | undefined, args: readonly ts.Expression[], at: ts.Node): Value | undefined {
    const [a, b, c] = args;
    switch (name) {
      case 'String':
        return a && this.build([{ value: this.asText(this.expr(a), a) }], at);
      case 'JSON.parse': {
        // JSON.parse(JSON.stringify(x)): a copy of the object
        const inner = a && bare(a);
        if (!inner || !ts.isCallExpression(inner) || inner.expression.getText() !== 'JSON.stringify' || inner.arguments.length !== 1) return undefined;
        const site = this.newSite(at, true);
        site.callee = 'structuredClone';
        site.args = [this.expr(inner.arguments[0]!)];
        return this.done(site, at);
      }
      case 'Object.assign': {
        if (!a) return undefined;
        const to = this.expr(a);
        this.spread(to, args.slice(1).map((x) => this.expr(x)));
        // `Object.assign(o.inner, x)`: the object in `o` has the new parts
        const place = bare(a);
        if (to.kind === NodeKind.LOCAL && (ts.isPropertyAccessExpression(place) || ts.isElementAccessExpression(place))) this.assign(place, to);
        return to;
      }
      case 'Object.create': {
        const to = this.value(OBJECT, at);
        if (a) this.fill(to, [this.partsOf(this.expr(a))]);
        return to;
      }
      case 'Object.defineProperty': {
        const key = b && this.constantAt(b)?.text;
        if (!a || !c || key === undefined) return undefined;
        const to = this.expr(a);
        this.store(this.load(this.expr(c), field('value'), NO_TYPE, c), to, field(key), at);
        return to;
      }
      case 'Promise.reject':
        if (a) this.throwLater(this.expr(a));
        return this.nothing();
      case 'Array.reduce':
      case 'Array.reduceRight': {
        if (args.length !== 1 || !receiver) return undefined;
        const site = this.newSite(at, true);
        site.callee = name;
        site.receiver = receiver;
        site.args = [this.expr(a!), this.load(receiver, ITEMS, this.p.types.at(at), at)];
        return this.done(site, at);
      }
      case 'Array.from': {
        if (!a || !b) return undefined;
        const site = this.newSite(at, true);
        site.callee = 'Array.map';
        site.receiver = this.listOf(this.expr(a), a);
        site.args = [this.expr(b)];
        return this.done(site, at);
      }
      case 'Map':
      case 'WeakMap':
        return a && this.mapOf(a, at);
      default:
        return undefined;
    }
  }

  /** `new Map([['a', x], ['b', y]])` */
  private mapOf(e: ts.Expression, at: ts.Node): Value | undefined {
    const list = bare(e);
    if (!ts.isArrayLiteralExpression(list)) return undefined;
    const pairs = list.elements.map((x) => bare(x)).map((x) => (ts.isArrayLiteralExpression(x) && x.elements.length === 2 ? x.elements : undefined));
    if (!pairs.every((x) => x && !x.some(ts.isSpreadElement))) return undefined;
    const to = this.value(this.p.types.at(at), at);
    for (const [k, v] of pairs as ts.NodeArray<ts.Expression>[]) {
      const key = this.expr(k!);
      this.store(this.expr(v!), to, key.isConst ? item(key.text!) : ITEMS, v);
      if (!key.isConst) this.store(key, to, { is: 'key' }, k);
    }
    return to;
  }

  /** `p.then(f, g)`, `p.catch(g)`: a function gets the value of the promise or
   *  its exception, as after `await p` in a `try`. */
  private afterPromise(name: string, p: ts.Expression, args: readonly ts.Expression[], at: ts.Node): Value {
    if (name === 'finally') {
      const value = this.expr(p);
      if (args[0]) this.callValue(this.expr(args[0]), [], at);
      return value;
    }
    const [done, failed] = name === 'catch' ? [undefined, args[0]] : args;
    const go = (v: Value): Value => (done && done.kind !== K.NullKeyword ? this.callValue(this.expr(done), [v], at) : v);
    if (!failed) return go(this.expr(p));
    const error = this.value(ERROR, failed);
    const h = this.b.openTry(error);
    const value = this.expr(p);
    this.b.closeTry(h);
    const next = this.b.newBlock();
    this.b.jump(next);
    this.b.enter(next);
    const first = go(value);
    return this.either(this.p.types.at(at), [
      () => first,
      () => {
        this.b.enter(h.block);
        return this.callValue(this.expr(failed), [error], at);
      },
    ]);
  }

  protected done(site: Site, at: ts.Node): Value {
    const t = ts.isExpression(at) ? this.p.checker.getTypeAtLocation(at) : undefined;
    this.b.add(site);
    if (t && t.flags & ts.TypeFlags.Never) {
      this.b.stop('throw');
      return this.nothing();
    }
    if (t && t.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return this.nothing();
    site.result = this.value(ts.isBindingElement(at) || !t ? NO_TYPE : this.p.types.at(at), at);
    return site.result;
  }

  // ---- new objects ----

  private make(e: ts.NewExpression): Value {
    const callee = bare(e.expression);
    const c = this.p.classAt(callee);
    if (c) return this.objectOf(c, this.places(e.arguments), e);
    const sig = this.p.checker.getResolvedSignature(e);
    const d = sig?.getDeclaration() as ts.Declaration | undefined;
    const name = this.p.library.outside(d, callee);
    if (name === 'Promise' && e.arguments?.length === 1) return this.promise(e);
    const type = this.p.classOfType(this.p.checker.getTypeAtLocation(e));
    if (!d && !type && ts.isIdentifier(callee) === false) this.expr(callee);
    if (type) return this.objectOf(type, this.places(e.arguments), e);
    return this.callLibrary(name, undefined, e.arguments, sig, e);
  }

  protected objectOf(c: ClassInfo, args: Value[], at: ts.Node): Value {
    const object = this.value({ cls: TypeClass.STRUCT_POINTER, name: c.name }, at);
    const site = this.newSite(at);
    site.targets = [{ fn: c.maker, name: c.maker.name }];
    site.callee = c.maker.name;
    site.receiver = object;
    site.args = args;
    this.b.add(site);
    return object;
  }

  /** `new Promise((resolve, reject) => …)`: the value goes through `resolve`. */
  private promise(e: ts.NewExpression): Value {
    const made = this.value({ cls: TypeClass.POINTER, name: '' }, e);
    const failed = this.value({ cls: TypeClass.POINTER, name: 'Error' }, e);
    const set = this.extra.setter();
    const f = this.expr(e.arguments![0]!);
    this.callValue(f, [this.keeping(set, made, e), this.keeping(set, failed, e)], e);
    this.throwLater(this.load(failed, CONTENT, ERROR, e));
    return this.load(made, CONTENT, this.p.types.at(e), e);
  }

  /** The exception is there when somebody waits for the value: here. */
  private throwLater(error: Value): void {
    this.b.copy(error, this.b.catching?.error ?? this.fn.error);
  }

  private superCall(e: ts.CallExpression): Value {
    const owner = thisOwner(e);
    const self = this.thisValue(owner);
    let n: ts.Node = e;
    while (!ts.isClassLike(n)) n = n.parent;
    const c = this.p.classes.get(n)!;
    if (c.base) {
      const site = this.newSite(e);
      site.targets = [{ fn: c.base.maker, name: c.base.maker.name }];
      site.callee = c.base.maker.name;
      site.receiver = self;
      site.args = this.places(e.arguments);
      this.b.add(site);
    } else if (c.outside) {
      const sig = this.p.checker.getResolvedSignature(e);
      this.libraryBase(c.outside, sig, this.libraryPlaces(e.arguments, sig, 0), e);
    }
    this.fieldsStart(n);
    return this.nothing();
  }

  /** The constructor of a library class runs for an object of a class below it. */
  protected libraryBase(base: ts.Expression, sig: ts.Signature | undefined, args: Value[], at: ts.Node): void {
    const d = sig?.getDeclaration() as ts.Declaration | undefined;
    const site = this.newSite(at, this.isBuiltin(sig));
    site.callee = this.p.library.outside(d, base);
    site.args = args;
    this.b.add(site);
    site.result = this.value(OBJECT, at);
    this.spread(this.receiver(), [site.result]);
  }

  // ---- elements of a page ----

  protected printer(v: Value, at: ts.Node): Value | undefined {
    const t = this.p.checker.getTypeAtLocation(at);
    const c = this.p.classOfType(t);
    const print = c && this.p.methodOf(c, 'toString');
    if (print) return this.callOwn(print, v, [], at);
    if (c) return this.constant('[object Object]');
    const s = t.getSymbol();
    const own = s?.declarations?.some((d) => this.p.isOwn(d));
    if (!s || own || s.name.startsWith('__')) return v.type.cls === TypeClass.STRUCT_POINTER ? this.constant('[object Object]') : undefined;
    const site = this.newSite(at, true);
    site.callee = `${this.p.types.nameOf(s)}.toString`;
    site.receiver = v;
    this.b.add(site);
    site.result = this.value(TEXT, at);
    return site.result;
  }
}

/** The parameter takes everything that a loop can run over. */
function takesList(p: ts.ParameterDeclaration | undefined): boolean {
  return !!p?.type && /\b(Async)?(Iterable|ArrayLike)\b/.test(p.type.getText());
}

export { isScalar };

/** `call`, `apply` and `bind` that all functions have, or a name whose type is not known. A function
 *  can also have its own `call`, for example the client of a library: that one gets data, and no `this`. */
function isOfFunctions(d: ts.Node | undefined): boolean {
  return !d || (ts.isInterfaceDeclaration(d.parent) && /^(Callable|Newable)?Function$/.test(d.parent.name.text));
}

/** `const total = $$derived(…)`: the variable keeps the function. */
function isDerived(d: ts.Declaration | undefined): boolean {
  const e = d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && d.initializer ? bare(d.initializer) : undefined;
  return !!e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === '$$derived';
}

/** A variable, or a property of it: to read it again changes nothing. */
function isPlace(e0: ts.Expression): boolean {
  const e = bare(e0);
  if (ts.isIdentifier(e) || e.kind === K.ThisKeyword) return true;
  if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) && isPlace(e.expression);
  return ts.isPropertyAccessExpression(e) && isPlace(e.expression);
}
