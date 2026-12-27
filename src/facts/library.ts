// The names of what the code outside of the project has: by its declarations,
// or, when no types are installed, by the way in which the code reaches it:
// `pg.Pool.query` for a method of `new Pool()`, `express().get` for a method of
// what `express()` gives.
import ts from 'typescript';
import { isAssignment } from './commonjs.js';
import { bare, isNamed, propertyName, type Project } from './project.js';
import type { Rows } from './rows.js';

interface Reached {
  readonly name: string;
  /** a value that the library gave or made, not the module or a part of it */
  readonly object: boolean;
  /** the name is the name of its type */
  readonly isType?: boolean;
  /** what it is by the types of the platform, which are always there */
  readonly type?: ts.Type;
  /** a method that the code took out of its object: `const { get } = cookies` */
  readonly isMethod?: boolean;
}

/** The library function of a call. */
export interface Callee {
  readonly name: string;
  /** a method: the expression of its object, which is argument 0 in the rules */
  readonly object?: ts.Expression;
}

/** Longer ways are not followed. */
const FAR = 12;

const plain = (spec: string): string => spec.replace(/^node:/, '');

export class Library {
  /** The type of a parameter that a library fills, by the rules. */
  readonly given = new Map<ts.ParameterDeclaration, string>();
  private readonly is: ReadonlyMap<string, string>;

  constructor(
    private readonly p: Project,
    rows: Rows,
  ) {
    this.is = new Map(rows.is.map((r) => [r.name, r.type]));
  }

  // ---- objects ----

  reached(from: ts.Expression, depth = 0): Reached | undefined {
    return this.typed(this.way(from, depth));
  }

  /** The type that the rules have for the way. */
  private typed(r: Reached | undefined): Reached | undefined {
    const type = r && this.is.get(r.name);
    return type === undefined ? r : this.object(type);
  }

  /** An object of this type. */
  private object(type: string): Reached {
    const name = this.is.get(type) ?? type;
    return { name, object: true, isType: true, type: this.p.types.names.globalType(name) };
  }

  /** What the platform gives: by the name of its type, if it has one. */
  private ofPlatform(given: ts.Type, name: string): Reached {
    const ch = this.p.checker;
    const type = ch.getAwaitedType(ch.getNonNullableType(given)) ?? given;
    const s = type.getSymbol();
    const isNamed = s && s.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class) && !this.p.isOwn(s.declarations![0]!);
    return isNamed ? { name: this.p.types.nameOf(s), object: true, isType: true, type } : { name, object: true, type };
  }

  private way(from: ts.Expression, depth: number): Reached | undefined {
    if (depth > FAR) return undefined;
    const e = bare(from);
    const next = (x: ts.Expression): Reached | undefined => this.reached(x, depth + 1);
    if (ts.isAwaitExpression(e)) return next(e.expression);
    if (ts.isPropertyAccessExpression(e)) return this.part(next(e.expression), e.name.text) ?? this.ofProperty(e, depth);
    if (ts.isNewExpression(e)) {
      const made = next(e.expression);
      return made && { name: made.name, object: true };
    }
    if (ts.isCallExpression(e)) {
      const spec = e.arguments[0];
      const isImport = e.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(e.expression) && e.expression.text === 'require');
      if (isImport) return spec && ts.isStringLiteralLike(spec) && !/^[./]/.test(spec.text) ? { name: plain(spec.text), object: false } : undefined;
      // `express.Router` is a function and a type: a rule for the call comes first
      const f = this.way(e.expression, depth + 1);
      if (f?.name === 'util.promisify' && spec) return next(spec); // the same function without its callback
      const callee = f && this.is.has(`${f.name}()`) ? f : this.typed(f);
      const state = callee?.name === 'svelte/store.get' && spec ? this.stateOf(spec, depth + 1) : undefined;
      if (state) return { name: state, object: false };
      const sig = callee?.type?.getCallSignatures()[0];
      if (sig) return this.ofPlatform(sig.getReturnType(), `${callee!.name}()`);
      return callee && { name: `${callee.name}()`, object: true };
    }
    if (isAssignment(e)) return next(e.right);
    if (!ts.isIdentifier(e)) return undefined;
    const s = this.behind(this.p.checker.getSymbolAtLocation(e));
    const d = s?.declarations?.[0];
    if (!d) return { name: e.text, object: false };
    if (!this.p.isOwn(d) || this.p.variableOf(s)?.changes) return undefined;
    return ofImport(d) ?? this.ofDeclaration(d, depth);
  }

  /** The name of a variable that a library without types exports: `lib.config`. */
  variable(n: ts.Node): string | undefined {
    return ts.isExpression(n) ? this.way(n, 0)?.name : undefined;
  }

  /** SvelteKit: `$page` with the store `page` of `$app/stores` is the same as
   *  `page` of `$app/state`. */
  stateOf(store: ts.Expression, depth = 0): string | undefined {
    const name = this.way(store, depth)?.name ?? '';
    const [, of] = /^\$app\/stores\.(?:getStores\(\)\.)?(\w+)$/.exec(name) ?? [];
    return of && `$app/state.${of}`;
  }

  /** An import of a file of the project: what the file exports. */
  private behind(s: ts.Symbol | undefined): ts.Symbol | undefined {
    if (!s || !(s.flags & ts.SymbolFlags.Alias)) return s;
    const real = this.p.checker.getAliasedSymbol(s);
    const d = real.declarations?.[0];
    return d && this.p.isOwn(d) ? real : s;
  }

  private part(of: Reached | undefined, name: string): Reached | undefined {
    if (!of) return undefined;
    const full = name === 'default' ? of.name : `${this.p.models.madeBy(of.name) ?? of.name}.${name}`;
    const type = this.is.get(full);
    if (type !== undefined) return this.object(type);
    const s = of.type?.getProperty(name);
    const d = s?.valueDeclaration;
    return d ? this.ofPlatform(this.p.checker.getTypeOfSymbol(s), this.p.types.names.of(d)) : { name: full, object: of.object, isMethod: of.object };
  }

  /** `const pool = new Pool()`, `(pool: Pool) => …`, `private pool: Pool`,
   *  `const { pool } = db`, the parameter of a function that a library calls */
  private ofDeclaration(d: ts.Declaration, depth: number): Reached | undefined {
    if (ts.isBindingElement(d)) return ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken ? this.part(this.ofPattern(d.parent, depth), propertyName(d.propertyName ?? d.name) ?? '?') : undefined;
    if (!ts.isVariableDeclaration(d) && !ts.isParameter(d) && !ts.isPropertyDeclaration(d)) return undefined;
    const name = d.type && ts.isTypeReferenceNode(d.type) ? this.ofType(d.type.typeName) : undefined;
    if (name) return this.object(name);
    if (ts.isParameter(d)) {
      const given = this.given.get(d);
      return given === undefined ? undefined : this.object(given);
    }
    return d.initializer && this.reached(d.initializer, depth + 1);
  }

  /** What a pattern takes apart: `const { a } = x`, `({ a }) => …`. */
  private ofPattern(n: ts.ObjectBindingPattern, depth: number): Reached | undefined {
    return depth > FAR ? undefined : this.ofDeclaration(n.parent, depth + 1);
  }

  /** The types that a parameter has by the types of the libraries, and by the
   *  rules: the type itself, then those above it. */
  typesOf(d: ts.ParameterDeclaration): string[] {
    const given = this.given.get(d) ?? this.ofDeclaration(d, 0)?.name;
    if (given !== undefined) return [this.is.get(given) ?? given];
    const out: string[] = [];
    const add = (t: ts.Type, depth: number): void => {
      if (depth > 4) return;
      for (const s of [t.aliasSymbol, t.getSymbol()]) {
        const from = s?.declarations?.[0];
        if (!from || this.p.isOwn(from) || ts.isTypeLiteralNode(from)) continue;
        const name = this.p.types.nameOf(s);
        out.push(this.is.get(name) ?? name);
      }
      if (t.isUnionOrIntersection()) t.types.forEach((x) => add(x, depth + 1));
      else if (t.isClassOrInterface() || (t as ts.TypeReference).target?.isClassOrInterface?.()) {
        const of = t.isClassOrInterface() ? t : ((t as ts.TypeReference).target as ts.InterfaceType);
        for (const up of this.p.checker.getBaseTypes(of)) add(up, depth + 1);
      }
    };
    add(this.p.checker.getTypeAtLocation(d), 0);
    return [...new Set(out)];
  }

  /** The name of a type of a package. */
  ofType(n: ts.EntityName): string | undefined {
    if (ts.isQualifiedName(n)) {
      const left = this.ofType(n.left);
      return left && `${left}.${n.right.text}`;
    }
    const d = this.behind(this.p.checker.getSymbolAtLocation(n))?.declarations?.[0];
    return d && ofImport(d)?.name;
  }

  /** `this.pool`: by the declaration of the field, or by the constructor that sets it. */
  private ofProperty(e: ts.PropertyAccessExpression, depth: number): Reached | undefined {
    const d = this.p.checker.getSymbolAtLocation(e.name)?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return undefined;
    const known = this.ofDeclaration(d, depth);
    if (known) return known;
    const c = d.parent;
    if (!ts.isPropertyDeclaration(d) || !ts.isClassLike(c)) return undefined;
    const make = c.members.find(ts.isConstructorDeclaration);
    for (const st of make?.body?.statements ?? []) {
      const set = ts.isExpressionStatement(st) ? st.expression : undefined;
      if (!set || !ts.isBinaryExpression(set) || set.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (ts.isPropertyAccessExpression(set.left) && set.left.expression.kind === ts.SyntaxKind.ThisKeyword && set.left.name.text === e.name.text) {
        return this.reached(set.right, depth + 1);
      }
    }
    return undefined;
  }

  /** The library object that a property belongs to, when the types do not know
   *  it: `req.body`, `const { body } = req`. */
  ownerOf(at: ts.Node): string | undefined {
    let of: Reached | undefined;
    if (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) of = this.reached(at.expression);
    else if (ts.isBindingElement(at) && ts.isObjectBindingPattern(at.parent)) of = this.ofPattern(at.parent, 0);
    return of?.object ? of.name : undefined;
  }

  // ---- functions ----

  /** The library function that a call runs; undefined for code of the project. */
  callee(at: ts.CallExpression | ts.NewExpression): Callee | undefined {
    const e = bare(at.expression);
    const { names } = this.p.types;
    if (!ts.isPropertyAccessExpression(e) && !ts.isIdentifier(e)) return undefined;
    const s = this.p.symbolAt(ts.isPropertyAccessExpression(e) ? e.name : e);
    const d = s && (s.valueDeclaration ?? s.declarations?.[0]);
    const known = d && !this.p.isOwn(d) ? d : undefined;
    if (d && !known) {
      const from = ts.isIdentifier(e) ? (this.member(s) ?? this.reached(e)) : undefined;
      return from && !from.object ? { name: from.name } : undefined;
    }
    if (!known) {
      if (ts.isIdentifier(e)) return { name: this.reached(e)?.name ?? e.text };
      return this.method(e, e.name.text);
    }
    const sig = this.p.checker.getResolvedSignature(at)?.getDeclaration() as ts.Declaration | undefined;
    const from = sig && !this.p.isOwn(sig) && isNamed(sig) ? sig : known;
    return { name: names.of(from), object: ts.isPropertyAccessExpression(e) && this.isMethodOf(e.expression, from) ? e.expression : undefined };
  }

  /** The function gets the object in front of its name: it belongs to the type
   *  of the object, or it says which `this` it needs: `function text(this: Doc)`. */
  isMethodOf(object: ts.Expression, d: ts.Declaration): boolean {
    return this.p.types.names.isObjectMethod(d) || (takesThis(d) && !this.p.isHolder(object));
  }

  /** The name that a part of a library object has, when no types describe it. */
  partOf(of: ts.Expression, name: string): string | undefined {
    return this.part(this.reached(of), name)?.name;
  }

  /** The function of a library object that no types describe. */
  method(e: ts.PropertyAccessExpression | ts.ElementAccessExpression, name: string): Callee | undefined {
    const of = this.reached(e.expression);
    const f = this.part(of, name);
    // `event.fetch(…)` can be the function `fetch` itself
    return f && { name: f.name, object: of!.object && !f.isType ? e.expression : undefined };
  }

  /** The name of a component of a library; undefined for one of the project. */
  component(tag: ts.Expression): string | undefined {
    const e = bare(tag);
    const s = this.p.symbolAt(ts.isPropertyAccessExpression(e) ? e.name : e);
    const d = s?.declarations?.[0];
    if (d && this.p.isOwn(d)) return this.reached(e)?.name;
    return this.outside(d, e);
  }

  /** The name of the library function that an expression names. */
  outside(d: ts.Declaration | undefined, e: ts.Expression): string {
    const known = d && !this.p.isOwn(d) ? d : this.p.symbolAt(ts.isPropertyAccessExpression(e) ? e.name : e)?.declarations?.find((x) => !this.p.isOwn(x));
    const name = known && this.p.types.names.of(known);
    // `declare module '*.svelte'` says nothing about the file
    return name && !name.startsWith('*') ? name : (this.reached(e)?.name ?? e.getText());
  }

  /** The name for a call of a function that a library made: `const api =
   *  ofetch.create(); api('/users')` calls `ofetch.$Fetch`, and without types
   *  `ofetch.create()()`. '' when nothing says that it comes from a library. */
  valueName(sig: ts.Signature | undefined, from?: Reached): string {
    const d = sig?.getDeclaration() as ts.Declaration | undefined;
    const isOfType = d && !this.p.isOwn(d) && (ts.isCallSignatureDeclaration(d) || (ts.isFunctionTypeNode(d) && ts.isTypeAliasDeclaration(d.parent)));
    if (isOfType) return this.p.types.names.of(d);
    if (!from?.object) return '';
    return from.isType ? from.name : `${from.name}()`;
  }

  /** `const { fetch } = event`: the function of a library under a name of its own. */
  member(s: ts.Symbol): Reached | undefined {
    const d = s.valueDeclaration;
    if (!d || !ts.isBindingElement(d) || !ts.isObjectBindingPattern(d.parent)) return undefined;
    const key = propertyName(d.propertyName ?? d.name);
    const p = key === undefined ? undefined : this.p.checker.getTypeAtLocation(d.parent).getProperty(key);
    const from = p?.valueDeclaration;
    if (!from || this.p.isOwn(from)) return undefined;
    return { name: this.p.types.names.of(from), object: false, isMethod: this.p.types.names.isObjectMethod(from) };
  }
}

function takesThis(d: ts.Declaration): boolean {
  const first = ts.isFunctionLike(d) ? d.parameters[0] : undefined;
  return first?.name.getText() === 'this' && first.type?.kind !== ts.SyntaxKind.VoidKeyword;
}

function ofImport(d: ts.Declaration): Reached | undefined {
  let n: ts.Node = d;
  while (!ts.isSourceFile(n) && !ts.isImportDeclaration(n) && !ts.isImportEqualsDeclaration(n)) n = n.parent;
  if (ts.isSourceFile(n)) return undefined;
  const from = ts.isImportDeclaration(n) ? n.moduleSpecifier : ts.isExternalModuleReference(n.moduleReference) ? n.moduleReference.expression : undefined;
  if (!from || !ts.isStringLiteralLike(from) || /^[./]/.test(from.text)) return undefined;
  const name = ts.isImportSpecifier(d) ? (d.propertyName ?? d.name).text : 'default';
  return { name: plain(from.text) + (name === 'default' ? '' : `.${name}`), object: false };
}
