// Lists and tables that hold only constants: `['asc', 'desc']`, `new Set(ROLES)`,
// the names of a table. A text that is one of them holds no other data.
import ts from 'typescript';
import { bare, propertyName, type Project } from './project.js';

const F = ts.TypeFlags;

/** How many names the search follows from one list to another. */
const DEPTH = 6;

export class Fixed {
  constructor(private readonly p: Project) {}

  isConstant(e0: ts.Expression): boolean {
    const e = bare(e0);
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return true;
    const t = this.p.checker.getTypeAtLocation(e);
    return !!(t.flags & (F.Literal | F.EnumLiteral)) && this.p.types.written.constant(e0);
  }

  /** Is each element of the list, and each key of the map, a constant? */
  list(e0: ts.Expression, depth = 0): boolean {
    if (depth > DEPTH) return false;
    const e = bare(e0);
    if (ts.isArrayLiteralExpression(e)) {
      return e.elements.every((x) => (ts.isSpreadElement(x) ? this.list(x.expression, depth + 1) : this.isConstant(x)));
    }
    if (ts.isNewExpression(e) && ts.isIdentifier(e.expression)) {
      const from = e.arguments?.[0] && bare(e.arguments[0]);
      if (e.expression.text === 'Set') return !!from && this.list(from, depth + 1);
      if (e.expression.text !== 'Map' || !from || !ts.isArrayLiteralExpression(from)) return false;
      return from.elements.every((x) => {
        const pair = ts.isSpreadElement(x) ? undefined : bare(x);
        const key = pair && ts.isArrayLiteralExpression(pair) ? pair.elements[0] : undefined;
        return !!key && this.isConstant(key);
      });
    }
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.arguments[0]) {
      const from = e.arguments[0];
      const name = e.expression.getText();
      if (name === 'Object.keys') return this.table(from, depth + 1);
      if (name === 'Object.values') return this.isEnum(from);
      return (name === 'Object.freeze' || name === 'Array.from') && this.list(from, depth + 1);
    }
    const from = this.startOf(e);
    return !!from && this.list(from, depth + 1);
  }

  /** Are all names in the object constants? */
  table(e0: ts.Expression, depth = 0): boolean {
    if (depth > DEPTH) return false;
    const e = bare(e0);
    if (ts.isObjectLiteralExpression(e)) {
      return e.properties.every((p) => (ts.isSpreadAssignment(p) ? this.table(p.expression, depth + 1) : propertyName(p.name) !== undefined));
    }
    if (ts.isCallExpression(e) && e.expression.getText() === 'Object.freeze' && e.arguments[0]) return this.table(e.arguments[0], depth + 1);
    if (this.isEnum(e)) return true;
    const from = this.startOf(e);
    return !!from && this.table(from, depth + 1);
  }

  private isEnum(e: ts.Expression): boolean {
    const s = this.p.symbolAt(nameOf(bare(e)));
    return !!s && !!(s.flags & ts.SymbolFlags.Enum);
  }

  /** The value that a name has all the time: nothing gives it another value, and
   *  nothing puts more into it. */
  startOf(e: ts.Expression): ts.Expression | undefined {
    if (!ts.isIdentifier(e) && !ts.isPropertyAccessExpression(e)) return undefined;
    const s = this.p.symbolAt(nameOf(e));
    const d = s?.valueDeclaration;
    if (!d || !this.p.isOwn(d)) return undefined;
    if (ts.isVariableDeclaration(d)) {
      const v = this.p.variableOf(s);
      return v && !v.changes && !v.grows ? d.initializer : undefined;
    }
    const stays = ts.isPropertyDeclaration(d) && ts.getModifiers(d)?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword);
    return stays ? d.initializer : undefined;
  }
}

function nameOf(e: ts.Expression): ts.Node {
  return ts.isPropertyAccessExpression(e) ? e.name : e;
}
