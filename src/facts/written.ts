// What the code itself makes. A type does not exist when the program runs:
// `req.body as Page` says that `limit` is a number, and a request can still put
// a text there. So a number, a yes/no value or a constant counts only when an
// expression gives it. Its mark then goes with the value.
import ts from 'typescript';
import { bare, type Project } from './project.js';

const K = ts.SyntaxKind;
const F = ts.TypeFlags;
const PLAIN = F.NumberLike | F.BigIntLike | F.BooleanLike;
/** The pipes of NestJS that convert a parameter, or answer with an error. */
const CONVERTS = new Set(['ParseIntPipe', 'ParseFloatPipe', 'ParseBoolPipe']);
/** How many constants can stand for each other. */
const DEPTH = 8;

const isConstAssertion = (e: ts.Expression): boolean => ts.isAsExpression(e) && ts.isConstTypeReference(e.type);

export class Written {
  constructor(private readonly p: Project) {}

  /** Is the text, the number or the yes/no value of the expression in the code? */
  constant(e0: ts.Node, depth = 0): boolean {
    if (depth > DEPTH || !ts.isExpression(e0)) return false;
    const e = bare(e0);
    if (e !== e0 && this.isCast(e0)) return false;
    if (ts.isLiteralExpression(e) || e.kind === K.TrueKeyword || e.kind === K.FalseKeyword) return true;
    if (ts.isPrefixUnaryExpression(e)) return this.constant(e.operand, depth + 1);
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e) && !ts.isElementAccessExpression(e)) return false;
    const d = this.p.symbolAt(ts.isPropertyAccessExpression(e) ? e.name : ts.isElementAccessExpression(e) ? e.argumentExpression : e)?.valueDeclaration;
    if (!d) return false;
    if (ts.isEnumMember(d)) return true;
    if (!this.p.isOwn(d)) return this.isInLibrary(e);
    if (ts.isVariableDeclaration(d)) return this.isConst(d) && !!d.initializer && this.constant(d.initializer, depth + 1);
    if (!ts.isVariableDeclaration(d) && !isFixed(d)) return false;
    if (ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) return !!d.initializer && this.constant(d.initializer, depth + 1);
    if (!ts.isShorthandPropertyAssignment(d)) return false;
    const from = this.p.checker.getShorthandAssignmentValueSymbol(d)?.valueDeclaration;
    return !!from && ts.isVariableDeclaration(from) && this.isConst(from) && !!from.initializer && this.constant(from.initializer, depth + 1);
  }

  /** Does an expression make the number or the yes/no value? */
  number(n: ts.Node, depth = 0): boolean {
    if (depth > DEPTH) return false;
    if (ts.isVariableDeclaration(n)) return this.isConst(n) && !n.type && !!n.initializer && this.number(n.initializer, depth + 1);
    if (ts.isParameter(n)) return isConverted(n);
    if (!ts.isExpression(n) || this.isCast(n) || !this.isPlain(n)) return false;
    const e = bare(n);
    if (ts.isLiteralExpression(e) || e.kind === K.TrueKeyword || e.kind === K.FalseKeyword) return true;
    if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) return true;
    if (ts.isAwaitExpression(e)) return this.number(e.expression, depth + 1);
    if (ts.isConditionalExpression(e)) return this.number(e.whenTrue, depth + 1) && this.number(e.whenFalse, depth + 1);
    if (ts.isBinaryExpression(e)) return this.binary(e, depth + 1);
    if (ts.isCallExpression(e)) return this.call(e);
    // `x.length`: with a cast, `x` can be another object
    if (ts.isPropertyAccessExpression(e)) return this.isInLibrary(e) || this.constant(e);
    if (!ts.isIdentifier(e)) return false;
    const d = this.p.symbolAt(e)?.valueDeclaration;
    return !!d && (this.p.isOwn(d) ? ts.isVariableDeclaration(d) && this.number(d, depth + 1) : true);
  }

  private binary(e: ts.BinaryExpression, depth: number): boolean {
    const op = e.operatorToken.kind;
    const right = (): boolean => this.number(e.right, depth);
    if (op === K.EqualsToken || op === K.CommaToken) return right();
    // a text on one side makes a text
    const isEither = op === K.PlusToken || op === K.PlusEqualsToken || op === K.BarBarToken || op === K.AmpersandAmpersandToken || op === K.QuestionQuestionToken
      || op === K.BarBarEqualsToken || op === K.AmpersandAmpersandEqualsToken || op === K.QuestionQuestionEqualsToken;
    return !isEither || (this.number(e.left, depth) && right());
  }

  /** The program's own function gives what its code gives. That it says yes or
   *  no is what makes it a check. */
  private call(e: ts.CallExpression): boolean {
    const d = this.p.checker.getResolvedSignature(e)?.declaration;
    if (d && this.p.isOwn(d)) return !!(this.typeOf(e).flags & F.BooleanLike) || this.typeOf(e).isUnion() && this.isYesNo(this.typeOf(e));
    return this.ofLibrary(d);
  }

  private isYesNo(t: ts.Type): boolean {
    return !t.isUnion() ? !!(t.flags & F.BooleanLike) : t.types.every((x) => !!(x.flags & F.BooleanLike));
  }

  /** The library says the type by itself. With `get<number>()`, the caller says it. */
  private ofLibrary(d: ts.Declaration | ts.JSDocSignature | undefined): boolean {
    if (!d || this.p.isOwn(d)) return false;
    const type = (d as Partial<ts.SignatureDeclaration>).type;
    return !type || !this.isOfCaller(type);
  }

  /** `Number.MAX_VALUE`, `constants.O_RDONLY`: the value itself is one of the
   *  library, and not only its type. */
  private isInLibrary(e0: ts.Expression): boolean {
    let e = bare(e0);
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = bare(e.expression);
    const d = ts.isIdentifier(e) ? this.p.symbolAt(e)?.declarations?.[0] : undefined;
    return !!d && !this.p.isOwn(d);
  }

  private isOfCaller(n: ts.Node): boolean {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)) {
      const s = this.p.checker.getSymbolAtLocation(n.typeName);
      if (s && s.flags & ts.SymbolFlags.TypeParameter) return true;
    }
    return !!ts.forEachChild(n, (x) => this.isOfCaller(x) || undefined);
  }

  private isPlain(e: ts.Expression): boolean {
    const t = this.typeOf(e);
    return t.isUnion() ? t.types.every((x) => !!(x.flags & (PLAIN | F.Null | F.Undefined | F.Void))) : !!(t.flags & PLAIN);
  }

  private typeOf(e: ts.Expression): ts.Type {
    return this.p.checker.getTypeAtLocation(e);
  }

  /** `x as number`: only a promise. `'a' as const` is none. */
  private isCast(n: ts.Node): boolean {
    for (let e = n as ts.Expression; ; e = (e as ts.AsExpression).expression) {
      if (ts.isTypeAssertionExpression(e) || (ts.isAsExpression(e) && !isConstAssertion(e))) return !this.sameInside(e.expression);
      if (!ts.isParenthesizedExpression(e) && !ts.isNonNullExpression(e) && !ts.isAsExpression(e) && !ts.isSatisfiesExpression(e)) return false;
    }
  }

  /** The value has such a type also without the cast: `1 as number`. */
  private sameInside(e: ts.Expression): boolean {
    return this.constant(e) || this.number(e);
  }

  private isConst(d: ts.VariableDeclaration): boolean {
    return !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const);
  }
}

/** `@Query('page', ParseIntPipe) page: number` */
function isConverted(p: ts.ParameterDeclaration): boolean {
  return (ts.getDecorators(p) ?? []).some(({ expression: d }) => ts.isCallExpression(d) && d.arguments.some((x) => {
    const pipe = ts.isNewExpression(x) ? x.expression : x;
    return ts.isIdentifier(pipe) && CONVERTS.has(pipe.text);
  }));
}

/** Can no code give the property another value? `{ … } as const`,
 *  `Object.freeze({ … })`, `readonly` */
function isFixed(d: ts.Declaration): boolean {
  if (ts.isPropertyDeclaration(d)) return !d.type && !!(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly);
  let n: ts.Node = d.parent;
  while (ts.isObjectLiteralExpression(n) || ts.isPropertyAssignment(n) || ts.isArrayLiteralExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n)) n = n.parent;
  return (ts.isAsExpression(n) && isConstAssertion(n)) || (ts.isCallExpression(n) && n.expression.getText() === 'Object.freeze');
}
