// The address of an HTTP request, as far as the code says it: the constant text,
// and the values that stand in it: `${API}/users/${id}?q=${q}`.
import ts from 'typescript';
import { canonPath } from '../http.js';
import { bare, type FunctionNode, type Project } from './project.js';
import { HOLE } from './texts.js';
import { resultsOf, type Shapes } from './shapes.js';

/** A constant text, or an expression whose value only a run knows. */
export type Piece = string | Hole;

interface Hole {
  readonly expr: ts.Expression;
}

/** What the parameters of a function are at the call that the search follows. */
type Given = ReadonlyMap<ts.Symbol, readonly Piece[]>;

/** A value in the address: in the path, or under a name in the query. */
export interface InAddress {
  readonly hole: Hole;
  readonly place: 'path' | 'query';
  /** undefined in the query: the value is the whole query */
  readonly name?: string;
}

interface Address {
  /** the canonical path; it starts with `/{}` when the base is not known */
  readonly path: string;
  /** `orders:8080`; `/` when the address has no host; empty when it is not known */
  readonly host: string;
  readonly values: readonly InAddress[];
}

/** The server that gave the page. */
const SAME_HOST = '/';

const DEPTH = 10;

/** Functions that a server undoes, or that change nothing. */
const SAME = new Set(['String', 'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI']);
const SCHEME = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const SITE = /^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)/i;

export class Addresses {
  constructor(
    private readonly p: Project,
    private readonly shapes: Shapes,
  ) {}

  pieces(e0: ts.Expression, given?: Given, depth = 0): Piece[] {
    const e = bare(e0);
    const hole: Piece[] = [{ expr: e }];
    if (depth > DEPTH) return hole;
    const next = (x: ts.Expression): Piece[] => this.pieces(x, given, depth + 1);
    const t = this.p.checker.getTypeAtLocation(e);
    if (t.isStringLiteral() || t.isNumberLiteral()) return [String(t.value)];
    if (ts.isAwaitExpression(e)) return next(e.expression);
    if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.flatMap((s) => [...next(s.expression), s.literal.text])];
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return [...next(e.left), ...next(e.right)];
      if (op !== ts.SyntaxKind.BarBarToken && op !== ts.SyntaxKind.QuestionQuestionToken) return hole;
      return [e.left, e.right].map(next).find(hasText) ?? hole;
    }
    if (ts.isConditionalExpression(e)) {
      const is = this.isTrue(e.condition, next);
      if (is !== undefined) return next(is ? e.whenTrue : e.whenFalse);
    }
    if (ts.isConditionalExpression(e)) return oneOf(next(e.whenTrue), next(e.whenFalse)) ?? hole;
    if (ts.isIdentifier(e)) {
      const s = this.p.symbolAt(e);
      const known = s && given?.get(s);
      if (known) return [...known];
    }
    const caller = this.shapes.fromCaller(e);
    if (caller) return caller === 'nothing' ? [] : next(caller);
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const from = this.p.fixed.startOf(e) ?? this.inObject(e);
      const pieces = from && this.pieces(from, given, depth + 1);
      if (pieces && (hasText(pieces) || pieces.every(isText))) return pieces;
      if (ts.isPropertyAccessExpression(e) && /^(href|pathname)$/.test(e.name.text)) return this.ofUrl(e.expression, given, depth) ?? hole;
      return this.ofUrl(e, given, depth) ?? hole;
    }
    if (ts.isNewExpression(e)) return this.ofUrl(e, given, depth) ?? hole;
    return ts.isCallExpression(e) ? (this.ofCall(e, given, depth) ?? hole) : hole;
  }

  /** What a condition on a text or on a parameter says, when the code shows it:
   *  `path.startsWith('/')`, `query`. */
  private isTrue(e0: ts.Expression, read: (e: ts.Expression) => Piece[]): boolean | undefined {
    const e = bare(e0);
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      const is = this.isTrue(e.operand, read);
      return is === undefined ? undefined : !is;
    }
    if (this.shapes.isNothing(e)) return false;
    if (ts.isObjectLiteralExpression(this.shapes.origin(e))) return true;
    const f = ts.isCallExpression(e) ? bare(e.expression) : undefined;
    if (!f || !ts.isCallExpression(e) || !ts.isPropertyAccessExpression(f)) return undefined;
    const [arg] = e.arguments;
    const start = (x: ts.Expression): string | undefined => {
      const [first] = read(x);
      return first !== undefined && isText(first) && first !== '' ? first : undefined;
    };
    if (f.name.text === 'startsWith' && arg) {
      const [text, begin] = [start(f.expression), read(arg)];
      return text !== undefined && begin.length === 1 && isText(begin[0]!) && text.length >= begin[0].length ? text.startsWith(begin[0]) : undefined;
    }
    const test = f.name.text === 'test' && arg ? atStart(f.expression) : undefined;
    const text = test && start(arg!);
    return test && text !== undefined ? test.test(text) : undefined;
  }

  /** `API.users` of `const API = { users: '/users' }` */
  private inObject(e: ts.Expression): ts.Expression | undefined {
    const d = ts.isPropertyAccessExpression(e) ? this.p.symbolAt(e.name)?.valueDeclaration : undefined;
    return d && ts.isPropertyAssignment(d) && this.p.isOwn(d) ? d.initializer : undefined;
  }

  /** `new URL(path, base)`, also under a name. */
  private ofUrl(e: ts.Expression, given: Given | undefined, depth: number): Piece[] | undefined {
    const made = this.shapes.origin(e);
    if (!ts.isNewExpression(made) || made.expression.getText() !== 'URL') return undefined;
    const [at, base] = made.arguments ?? [];
    if (!at) return undefined;
    const path = this.pieces(at, given, depth + 1);
    if (!base || SCHEME.test(textOf(path))) return path;
    const before = this.pieces(base, given, depth + 1);
    if (!textOf(path).startsWith('/')) return [...cutToFolder(before), ...path];
    // only the host of the base counts
    const host = SITE.exec(textOf(before))?.[0];
    if (host !== undefined && !host.includes(HOLE)) return [host, ...path];
    return [before.find((x) => typeof x !== 'string') ?? { expr: base }, ...path];
  }

  private ofCall(e: ts.CallExpression, given: Given | undefined, depth: number): Piece[] | undefined {
    const f = bare(e.expression);
    const next = (x: ts.Expression): Piece[] => this.pieces(x, given, depth + 1);
    const [first] = e.arguments;
    if (ts.isIdentifier(f) && SAME.has(f.text) && first) return next(first);
    if (ts.isPropertyAccessExpression(f)) {
      if (/^(toString|trim)$/.test(f.name.text) && e.arguments.length === 0) return next(f.expression);
      const from = f.name.text === 'replace' && first ? atStart(first) : undefined;
      const by = from && e.arguments[1] && bare(e.arguments[1]);
      if (from && by && ts.isStringLiteralLike(by)) {
        const [start, ...others] = next(f.expression);
        return start !== undefined && isText(start) ? [start.replace(from, by.text), ...others] : [start ?? '', ...others];
      }
      const list = bare(f.expression);
      if (f.name.text === 'join' && ts.isArrayLiteralExpression(list) && !list.elements.some(ts.isSpreadElement)) {
        const between = first ? next(first) : [','];
        return list.elements.flatMap((x, i) => (i ? [...between, ...next(x)] : next(x)));
      }
    }
    const fn = this.shapes.functionOf(f);
    const results = fn ? resultsOf(fn) : [];
    if (!fn || results.length !== 1) return undefined;
    const pieces = this.pieces(results[0]!, this.givenTo(fn, e.arguments, next), depth + 1);
    return hasText(pieces) ? pieces : undefined;
  }

  private givenTo(fn: FunctionNode, args: readonly ts.Expression[], read: (e: ts.Expression) => Piece[]): Given {
    const out = new Map<ts.Symbol, readonly Piece[]>();
    fn.parameters.forEach((x, i) => {
      const s = ts.isIdentifier(x.name) ? this.p.symbolAt(x.name) : undefined;
      const value = args[i] ?? x.initializer;
      if (s && value) out.set(s, read(value));
    });
    return out;
  }
}

/** `/^\/+/`: a pattern that looks only at the start of a text */
function atStart(e0: ts.Expression): RegExp | undefined {
  const e = bare(e0);
  const m = ts.isRegularExpressionLiteral(e) ? /^\/(\^.*)\/(i?)$/.exec(e.text) : null;
  if (!m || m[1]!.includes('$')) return undefined;
  try {
    return new RegExp(m[1]!, m[2]);
  } catch {
    return undefined;
  }
}

const isText = (x: Piece): x is string => typeof x === 'string';
const hasText = (all: readonly Piece[]): boolean => all.some((x) => isText(x) && x !== '');
const textOf = (all: readonly Piece[]): string => all.map((x) => (isText(x) ? x : HOLE)).join('');

/** `query ? `?${query}` : ''` adds something at the end, or nothing. */
function oneOf(a: readonly Piece[], b: readonly Piece[]): Piece[] | undefined {
  if (textOf(a) === textOf(b)) return [...a];
  const [less, more] = textOf(a) === '' ? [a, b] : [b, a];
  return textOf(less) === '' && hasText(more) ? [...more] : undefined;
}

/** `https://a/v1/users` is `https://a/v1/` for a path without a `/` in front. */
function cutToFolder(all: readonly Piece[]): Piece[] {
  const last = all.at(-1);
  if (last === undefined || !isText(last)) return [...all, '/'];
  const site = all.length === 1 ? (SITE.exec(last)?.[0] ?? '') : '';
  const folder = last.slice(site.length).replace(/[^/]*$/, '');
  return [...all.slice(0, -1), site + (folder || '/')];
}

/** The base of a client and the address of its request: one `/` stands between them. */
export function withBase(base: readonly Piece[], address: readonly Piece[]): Piece[] {
  if (!base.length || SCHEME.test(textOf(address))) return [...address];
  const [first, ...others] = address;
  const start = first !== undefined && isText(first) ? [first.replace(/^\/+/, ''), ...others] : address;
  const end = base.at(-1)!;
  return [...base.slice(0, -1), ...(isText(end) ? [end.replace(/\/+$/, '')] : [end]), '/', ...start];
}

/** undefined: no constant part of the address is known. */
export function readAddress(pieces: readonly Piece[]): Address | undefined {
  const values: InAddress[] = [];
  let text = '';
  for (const x of pieces) {
    if (isText(x)) {
      text += text.endsWith(HOLE) && !text.slice(0, -HOLE.length).includes('/') && /^[^/?#:.]/.test(x) ? `/${x}` : x;
      continue;
    }
    const at = text.search(/[?#]/);
    if (at >= 0) {
      const last = /[?&]([^?&=]*)(=?)[^?&]*$/.exec(text);
      const name = last?.[2] && !last[1]!.includes(HOLE) ? decoded(last[1]!) : undefined;
      if (text[at] === '?') values.push({ hole: x, place: 'query', name });
    } else if (/[^/:]\/|^\/(?!\/)/.test(text)) {
      values.push({ hole: x, place: 'path' });
    }
    text += HOLE;
  }
  const path = canonPath(text);
  const authority = SITE.exec(text)?.[1];
  const isKnown = /[^/{}*]/.test(path) || (authority !== undefined ? authority !== HOLE : /^\/?(?:[?#]|$)/.test(text) && text !== '');
  if (!isKnown) return undefined;
  const host = authority !== undefined ? (authority.includes(HOLE) ? '' : authority.toLowerCase()) : text.startsWith(HOLE) ? '' : SAME_HOST;
  return { path, host, values };
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
