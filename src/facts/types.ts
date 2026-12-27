// What the facts say of a type: its class, and a name.
import ts from 'typescript';
import { TypeClass } from '../flowir/pb.js';
import { LIST, NO_TYPE, NUMBER, OBJECT, TEXT, YES_NO, type TypeFact } from './ir.js';
import { Names } from './names.js';
import { Written } from './written.js';
import { isMember, type CodeNode, type FunctionNode, type Project } from './project.js';

const F = ts.TypeFlags;
const BYTES = new Set(['Buffer', 'Uint8Array', 'ArrayBuffer', 'Uint8ClampedArray', 'SharedArrayBuffer', 'DataView']);
const LISTS = new Set(['Set', 'ReadonlySet', 'WeakSet', 'Iterable', 'AsyncIterable', 'Generator', 'AsyncGenerator', 'Iterator',
  'IterableIterator', 'AsyncIterableIterator', 'ArrayIterator', 'MapIterator', 'SetIterator', 'IteratorObject', 'NodeList', 'HTMLCollection']);
const MAPS = new Set(['Map', 'WeakMap', 'ReadonlyMap', 'URLSearchParams', 'Headers', 'FormData']);
const PROMISES = new Set(['Promise', 'PromiseLike']);
/** Library objects that show no text of their own. */
const NO_TEXT = new Set(['Date', 'AbortSignal', 'AbortController']);

export class Types {
  readonly names: Names;
  readonly written: Written;
  /** the names of the types whose values can hold no text */
  readonly textFree = new Set<string>(['number', 'boolean']);
  private readonly known = new Map<ts.Type, TypeFact>();

  constructor(private readonly p: Project) {
    this.names = new Names(p.checker);
    this.written = new Written(p);
  }

  /** The type of the value. A number that only a type promises can be a text. */
  at(n: ts.Node): TypeFact {
    const t = this.said(n);
    return isPlain(t) && !this.written.number(n) ? TEXT : t;
  }

  /** What the code says of the type. */
  said(n: ts.Node): TypeFact {
    return this.of(this.p.checker.getTypeAtLocation(n));
  }

  of(t: ts.Type | undefined): TypeFact {
    if (!t) return NO_TYPE;
    let f = this.known.get(t);
    if (!f) {
      this.known.set(t, NO_TYPE); // a type can hold itself
      f = this.make(t);
      this.known.set(t, f);
    }
    return f;
  }

  ofResult(n: FunctionNode): TypeFact {
    if (ts.isConstructorDeclaration(n)) return NO_TYPE;
    const s = this.p.checker.getSignatureFromDeclaration(n);
    const t = this.of(s && this.p.checker.getReturnTypeOfSignature(s));
    return t.cls === TypeClass.NUMBER ? TEXT : t;
  }

  /** The type of `this` in a function. */
  ofThis(owner: CodeNode): TypeFact {
    if (!isMember(owner)) return OBJECT;
    let n: ts.Node = owner;
    while (!ts.isClassLike(n)) n = n.parent;
    const c = this.p.classes.get(n)!;
    return { cls: c.extended ? TypeClass.INTERFACE : TypeClass.STRUCT_POINTER, name: c.name };
  }

  /** The name of a class, an interface or a type alias. */
  nameOf(s: ts.Symbol): string {
    const d = s.declarations?.[0];
    if (!d) return s.name;
    const c = ts.isClassLike(d) ? this.p.classes.get(d) : undefined;
    if (c) return c.name;
    const own = this.p.pathOf(d.getSourceFile());
    return own ? `${own}:${s.name}` : this.names.ofType(d);
  }

  private make(t: ts.Type): TypeFact {
    const ch = this.p.checker;
    if (t.flags & F.StringLike) return TEXT;
    if (t.flags & (F.NumberLike | F.BigIntLike)) return NUMBER;
    if (t.flags & F.BooleanLike) return YES_NO;
    if (t.isUnion()) return this.union(t);
    if (t.flags & (F.TypeParameter | F.Index | F.IndexedAccess | F.Conditional | F.Substitution)) {
      const base = ch.getBaseConstraintOfType(t);
      return base && base !== t ? this.of(base) : NO_TYPE;
    }
    if (t.isIntersection()) {
      const all = t.types.map((x) => this.of(x));
      const scalar = all.find((f) => isScalar(f)); // string & { __brand: 'UserId' }
      if (scalar) return t.aliasSymbol ? { cls: scalar.cls, name: this.nameOf(t.aliasSymbol) } : scalar;
      return all.find((f) => f.cls === TypeClass.INTERFACE) ?? all[0] ?? NO_TYPE;
    }
    if (!(t.flags & F.Object)) return NO_TYPE;
    return this.object(t as ts.ObjectType);
  }

  private union(t: ts.UnionType): TypeFact {
    const all = t.types.filter((x) => !(x.flags & (F.Null | F.Undefined | F.Void))).map((x) => this.of(x));
    const first = all[0];
    if (!first) return NO_TYPE;
    if (all.every((f) => f.cls === first.cls)) {
      if (all.every((f) => f.name === first.name)) return first;
      if (isScalar(first)) return { cls: first.cls, name: first.cls === TypeClass.STRING ? 'string' : first.name };
      if (first.cls === TypeClass.COLLECTION) return LIST;
    }
    if (all.every(isScalar)) return all.some((f) => f.cls === TypeClass.STRING) ? TEXT : NUMBER;
    return NO_TYPE;
  }

  private object(t: ts.ObjectType): TypeFact {
    const ch = this.p.checker;
    if (ch.isArrayType(t) || ch.isTupleType(t)) return LIST;
    const s = t.getSymbol();
    const own = !!s?.declarations?.some((d) => this.p.isOwn(d));
    if (s && !own) {
      const arg = (): ts.Type | undefined => ch.getTypeArguments(t as ts.TypeReference)[0];
      if (PROMISES.has(s.name)) return this.of(arg());
      if (LISTS.has(s.name) || s.name === 'ReadonlyArray') return { cls: TypeClass.COLLECTION, name: this.nameOf(s) };
      if (MAPS.has(s.name)) return { cls: TypeClass.MAP, name: this.nameOf(s) };
      if (BYTES.has(s.name)) return { cls: TypeClass.BYTES, name: this.nameOf(s) };
    }
    if (t.getCallSignatures().length > 0) return { cls: TypeClass.FUNCTION, name: 'function' };
    if (!s || s.name.startsWith('__')) {
      const name = t.aliasSymbol ? this.nameOf(t.aliasSymbol) : 'object';
      return { cls: this.hasFunctions(t) ? TypeClass.INTERFACE : TypeClass.STRUCT_POINTER, name };
    }
    const name = this.nameOf(s);
    if (NO_TEXT.has(name)) this.textFree.add(name);
    const c = this.p.classOfType(t) ?? this.p.models?.classOf(name);
    if (c && !own) return { cls: c.extended ? TypeClass.INTERFACE : TypeClass.STRUCT_POINTER, name: c.name };
    // the object can be of a class below this one, or of another class with
    // the same methods
    const open = c ? c.extended : this.hasFunctions(t);
    return { cls: open ? TypeClass.INTERFACE : TypeClass.STRUCT_POINTER, name };
  }

  private hasFunctions(t: ts.Type): boolean {
    return t.getProperties().some((p) => p.flags & ts.SymbolFlags.Method || this.isFunctionProperty(p));
  }

  private isFunctionProperty(p: ts.Symbol): boolean {
    const d = p.valueDeclaration;
    return !!d && (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d)) && !!d.type && ts.isFunctionTypeNode(d.type);
  }
}

/** A number or a yes/no value: it holds no text. */
export function isPlain(f: TypeFact): boolean {
  return f.cls === TypeClass.NUMBER || f.cls === TypeClass.BOOL;
}

export function isScalar(f: TypeFact): boolean {
  return f.cls === TypeClass.STRING || f.cls === TypeClass.NUMBER || f.cls === TypeClass.BOOL;
}
