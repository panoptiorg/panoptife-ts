// CommonJS: `exports.show = …`, `module.exports = { … }`, `require('./users')`.
//
// Each file has one object with its exports. Its place has a name for the whole
// program, so a file that asks for it reads what the other one put there.
import * as path from 'node:path';
import ts from 'typescript';
import { bare, functionIn, isFunctionNode, propertyName, type FunctionNode, type Project } from './project.js';

/** `exports.show = f`, `module.exports = f`, `this.show = f`: the value that the
 *  declaration gives. In `exports = module.exports = f` it is the last one. */
export function assignedBy(d: ts.Node | undefined): ts.Expression | undefined {
  let n: ts.Node | undefined = d;
  while (n && (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n))) n = n.parent;
  if (!n || !isAssignment(n)) return undefined;
  let e = bare(n.right);
  while (isAssignment(e)) e = bare(e.right);
  return e;
}

export const isAssignment = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** The name of the file in `require('x')` and `import('x')`. */
export function moduleName(e: ts.Expression): ts.StringLiteralLike | undefined {
  if (!ts.isCallExpression(e)) return undefined;
  const isImport = e.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(e.expression) && e.expression.text === 'require');
  const [name] = e.arguments;
  return isImport && name && ts.isStringLiteralLike(name) ? name : undefined;
}

/** `void 0` and `undefined`: a compiler writes them before the real value. */
const isNothing = (e: ts.Expression): boolean => ts.isVoidExpression(e) || (ts.isIdentifier(e) && e.text === 'undefined');

/** `var show = function () {…}`: it is this function when nothing changes the variable. */
export function initialFunction(d: ts.Node | undefined): FunctionNode | undefined {
  const from = d && ts.isVariableDeclaration(d) && d.initializer ? bare(d.initializer) : undefined;
  return from && isFunctionNode(from) ? from : undefined;
}

export class CommonJs {
  private readonly known = new Map<ts.SourceFile, boolean>();
  private readonly more = new Map<ts.SourceFile, Map<string, FunctionNode>>();

  constructor(private readonly p: Project) {}

  /** The file writes its exports in this way. */
  isModule(sf: ts.SourceFile): boolean {
    let is = this.known.get(sf);
    if (is === undefined) {
      is = !ts.isExternalModule(sf) && /\bexports\b/.test(sf.text) && this.p.pathOf(sf) !== undefined;
      this.known.set(sf, is);
    }
    return is;
  }

  /** `exports`, `module.exports`, `require('./users')`: the file with this object. */
  fileAt(e: ts.Expression): ts.SourceFile | undefined {
    const name = moduleName(e);
    if (name) return this.required(name);
    const sf = e.getSourceFile();
    const isWhole = ts.isPropertyAccessExpression(e) && e.name.text === 'exports' && this.isGiven(e.expression, 'module');
    return (isWhole || this.isGiven(e, 'exports')) && this.isModule(sf) ? sf : undefined;
  }

  /** The file whose exports the name stands for: `const users = require('./users')`. */
  fileOf(s: ts.Symbol): ts.SourceFile | undefined {
    for (const d of s.declarations ?? []) {
      const isAll = ts.isSourceFile(d) || (isAssignment(d) && this.fileAt(bare(d.left)));
      if (isAll && this.isModule(d.getSourceFile())) return d.getSourceFile();
    }
    return undefined;
  }

  /** `exports.limit = 10` declares a part of the exports. */
  isPart(d: ts.Node): boolean {
    return (ts.isPropertyAccessExpression(d) || ts.isElementAccessExpression(d)) && !!this.fileAt(bare(d.expression));
  }

  /** `module.exports = { Users }`, `exports.run = run`: the function or the class
   *  of the file that has another name outside. */
  behind(s: ts.Symbol): ts.Symbol | undefined {
    const d = s.valueDeclaration;
    if (!d || !this.isModule(d.getSourceFile())) return undefined;
    let value: ts.Symbol | undefined;
    if (ts.isShorthandPropertyAssignment(d)) value = this.p.checker.getShorthandAssignmentValueSymbol(d);
    else if (this.isPart(d) || (ts.isPropertyAssignment(d) && this.isInExports(d))) {
      const all = ts.isPropertyAssignment(d) ? [d.initializer] : (s.declarations ?? []).flatMap((x) => assignedBy(x) ?? []).filter((e) => !isNothing(e));
      value = all.length === 1 && ts.isIdentifier(bare(all[0]!)) ? this.p.checker.getSymbolAtLocation(bare(all[0]!)) : undefined;
    }
    const from = value && value !== s ? this.p.resolved(value) : undefined;
    return from && (functionIn(from.valueDeclaration) || this.p.classOf(from)) ? from : undefined;
  }

  private isInExports(d: ts.ObjectLiteralElementLike): boolean {
    const p = d.parent.parent;
    return isAssignment(p) && !!this.fileAt(bare(p.left));
  }

  /** `Object.assign(module.exports, { show() {…} })`: the function with this name. */
  added(sf: ts.SourceFile, name: string): FunctionNode | undefined {
    let all = this.more.get(sf);
    if (!all) {
      this.more.set(sf, (all = new Map()));
      for (const st of sf.statements) this.readAssign(st, all);
    }
    return all.get(name);
  }

  private readAssign(st: ts.Statement, out: Map<string, FunctionNode>): void {
    const e = ts.isExpressionStatement(st) ? bare(st.expression) : undefined;
    if (!e || !ts.isCallExpression(e) || e.expression.getText() !== 'Object.assign' || !e.arguments[0] || !this.fileAt(bare(e.arguments[0]))) return;
    for (const a of e.arguments.slice(1)) {
      const from = this.requiredBy(a);
      if (from) for (const [name, fn] of this.allAdded(from)) out.set(name, fn);
      const o = bare(a);
      for (const m of ts.isObjectLiteralExpression(o) ? o.properties : []) {
        const name = propertyName(m.name);
        const fn = ts.isMethodDeclaration(m) ? m : ts.isPropertyAssignment(m) ? this.functionAt(bare(m.initializer)) : ts.isShorthandPropertyAssignment(m) ? this.functionAt(m.name) : undefined;
        if (name !== undefined && fn) out.set(name, fn);
      }
    }
  }

  private allAdded(sf: ts.SourceFile): Map<string, FunctionNode> {
    this.added(sf, '');
    return this.more.get(sf)!;
  }

  /** The file behind `require('./store')`, or behind a name for it. */
  requiredBy(e0: ts.Expression): ts.SourceFile | undefined {
    const e = bare(e0);
    const d = ts.isIdentifier(e) ? this.p.checker.getSymbolAtLocation(e)?.declarations?.[0] : undefined;
    return this.fileAt(d && ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? bare(d.initializer) : e);
  }

  /** The one function that the assignments to this name give it. */
  function(d: ts.Node): FunctionNode | undefined {
    const s = (d as { symbol?: ts.Symbol }).symbol;
    let found: FunctionNode | undefined;
    for (const x of s?.declarations ?? [d]) {
      const value = assignedBy(x);
      if (value && isNothing(value)) continue;
      const fn = value && this.functionAt(value);
      if (!fn || (found && found !== fn)) return undefined;
      found = fn;
    }
    return found;
  }

  private functionAt(e: ts.Expression): FunctionNode | undefined {
    if (isFunctionNode(e)) return e;
    // `{ show }` names a property and the variable: the variable is meant
    const s = ts.isIdentifier(e) ? this.p.symbolAt(e) : undefined;
    const fn = functionIn(s?.valueDeclaration) ?? initialFunction(s?.valueDeclaration);
    return fn?.body && !this.p.variableOf(s!)?.changes ? fn : undefined;
  }

  /** The name that Node.js gives to each file, and no variable of the program. */
  private isGiven(e: ts.Expression, name: string): boolean {
    if (!ts.isIdentifier(e) || e.text !== name) return false;
    const s = this.p.checker.getSymbolAtLocation(e);
    return !s || !this.p.variableOf(s);
  }

  private required(name: ts.StringLiteralLike): ts.SourceFile | undefined {
    if (!/^\.\.?(\/|$)/.test(name.text)) return undefined;
    const from = this.p.pathOf(name.getSourceFile());
    const at = from && path.posix.join(path.posix.dirname(from), name.text);
    const sf = at && [at, `${at}.js`, `${at}.cjs`, `${at}.ts`, `${at}/index.js`, `${at}/index.ts`].map((x) => this.p.fileAt(x)).find((x) => x);
    return sf && this.isModule(sf) ? sf : undefined;
  }
}
