// What a condition tells about a value: after `if (x === 'asc')` or
// `if (ROLES.includes(x))` it is one of some constants, and after
// `if (typeof x === 'number')` it holds no text.
import ts from 'typescript';
import { NUMBER, YES_NO, type TypeFact } from './ir.js';
import { bare, type Project } from './project.js';

const K = ts.SyntaxKind;

export interface Said {
  readonly of: ts.Expression;
  /** it is so when the condition has this value */
  readonly when: boolean;
  /** absent: it is a constant, or one of several constants */
  readonly type?: TypeFact;
}

/** Methods that are true only for an element of the list or a key of the map. */
const MEMBER = new Set(['includes', 'has']);
const EQUAL = new Set([K.EqualsEqualsToken, K.EqualsEqualsEqualsToken]);
const NOT_EQUAL = new Set([K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken]);

export class Tests {
  constructor(private readonly p: Project) {}

  of(e0: ts.Expression): Said | undefined {
    const e = bare(e0);
    if (ts.isCallExpression(e)) return this.member(e);
    if (!ts.isBinaryExpression(e)) return undefined;
    const op = e.operatorToken.kind;
    const left = bare(e.left);
    const right = bare(e.right);
    if (op === K.InKeyword) return this.p.fixed.table(right) ? { of: left, when: true } : undefined;
    const place = this.placeIn(left);
    if (place) {
      // ROLES.indexOf(x) !== -1, >= 0, > -1
      const at = right.getText().replace(/\s/g, '');
      const isThere = at === '-1' ? (NOT_EQUAL.has(op) || op === K.GreaterThanToken ? true : EQUAL.has(op) ? false : undefined)
        : at === '0' ? (op === K.GreaterThanEqualsToken ? true : op === K.LessThanToken ? false : undefined) : undefined;
      return isThere === undefined ? undefined : { of: place, when: isThere };
    }
    if (!EQUAL.has(op) && !NOT_EQUAL.has(op)) return undefined;
    const when = EQUAL.has(op);
    return this.equal(left, right, when) ?? this.equal(right, left, when);
  }

  /** What `x === c` tells about `x`. */
  equal(x0: ts.Expression, c: ts.Expression, when: boolean): Said | undefined {
    const x = bare(x0);
    if (!this.p.fixed.isConstant(c)) return undefined;
    if (!ts.isTypeOfExpression(x)) return this.p.fixed.isConstant(x) ? undefined : { of: x, when };
    const name = bare(c);
    if (!ts.isStringLiteralLike(name)) return undefined;
    const type = name.text === 'number' || name.text === 'bigint' ? NUMBER : name.text === 'boolean' ? YES_NO : undefined;
    return type && { of: bare(x.expression), when, type };
  }

  private member(e: ts.CallExpression): Said | undefined {
    const f = bare(e.expression);
    const [first, second] = e.arguments;
    if (!ts.isPropertyAccessExpression(f) || !first) return undefined;
    const name = f.name.text;
    if (MEMBER.has(name)) return this.p.fixed.list(f.expression) ? { of: bare(first), when: true } : undefined;
    if (name === 'hasOwnProperty') return this.p.fixed.table(f.expression) ? { of: bare(first), when: true } : undefined;
    const isOwn = second && (f.getText() === 'Object.hasOwn' || f.getText().endsWith('.hasOwnProperty.call'));
    return isOwn && this.p.fixed.table(first) ? { of: bare(second), when: true } : undefined;
  }

  /** `x` in `ROLES.indexOf(x)`. */
  private placeIn(e: ts.Expression): ts.Expression | undefined {
    if (!ts.isCallExpression(e)) return undefined;
    const f = bare(e.expression);
    if (!ts.isPropertyAccessExpression(f) || f.name.text !== 'indexOf' || !e.arguments[0]) return undefined;
    return this.p.fixed.list(f.expression) ? bare(e.arguments[0]) : undefined;
  }
}
