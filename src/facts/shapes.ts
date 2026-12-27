// Reads the code of an expression without running it: what made an object, and
// what stands at a place of a call, such as `Arg(1).<object#method>`.
import ts from 'typescript';
import { field, item, ITEMS, type Part } from './ir.js';
import { bare, codeAround, functionIn, isFunctionNode, propertyName, type FunctionNode, type Project } from './project.js';

/** `Arg(1).<object#body>`: the argument, or the result, and the names from there. */
export interface Spot {
  readonly of: 'Arg' | 'Return';
  readonly index: number;
  readonly names: readonly string[];
}

/** What stands at a place: an expression, nothing, or it is not known. */
export type Found = ts.Expression | 'nothing' | 'unknown';

export type AnyCall = ts.CallExpression | ts.NewExpression;

/** How many names and calls the search follows. */
const DEPTH = 8;

export function spotOf(text: string): Spot | undefined {
  const m = /^(Arg|Return)\((\d+)\)(.*)$/.exec(text);
  return m ? { of: m[1] as Spot['of'], index: Number(m[2]), names: namesOf(m[3]!) } : undefined;
}

export const namesOf = (path: string): string[] => [...path.matchAll(/<object#([^>]+)>|\["([^"]+)"\]|(\{\})/g)].map((x) => (x[1] ?? x[2] ?? x[3])!);
/** The step of the code to the part with this name. A number is a place in a list, `{}` is each element. */
export const stepTo = (name: string): Part => (name === EACH ? ITEMS : /^\d+$/.test(name) ? item(name) : field(name));
/** In the place of a row: each element of a list. */
export const EACH = '{}';

/** An expression without `await`. */
export function awaited(e0: ts.Expression): ts.Expression {
  let e = bare(e0);
  while (ts.isAwaitExpression(e)) e = bare(e.expression);
  return e;
}

export class Shapes {
  /** What the parameters of a function are at the call that the search follows. */
  private readonly given = new Map<ts.Node, ts.Expression | undefined>();
  /** The search starts at a call and goes into the functions of the project. */
  private isInside = false;

  constructor(private readonly p: Project) {}

  /** Reads the code of a function for one call of it. */
  inside<T>(read: () => T): T {
    const before = [...this.given];
    const wasInside = this.isInside;
    this.isInside = true;
    try {
      return read();
    } finally {
      this.isInside = wasInside;
      this.given.clear();
      for (const [x, e] of before) this.given.set(x, e);
    }
  }

  /** Reads code as it is for all callers. */
  outside<T>(read: () => T): T {
    const wasInside = this.isInside;
    this.isInside = false;
    try {
      return read();
    } finally {
      this.isInside = wasInside;
    }
  }

  /** The parameters of the function have these values. */
  bind(params: readonly ts.ParameterDeclaration[], args: readonly ts.Expression[] | undefined): void {
    params.filter((x) => x.name.getText() !== 'this').forEach((x, i) => {
      const e = args?.[i];
      if (!x.dotDotDotToken && !args?.slice(0, i + 1).some(ts.isSpreadElement)) this.given.set(x, e);
    });
  }

  /** What the object of a method got when the code made it: `new Client('http://orders')`. */
  bindObject(object: ts.Expression): void {
    const made = this.origin(object);
    if (!ts.isNewExpression(made)) return;
    let c = this.p.classAt(bare(made.expression))?.node;
    let args: readonly ts.Expression[] | undefined = made.arguments;
    for (let i = 0; i < DEPTH && c; i++) {
      const make: ts.ConstructorDeclaration | undefined = c.members.find(ts.isConstructorDeclaration);
      const above = c.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (make) {
        this.bind(make.parameters, args);
        const call = make.body?.statements.map((s) => (ts.isExpressionStatement(s) ? s.expression : undefined))
          .find((e): e is ts.CallExpression => !!e && ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.SuperKeyword);
        args = call?.arguments;
      }
      c = above && this.p.classAt(bare(above))?.node;
    }
  }

  /** What a parameter is at the call. */
  valueOf(x: ts.ParameterDeclaration): ts.Expression | undefined {
    return this.given.get(x) ?? (this.given.has(x) ? x.initializer : undefined);
  }

  /** What the caller gave for a parameter, or for a part of one: `path`, `options.path`,
   *  `{ path }`. `nothing`: the call does not have it. undefined: this is no parameter, or
   *  the caller does not show it. */
  fromCaller(e0: ts.Expression): ts.Expression | 'nothing' | undefined {
    if (!this.isInside) return undefined;
    const e = bare(e0);
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return undefined;
    const d = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name)?.valueDeclaration;
    if (d && ts.isParameter(d) && this.given.has(d)) return this.given.get(d) ?? d.initializer ?? 'nothing';
    if (d && ts.isBindingElement(d)) return this.ofPattern(d);
    if (ts.isPropertyAccessExpression(e) && !(d && this.p.isOwn(d) && ts.isPropertyAssignment(d))) {
      const found = this.fromCaller(e.expression);
      const inside = found && found !== 'nothing' ? this.member(found, [e.name.text]) : found;
      return inside === 'unknown' ? undefined : inside;
    }
    return undefined;
  }

  /** `{ url, verb = 'GET' }` as a parameter */
  private ofPattern(d: ts.BindingElement): ts.Expression | 'nothing' | undefined {
    const name = d.dotDotDotToken || !ts.isObjectBindingPattern(d.parent) ? undefined : propertyName(d.propertyName ?? d.name);
    const from = d.parent.parent;
    if (name === undefined) return undefined;
    const of = ts.isParameter(from) ? (this.given.has(from) ? (this.given.get(from) ?? from.initializer ?? 'nothing') : undefined) : ts.isBindingElement(from) ? this.ofPattern(from) : undefined;
    if (!of) return undefined;
    const found = of === 'nothing' ? of : this.member(of, [name]);
    return found === 'nothing' ? (d.initializer ?? found) : found === 'unknown' ? undefined : found;
  }

  /** The expression that made the value: through names, fields and functions of
   *  the project that give one thing. */
  origin(e0: ts.Expression, depth = 0): ts.Expression {
    const e = awaited(e0);
    if (depth > DEPTH) return e;
    const caller = this.fromCaller(e);
    if (caller) return caller === 'nothing' ? e : this.origin(caller, depth + 1);
    const from = ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) ? this.startOf(e) : ts.isCallExpression(e) ? this.givenBy(e) : undefined;
    return from ? this.origin(from, depth + 1) : e;
  }

  /** The value that a name gets where it is made. */
  private startOf(e: ts.Identifier | ts.PropertyAccessExpression): ts.Expression | undefined {
    const s = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name);
    const d = s?.valueDeclaration ?? s?.declarations?.[0];
    if (!s || !d || !this.p.isOwn(d)) return undefined;
    if (ts.isVariableDeclaration(d)) return this.p.variableOf(s)?.changes ? undefined : d.initializer;
    if (ts.isPropertyAssignment(d)) return d.initializer;
    if (ts.isExportAssignment(d)) return d.expression;
    if (ts.isPropertyDeclaration(d)) return d.initializer ?? setByConstructor(d);
    // module.exports = …, exports.api = …
    if (ts.isPropertyAccessExpression(d) && ts.isBinaryExpression(d.parent) && d.parent.left === d) return d.parent.right;
    return undefined;
  }

  /** The one thing that the function of the project gives back. */
  private givenBy(call: ts.CallExpression): ts.Expression | undefined {
    const fn = this.functionOf(call.expression);
    const all = fn ? resultsOf(fn) : [];
    if (all.length !== 1) return undefined;
    if (this.isInside && fn && !fn.parameters.some((x) => this.given.has(x))) this.bind(fn.parameters, call.arguments);
    return all[0];
  }

  /** `save` of `const [save] = useMutation(X)`: the call, and the place of `save` in its result. */
  partOfCall(e0: ts.Expression): { readonly call: ts.CallExpression; readonly name: string } | undefined {
    const e = bare(e0);
    const d = ts.isIdentifier(e) ? this.p.symbolAt(e)?.valueDeclaration : undefined;
    if (!d || !ts.isBindingElement(d) || d.dotDotDotToken || !ts.isVariableDeclaration(d.parent.parent)) return undefined;
    const made = d.parent.parent.initializer && awaited(d.parent.parent.initializer);
    const name = ts.isArrayBindingPattern(d.parent) ? String(d.parent.elements.indexOf(d)) : propertyName(d.propertyName ?? d.name);
    return made && ts.isCallExpression(made) && name !== undefined ? { call: made, name } : undefined;
  }

  /** The function of the project that an expression names. */
  functionOf(e0: ts.Expression): FunctionNode | undefined {
    const e = bare(e0);
    if (isFunctionNode(e)) return e;
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return undefined;
    let d = this.p.symbolAt(ts.isIdentifier(e) ? e : e.name)?.valueDeclaration;
    if (d && ts.isShorthandPropertyAssignment(d)) d = this.p.checker.getShorthandAssignmentValueSymbol(d)?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return undefined;
    const from = functionIn(d) ?? (ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d) ? d.initializer && bare(d.initializer) : d);
    return from && isFunctionNode(from) && from.body ? from : undefined;
  }

  /** What stands at a place of a call. `before`: 1 when argument 0 is the object of the method. */
  at(call: AnyCall, spot: Spot, before: number): Found {
    const f = bare(call.expression);
    const e = spot.index < before ? (ts.isPropertyAccessExpression(f) ? f.expression : undefined) : call.arguments?.[spot.index - before];
    if (!e) return call.arguments?.some(ts.isSpreadElement) ? 'unknown' : 'nothing';
    if (ts.isSpreadElement(e)) return 'unknown';
    return this.member(e, spot.names);
  }

  /** All values at a place of a call, when the place can have `{}`: each element of a list. */
  each(call: AnyCall, spot: Spot, before: number): readonly Found[] {
    const upTo = spot.names.indexOf(EACH);
    if (upTo < 0) return [this.at(call, spot, before)];
    const list = this.at(call, { ...spot, names: spot.names.slice(0, upTo) }, before);
    return typeof list === 'string' ? [list] : this.eachIn(list, spot.names.slice(upTo));
  }

  /** The same for the parts of an object or of a list. */
  eachIn(e: ts.Expression, names: readonly string[]): readonly Found[] {
    const upTo = names.indexOf(EACH);
    if (upTo < 0) return [this.member(e, names)];
    const list = this.member(e, names.slice(0, upTo));
    if (typeof list === 'string') return [list];
    return this.elements(list).flatMap((x) => (typeof x === 'string' ? [x] : this.eachIn(x, names.slice(upTo + 1))));
  }

  /** `[a, b]`, and what the function in `list.map((x) => …)` gives. */
  private elements(e0: ts.Expression): readonly Found[] {
    const e = this.origin(e0);
    if (ts.isArrayLiteralExpression(e) && !this.isFilledLater(e0)) {
      return e.elements.flatMap((x) => (ts.isSpreadElement(x) ? this.elements(x.expression) : [x]));
    }
    const made = ts.isCallExpression(e) && ts.isPropertyAccessExpression(bare(e.expression)) && (bare(e.expression) as ts.PropertyAccessExpression).name.text === 'map';
    const fn = made && e.arguments[0] ? this.functionOf(e.arguments[0]) : undefined;
    const all = fn ? resultsOf(fn) : [];
    return all.length ? all : ['unknown'];
  }

  /** The list whose elements a parameter gets: `orders` in `orders.map((x) => …)`. */
  listOfParameter(e0: ts.Expression): ts.Expression | undefined {
    const e = bare(e0);
    const d = ts.isIdentifier(e) ? this.p.symbolAt(e)?.valueDeclaration : undefined;
    const call = d && ts.isParameter(d) && d.parent.parameters[0] === d ? d.parent.parent : undefined;
    const f = call && ts.isCallExpression(call) && call.arguments[0] === d!.parent ? bare(call.expression) : undefined;
    return f && ts.isPropertyAccessExpression(f) && /^(map|flatMap|forEach)$/.test(f.name.text) ? f.expression : undefined;
  }

  /** The part of an object under these names. */
  member(e: ts.Expression, names: readonly string[]): Found {
    const [name, ...others] = names;
    if (name === undefined) return this.fromCaller(e) ?? e;
    const found = this.property(e, name, 0);
    return typeof found === 'string' ? found : this.member(found, others);
  }

  private property(e0: ts.Expression, name: string, depth: number): Found {
    const e = this.origin(e0);
    if (this.isNothing(e)) return 'nothing';
    if (depth > DEPTH) return 'unknown';
    if (ts.isBinaryExpression(e) && /^(\|\||\?\?)$/.test(e.operatorToken.getText())) {
      const first = this.property(e.left, name, depth + 1);
      return this.isNothing(this.origin(e.left)) ? this.property(e.right, name, depth + 1) : first;
    }
    if (!ts.isObjectLiteralExpression(e)) return 'unknown';
    const later = this.setLater(e0, name);
    if (later) return later;
    let open = this.isFilledLater(e0);
    for (const m of [...e.properties].reverse()) {
      if (ts.isSpreadAssignment(m)) {
        const inside = this.property(m.expression, name, depth + 1);
        if (typeof inside !== 'string') return inside;
        open ||= inside === 'unknown';
      } else if (propertyName(m.name) === name) {
        return ts.isPropertyAssignment(m) ? m.initializer : ts.isShorthandPropertyAssignment(m) ? m.name : 'unknown';
      } else open ||= propertyName(m.name) === undefined;
    }
    return open ? 'unknown' : 'nothing';
  }

  /** null, undefined, or a parameter that the call does not give */
  isNothing(e0: ts.Expression): boolean {
    const e = bare(e0);
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return true;
    const caller = this.fromCaller(e);
    return caller === 'nothing' || (!!caller && this.isNothing(caller));
  }

  /** `if (body) options.body = JSON.stringify(body)`, when it is the one place that does it */
  private setLater(e0: ts.Expression, name: string): ts.Expression | undefined {
    const e = awaited(e0);
    const s = this.isInside && ts.isIdentifier(e) ? this.p.symbolAt(e) : undefined;
    const d = s?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d)) return undefined;
    const all = assignmentsIn(codeAround(d)).filter(({ left }) => ts.isPropertyAccessExpression(left) && left.name.text === name && ts.isIdentifier(left.expression) && this.p.symbolAt(left.expression) === s);
    return all.length === 1 ? all[0]!.right : undefined;
  }

  /** `const options = {}; options.method = 'POST'` */
  private isFilledLater(e0: ts.Expression): boolean {
    const e = awaited(e0);
    const s = ts.isIdentifier(e) ? this.p.symbolAt(e) : undefined;
    return !!s && !!this.p.variableOf(s)?.grows;
  }

  /** The names that the declared type of an object has. */
  fieldsOf(e: ts.Node): string[] {
    const type = this.p.checker.getNonNullableType(this.p.checker.getTypeAtLocation(e));
    const F = ts.TypeFlags;
    if (type.flags & (F.Any | F.Unknown | F.StringLike | F.NumberLike | F.BooleanLike) || this.p.checker.isArrayLikeType(type)) return [];
    const from = type.getSymbol()?.declarations?.[0];
    if (from && !this.p.isOwn(from)) return [];
    const isData = (s: ts.Symbol): boolean => !(s.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor));
    return type.getProperties().filter(isData).map((s) => s.name).slice(0, MOST_FIELDS);
  }
}

const MOST_FIELDS = 40;

/** `{ a, b: 1 }`, without parts of another object. */
export const isPlainObject = (e: ts.Expression): boolean => ts.isObjectLiteralExpression(e) && !e.properties.some(ts.isSpreadAssignment);

/** What a function gives back, at each `return`. */
export function resultsOf(fn: FunctionNode): ts.Expression[] {
  const { body } = fn;
  if (!body) return [];
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const out: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isReturnStatement(n)) {
      if (n.expression && codeAround(n) === fn) out.push(n.expression);
    } else if (!isFunctionNode(n) && !ts.isClassLike(n)) ts.forEachChild(n, visit);
  };
  visit(body);
  return out;
}

/** `constructor() { this.http = axios.create() }` */
function setByConstructor(d: ts.PropertyDeclaration): ts.Expression | undefined {
  const c = d.parent;
  const name = propertyName(d.name);
  const make = ts.isClassLike(c) ? c.members.find(ts.isConstructorDeclaration) : undefined;
  for (const st of make?.body?.statements ?? []) {
    const set = ts.isExpressionStatement(st) ? st.expression : undefined;
    if (!set || !ts.isBinaryExpression(set) || set.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
    if (ts.isPropertyAccessExpression(set.left) && set.left.expression.kind === ts.SyntaxKind.ThisKeyword && set.left.name.text === name) return set.right;
  }
  return undefined;
}

/** `x = …` in a function, also in functions inside of it */
export function assignmentsIn(n: ts.Node): ts.BinaryExpression[] {
  const out: ts.BinaryExpression[] = [];
  const visit = (x: ts.Node): void => {
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken) out.push(x);
    ts.forEachChild(x, visit);
  };
  visit(n);
  return out;
}
