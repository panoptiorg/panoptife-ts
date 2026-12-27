// The text that an expression gives, as far as the code says it. `{}` stands for
// each part that only a run knows: `/users/${id}` is `/users/{}`.
import ts from 'typescript';
import { bare, functionIn, type Project } from './project.js';

export const HOLE = '{}';

/** How many names and calls the search follows. */
const DEPTH = 8;

/** Functions that change nothing which a path or a name shows. */
const SAME = new Set(['String', 'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI']);

export class Texts {
  constructor(private readonly p: Project) {}

  /** undefined: nothing of the text is known. */
  of(e0: ts.Expression, depth = 0): string | undefined {
    if (depth > DEPTH) return undefined;
    const e = bare(e0);
    const next = (x: ts.Expression): string | undefined => this.of(x, depth + 1);
    const caller = this.p.clients.shapes.fromCaller(e);
    if (caller) return caller === 'nothing' ? undefined : next(caller);
    const t = this.p.checker.getTypeAtLocation(e);
    if (t.isStringLiteral() || t.isNumberLiteral()) return String(t.value);
    if (ts.isTemplateExpression(e)) {
      return known(e.head.text + e.templateSpans.map((s) => (next(s.expression) ?? HOLE) + s.literal.text).join(''));
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return known((next(e.left) ?? HOLE) + (next(e.right) ?? HOLE));
      return op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken ? (next(e.left) ?? next(e.right)) : undefined;
    }
    if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
      const from = this.p.fixed.startOf(e) ?? this.inObject(e);
      if (from) return next(from);
      // new URL(…).href, .pathname
      return ts.isPropertyAccessExpression(e) && ts.isNewExpression(bare(e.expression)) ? next(e.expression) : undefined;
    }
    if (ts.isNewExpression(e)) return e.expression.getText() === 'URL' ? this.address(e.arguments ?? [], depth) : undefined;
    return ts.isCallExpression(e) ? this.ofCall(e, depth) : undefined;
  }

  /** `API.users` of `const API = { users: '/users' }` */
  private inObject(e: ts.Expression): ts.Expression | undefined {
    const d = ts.isPropertyAccessExpression(e) ? this.p.symbolAt(e.name)?.valueDeclaration : undefined;
    return d && ts.isPropertyAssignment(d) && this.p.isOwn(d) ? d.initializer : undefined;
  }

  /** `new URL(path, base)` */
  private address(args: readonly ts.Expression[], depth: number): string | undefined {
    const [at, base] = args;
    const path = at && this.of(at, depth + 1);
    if (path === undefined || !base || /^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
    const before = this.of(base, depth + 1) ?? HOLE;
    const site = /^([a-z][a-z0-9+.-]*:\/\/[^/]*)?/i.exec(before)![0] || (before.startsWith(HOLE) ? HOLE : '');
    return path.startsWith('/') ? site + path : `${before.replace(/[^/]*$/, '')}${path}`;
  }

  private ofCall(e: ts.CallExpression, depth: number): string | undefined {
    const f = bare(e.expression);
    if (ts.isIdentifier(f) && SAME.has(f.text) && e.arguments[0]) return this.of(e.arguments[0], depth + 1);
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'toUpperCase') return this.of(f.expression, depth + 1)?.toUpperCase();
    if (ts.isPropertyAccessExpression(f) && f.name.text === 'toString' && ts.isNewExpression(bare(f.expression))) return this.of(f.expression, depth + 1);
    const given = this.givenBy(f);
    return given && this.of(given, depth + 1);
  }

  /** The one expression that a function of the project gives back. */
  private givenBy(f: ts.Expression): ts.Expression | undefined {
    const d = this.p.symbolAt(ts.isPropertyAccessExpression(f) ? f.name : f)?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return undefined;
    const fn = functionIn(d) ?? (ts.isPropertyAssignment(d) ? bare(d.initializer) : d);
    if (!ts.isArrowFunction(fn) && !ts.isFunctionLike(fn)) return undefined;
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (!body) return undefined;
    if (!ts.isBlock(body)) return body as ts.Expression;
    const last = body.statements.length === 1 ? body.statements[0] : undefined;
    return last && ts.isReturnStatement(last) ? last.expression : undefined;
  }
}

/** A text of holes only says nothing. */
function known(text: string): string | undefined {
  return text.replaceAll(HOLE, '') ? text : undefined;
}
