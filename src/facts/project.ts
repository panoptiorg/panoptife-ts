// The project: its files, its functions and classes with their names, and who
// uses which variable.
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { isOutput, sourceFiles } from './files.js';
import { UserError } from '../errors.js';
import { fnIID, hex } from '../hash.js';
import { findSchemas } from '../repo.js';
import { loadSdl, type Sdl } from '../sdl.js';
import { Fn, NO_TYPE, OBJECT, Variable, type Place } from './ir.js';
import { createProgram, type Unit } from './program.js';
import { plainTypeScript } from './components.js';
import type { Changed } from './rewrite.js';
import { linkedFiles } from './linked.js';
import { assignedBy, CommonJs } from './commonjs.js';
import { Entries } from './entries.js';
import { Clients } from './clients.js';
import { Wrappers } from './wrappers.js';
import { Fixed } from './fixed.js';
import { kitRoutes } from './kit.js';
import { Library } from './library.js';
import { hasModel, modelPath, Models, modelsFor, type ModelFile } from './models.js';
import { packageOf } from './names.js';
import { nextPages } from './nextpages.js';
import { Packages } from './packages.js';
import { NO_ROWS, type Rows } from './rows.js';
import { Texts } from './texts.js';
import { Types } from './types.js';

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.AccessorDeclaration;

/** What has code of its own: a function, a file, a class without a constructor. */
export type CodeNode = FunctionNode | ts.SourceFile | ts.ClassLikeDeclaration;

export const isFunctionNode = (n: ts.Node): n is FunctionNode =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isAccessor(n);

/** The declaration names one method. A function type of a property is shared by
 *  all properties of this type: `info: LogFn; error: LogFn`. */
export const isNamed = (d: ts.Declaration): boolean => isFunctionNode(d) || ts.isMethodSignature(d);

export const isStatic = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.StaticKeyword);

export interface ClassInfo {
  readonly node: ts.ClassLikeDeclaration;
  readonly name: string;
  /** the class of the project that it extends */
  base?: ClassInfo;
  /** the library class that it extends */
  outside?: ts.Expression;
  /** another class of the project extends it */
  extended?: boolean;
  /** the code that makes an object */
  maker: Fn;
  /** methods, functions in fields, `get x`, `set x` */
  readonly methods: Map<string, Fn>;
}

/** An arrow function or a function expression that a class keeps in a field:
 *  `save = async (x) => {…}`. It works as a method. */
export function fieldMethod(n: ts.Node): (ts.ArrowFunction | ts.FunctionExpression) | undefined {
  if (!ts.isPropertyDeclaration(n) || !n.initializer) return undefined;
  const e = bare(n.initializer);
  return ts.isArrowFunction(e) || ts.isFunctionExpression(e) ? e : undefined;
}

/** An expression without parentheses and type marks. */
export function bare(e: ts.Expression): ts.Expression {
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeAssertionExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression;
    } else return e;
  }
}

export function propertyName(n: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (!n) return undefined;
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) return n.text;
  if (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) return n.text;
  if (ts.isComputedPropertyName(n)) {
    const e = bare(n.expression);
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return `[${e.getText()}]`; // [Symbol.iterator]
  }
  return undefined;
}

export class Project {
  readonly folder: string;
  readonly name: string;
  readonly checker: ts.TypeChecker;
  readonly files: ts.SourceFile[] = [];
  /** the installed packages whose code is in the program */
  readonly packages: Packages;
  readonly types: Types;
  readonly fixed = new Fixed(this);
  readonly texts = new Texts(this);
  readonly commonJs = new CommonJs(this);
  /** the names of what libraries have */
  readonly library: Library;
  /** the functions that the code outside calls */
  readonly entries: Entries;
  /** what the calls of client libraries send */
  readonly clients: Clients;
  /** the GraphQL schema of the repository: the parent type of a nested field of an operation */
  readonly sdl: Sdl;
  /** the functions of the project that send a request for their caller */
  readonly wrappers = new Wrappers(this);
  readonly warnings: string[] = [];
  /** packages that the code names and that are not installed */
  readonly missing: string[];
  /** each piece of code, in the order of the files */
  readonly code = new Map<CodeNode, Fn>();
  readonly classes = new Map<ts.ClassLikeDeclaration, ClassInfo>();
  /** what libraries do that keep data */
  readonly models: Models;
  /** the functions that read the list of their arguments */
  readonly usesArguments = new Set<CodeNode>();
  private readonly paths = new Map<ts.SourceFile, string>();
  private byPath?: Map<string, ts.SourceFile>;
  private readonly changed = new Map<ts.SourceFile, Changed>();
  private readonly modelOf = new Map<ts.SourceFile, ModelFile>();
  private readonly installed = new Set<ts.SourceFile>();
  private readonly readTypes = new Map<ts.SourceFile, boolean>();
  private readonly names = new Map<string, number>();
  private readonly variables = new Map<ts.Symbol, Variable>();
  private readonly thisOf = new Map<CodeNode, Variable>();
  private readonly functionUses: Array<{ v: Variable; from: CodeNode; code: CodeNode }> = [];

  constructor(folder: string, leaveOut?: RegExp, rows: Rows = NO_ROWS) {
    this.folder = path.resolve(folder);
    this.name = path.basename(this.folder);
    const units: Unit[] = [];
    const add = (rel: string, text: string, installed?: boolean): void => {
      try {
        const changed = plainTypeScript(rel, text);
        units.push({ rel, text: changed?.text ?? text, changed, installed });
      } catch (e) {
        const line = (e as { start?: { line?: number } }).start?.line ?? 1;
        this.warnings.push(`${rel}:${line}: syntax error: ${(e as Error).message.split('\n')[0]}`);
      }
    };
    for (const rel of sourceFiles(this.folder)) {
      if (leaveOut?.test(rel)) continue;
      const text = fs.readFileSync(path.join(this.folder, rel), 'utf8');
      if (!isOutput(text)) add(rel, text);
    }
    for (const f of linkedFiles(this.folder, units)) if (!leaveOut?.test(f.rel) && !isOutput(f.text)) add(f.rel, f.text);
    units.push(...kitRoutes(units), ...nextPages(units));
    const leftOut = new Set<string>();
    this.packages = new Packages(this.folder, units, (name) => {
      if (rows.packages.has(name) || hasModel(name)) return true;
      const out = leaveOut?.test(name) === true;
      if (out) leftOut.add(name);
      return out;
    });
    if (leftOut.size > 0) this.warnings.push(`left out the packages ${[...leftOut].sort().join(', ')}`);
    for (const f of this.packages.files) add(f.rel, f.text, true);
    if (units.length > 0) for (const m of modelsFor(units.map((u) => u.text))) units.push({ rel: modelPath(m), text: m.text, model: m });
    if (units.length === 0) {
      throw new UserError(`no TypeScript, JavaScript or Svelte files under ${folder} (reads .ts .tsx .js .jsx .mts .cts .mjs .cjs .svelte)`);
    }
    const { broken, checker, files, missing, typed } = createProgram(this.folder, units, this.packages);
    this.checker = checker;
    this.missing = missing;
    this.types = new Types(this);
    this.library = new Library(this, rows);
    this.sdl = loadSdl(findSchemas(this.folder, []).map((p) => fs.readFileSync(p, 'utf8')));
    this.clients = new Clients(this, rows, this.sdl);
    this.entries = new Entries(this, rows);
    const between = new Set<ts.SourceFile>();
    for (const u of units) {
      const sf = files.get(u.rel);
      if (!sf) continue;
      this.files.push(sf);
      this.paths.set(sf, u.shown ?? u.rel);
      if (u.shown) between.add(sf);
      if (u.changed) this.changed.set(sf, u.changed);
      if (u.model) this.modelOf.set(sf, u.model);
      if (u.installed) this.installed.add(sf);
    }
    for (const [sf, error] of broken) {
      if (this.isInstalled(sf) || between.has(sf)) continue;
      const { line, col } = this.placeAt(sf, error.start);
      this.warnings.push(`${this.pathOf(sf)}:${line}:${col}: syntax error: ${error.text}`);
    }
    for (const sf of this.files) this.findCode(sf);
    for (const [n, fn] of this.code) {
      const sf = n.getSourceFile();
      fn.isFramework = between.has(sf) || this.modelOf.has(sf); // a library calls the handlers of a project too
    }
    for (const c of this.classes.values()) this.findBase(c);
    this.models = new Models(this, this.modelOf, typed, rows.functions);
    for (const c of this.classes.values()) this.findInstalledBase(c);
    for (const [n, fn] of this.code) if (isFunctionNode(n)) fn.result.type = this.types.ofResult(n);
    for (const sf of this.files) this.findUses(sf);
    this.shareFunctions();
    for (const n of this.usesObject) if (this.code.get(n)?.captures.length) this.keepObject(n);
    this.entries.find();
  }

  // ---- places ----

  /** The path of a file of the project; undefined for a file of a library. */
  pathOf(sf: ts.SourceFile): string | undefined {
    return this.paths.get(sf);
  }

  fileAt(rel: string): ts.SourceFile | undefined {
    this.byPath ??= new Map([...this.paths].map(([sf, at]) => [at, sf]));
    return this.byPath.get(rel);
  }

  isOwn(n: ts.Node): boolean {
    return this.paths.has(n.getSourceFile());
  }

  /** The file is of an installed package, or a model of one. */
  isInstalled(sf: ts.SourceFile): boolean {
    return this.installed.has(sf) || this.modelOf.has(sf);
  }

  /** A declaration in the types of a package whose code is in the program. */
  isRead(n: ts.Node): boolean {
    const sf = n.getSourceFile();
    let is = this.readTypes.get(sf);
    if (is === undefined) this.readTypes.set(sf, (is = !this.paths.has(sf) && this.packages.names.has(packageOf(sf.fileName))));
    return is;
  }

  place(n: ts.Node): Place {
    const sf = n.getSourceFile();
    return this.placeAt(sf, n.getStart(sf));
  }

  private placeAt(sf: ts.SourceFile, start: number): Place {
    const changed = this.changed.get(sf);
    if (changed) return changed.place(start);
    const { line, character } = sf.getLineAndCharacterOfPosition(start);
    return { line: line + 1, col: character + 1 };
  }

  // ---- functions and classes ----

  private newFn(n: CodeNode, name: string): Fn {
    const file = this.pathOf(n.getSourceFile())!;
    const times = (this.names.get(name) ?? 0) + 1;
    this.names.set(name, times);
    const full = times === 1 ? name : `${name}#${times}`;
    const at = ts.isSourceFile(n) ? { line: 1, col: 1 } : this.place(nameNode(n));
    const fn = new Fn(hex(fnIID(this.name, file, full)), full, file, at, NO_TYPE);
    this.code.set(n, fn);
    return fn;
  }

  private findCode(sf: ts.SourceFile): void {
    const file = this.pathOf(sf)!;
    const counts = new Map<string, number>();
    this.newFn(sf, `${file}:<module>`);
    /** `inside`: the names of the functions and classes around the node */
    const visit = (n: ts.Node, inside: string): void => {
      let name = inside;
      const inner = (own: string | undefined): string => {
        if (own) return inside ? `${inside}.${own}` : own;
        const k = (counts.get(inside) ?? 0) + 1;
        counts.set(inside, k);
        return `${inside}$${k}`;
      };
      if (ts.isClassLike(n)) {
        name = inner(n.name?.text ?? givenName(n));
        this.findClass(n, `${file}:${name}`);
      } else if (isFunctionNode(n)) {
        if (!n.body) return;
        const kind = ts.isGetAccessor(n) ? 'get ' : ts.isSetAccessor(n) ? 'set ' : '';
        const own = ts.isConstructorDeclaration(n) ? 'constructor' : (propertyName(n.name) ?? givenName(n));
        name = inner(own && kind + own);
        this.newFn(n, `${file}:${name}`);
      } else {
        const holder = holderName(n);
        if (holder) name = inner(holder);
      }
      ts.forEachChild(n, (c) => visit(c, name));
    };
    ts.forEachChild(sf, (c) => visit(c, ''));
  }

  private findClass(n: ts.ClassLikeDeclaration, name: string): void {
    const own = n.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body);
    const info = { node: n, name, methods: new Map() } as unknown as ClassInfo;
    this.classes.set(n, info);
    if (!own) info.maker = this.newFn(n, `${name}.constructor`);
  }

  private findBase(c: ClassInfo): void {
    for (const m of c.node.members) {
      const code = fieldMethod(m) ?? (isFunctionNode(m) ? m : undefined);
      const fn = code && this.code.get(code);
      if (!fn || !code) continue;
      if (ts.isConstructorDeclaration(m)) c.maker = fn;
      else if (!isStatic(m)) {
        const name = propertyName(m.name);
        const kind = ts.isGetAccessor(m) ? 'get ' : ts.isSetAccessor(m) ? 'set ' : '';
        if (name) c.methods.set(kind + name, fn);
      }
    }
    const up = c.node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
    if (!up) return;
    c.base = this.classAt(up.expression);
    if (c.base) c.base.extended = true;
    else c.outside = up.expression;
  }

  /** The class above it is one of a package whose code, or a model, is in the program. */
  private findInstalledBase(c: ClassInfo): void {
    const s = c.outside && this.symbolAt(bare(c.outside));
    const base = s && this.models.classOf(this.types.nameOf(s));
    if (!base) return;
    c.base = base;
    base.extended = true;
    c.outside = undefined;
  }

  /** The library class above a class, and the library interfaces that it has. */
  libraryTypes(c: ClassInfo): ts.Type[] {
    const out: ts.Type[] = [];
    for (let at: ClassInfo | undefined = c; at; at = at.base) {
      for (const h of at.node.heritageClauses ?? []) {
        for (const x of h.types) {
          const t = this.checker.getTypeAtLocation(x);
          const s = t.getSymbol();
          if (s?.declarations?.some((d) => !this.isOwn(d))) out.push(t);
        }
      }
    }
    return out;
  }

  /** The class of the project that an expression names, or whose objects have
   *  the type of the expression. */
  classAt(e: ts.Expression): ClassInfo | undefined {
    const b = bare(e);
    if (ts.isClassExpression(b)) return this.classes.get(b);
    const s = this.symbolAt(b);
    return s && this.classOf(s);
  }

  classOf(s: ts.Symbol): ClassInfo | undefined {
    for (const d of s.declarations ?? []) {
      if (ts.isClassLike(d)) return this.classes.get(d);
      // const Orders = class {…}, module.exports = class {…}
      const from = ts.isVariableDeclaration(d) ? d.initializer : assignedBy(d);
      const e = from && bare(from);
      if (e && ts.isClassExpression(e)) return this.classes.get(e);
    }
    return undefined;
  }

  /** The class of the project that made the object, or a class above it. */
  classOfType(t: ts.Type): ClassInfo | undefined {
    const s = t.getSymbol();
    return s && s.flags & ts.SymbolFlags.Class ? this.classOf(s) : undefined;
  }

  /** `r.map(f)` where r is `Ok | Fail`: the methods of all classes that the type
   *  names; undefined when the object can be of a class below one of them, or of
   *  no class of the program. */
  methodsOfUnion(object: ts.Expression, name: string): Fn[] | undefined {
    const type = this.checker.getNonNullableType(this.checker.getTypeAtLocation(object));
    if (!type.isUnion()) return undefined;
    const out = new Set<Fn>();
    for (const t of type.types) {
      const s = t.getSymbol();
      const c = this.classOfType(t) ?? (s && this.models.classOf(this.types.nameOf(s)));
      const fn = c && !c.extended ? this.methodOf(c, name) : undefined;
      if (!fn) return undefined;
      out.add(fn);
    }
    return out.size > 1 ? [...out] : undefined;
  }

  /** The method of the class, its own or one of a class above it. */
  methodOf(c: ClassInfo | undefined, name: string): Fn | undefined {
    for (; c; c = c.base) {
      const m = c.methods.get(name);
      if (m) return m;
    }
    return undefined;
  }

  // ---- symbols ----

  /** The symbol that a name means, through imports and exports. */
  symbolAt(n: ts.Node): ts.Symbol | undefined {
    let s = this.checker.getSymbolAtLocation(n);
    const p = n.parent;
    if (p && ts.isShorthandPropertyAssignment(p) && p.name === n) {
      s = this.checker.getShorthandAssignmentValueSymbol(p) ?? s;
    }
    if (p && ts.isExportSpecifier(p)) s = this.checker.getExportSpecifierLocalTargetSymbol(p) ?? s;
    return s && this.resolved(s);
  }

  resolved(s: ts.Symbol): ts.Symbol {
    const real = s.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(s) : s;
    return this.commonJs.behind(real) ?? real;
  }

  /** The expression names a module, a class or an enum, and no object. */
  isHolder(e: ts.Expression): boolean {
    const b = bare(e);
    if (!ts.isIdentifier(b) && !ts.isPropertyAccessExpression(b)) return false;
    const s = this.symbolAt(ts.isIdentifier(b) ? b : b.name);
    return !!s && !!(s.flags & (ts.SymbolFlags.Module | ts.SymbolFlags.Enum | ts.SymbolFlags.Class)) && !(s.flags & ts.SymbolFlags.Alias);
  }

  // ---- variables ----

  /** The variable that a symbol names: a variable, a parameter, a function or a
   *  class with a name inside of a function. */
  variableOf(s: ts.Symbol): Variable | undefined {
    const known = this.variables.get(s);
    if (known) return known;
    const d = s.valueDeclaration;
    if (!d || !this.isOwn(d) || !isVariable(d)) return undefined;
    // `constructor(private id: string)` is a parameter and a property
    if (ts.isParameter(d) && ts.isParameterPropertyDeclaration(d, d.parent) && ts.isIdentifier(d.name)) {
      const [parameter] = this.checker.getSymbolsOfParameterPropertyDeclaration(d, d.name.text);
      if (parameter && parameter !== s) return this.variableOf(parameter);
    }
    const owner = codeAround(d);
    const v = new Variable(s.name, owner, d, () => this.types.at(d));
    if (ts.isSourceFile(owner)) v.global = `${this.pathOf(owner)}:${s.name}`;
    this.variables.set(s, v);
    return v;
  }

  /** The object of the function, as arrow functions inside of it see it. */
  thisVariable(owner: CodeNode): Variable {
    let v = this.thisOf.get(owner);
    if (!v) {
      v = new Variable('this', owner, undefined, () => this.types.ofThis(owner));
      this.thisOf.set(owner, v);
    }
    return v;
  }

  /** The functions of object literals that use `this`. */
  private readonly usesObject = new Set<CodeNode>();
  private readonly objectOf = new Map<CodeNode, Variable>();

  /** A function of an object literal that also uses variables of a function around
   *  it is a value of its own for each object, and it keeps this object too. */
  private keepObject(n: CodeNode): void {
    const v = new Variable('this', codeAround(n), undefined, () => OBJECT);
    v.shared = true;
    this.objectOf.set(n, v);
    this.code.get(n)!.captures.push(v);
  }

  /** The variable for the object that a function of an object literal keeps. */
  objectKeptBy(n: CodeNode): Variable | undefined {
    return this.objectOf.get(n);
  }

  /** Does the function of an object literal use the object? */
  isAboutObject(n: CodeNode): boolean {
    return this.usesObject.has(n);
  }

  private findUses(sf: ts.SourceFile): void {
    const visit = (n: ts.Node): void => {
      if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
      if (ts.isIdentifier(n) && (isUse(n) || this.isOfModule(n))) this.use(n);
      else if (n.kind === ts.SyntaxKind.ThisKeyword || n.kind === ts.SyntaxKind.SuperKeyword) {
        const from = codeAround(n);
        const owner = thisOwner(n);
        if (owner && from !== owner) this.share(this.thisVariable(owner), from);
        if (owner && isInLiteral(owner)) this.usesObject.add(owner);
      }
      ts.forEachChild(n, visit);
    };
    ts.forEachChild(sf, visit);
  }

  /** `config.port` after `import * as config from './config'` */
  private isOfModule(n: ts.Identifier): boolean {
    const p = n.parent;
    return ts.isPropertyAccessExpression(p) && p.name === n && this.isHolder(p.expression);
  }

  private use(n: ts.Identifier): void {
    if (n.text === 'arguments') {
      const owner = thisOwner(n);
      if (owner) this.usesArguments.add(owner);
      return;
    }
    const s = this.symbolAt(n);
    const v = s && this.variableOf(s);
    if (!v) return;
    const from = codeAround(n);
    if (isWritten(n)) {
      v.changes = true;
      if (from !== v.owner) v.changedInside = true;
    }
    if (this.isFilled(n)) v.grows = true;
    if (from === v.owner) return;
    const code = functionIn(v.declaration);
    if (code) this.functionUses.push({ v, from, code });
    else this.share(v, from);
  }

  /** Can the code at the name put more into its list, its map or its object? */
  private isFilled(n: ts.Identifier): boolean {
    const e = outerExpression(n);
    const p = e.parent;
    if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.arguments?.includes(e as ts.Expression)) {
      const d = this.symbolAt(ts.isPropertyAccessExpression(p.expression) ? p.expression.name : p.expression)?.valueDeclaration;
      return p.expression.getText() === 'Object.assign' ? p.arguments[0] === e : !!d && this.isOwn(d);
    }
    if (ts.isPropertyAccessExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p) return FILLS.has(p.name.text);
    return (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === e && isWritten(p);
  }

  /** A name of a function needs no variable: each use of the name is this
   *  function. But a function that uses variables of a function around it is a
   *  different value each time. */
  private shareFunctions(): void {
    let left = this.functionUses;
    for (let again = true; again; ) {
      const now = left.filter((u) => u.v.changes || this.code.get(u.code)?.captures.length);
      again = now.length > 0;
      left = left.filter((u) => !now.includes(u));
      for (const u of now) this.share(u.v, u.from);
    }
  }

  /** `from` uses a variable of a function around it: each function between
   *  them has to hand it on. */
  private share(v: Variable, from: CodeNode): void {
    v.shared = true;
    if (v.global) return;
    const chain: Fn[] = [];
    for (let at: CodeNode = from; at !== v.owner; at = codeAround(at)) {
      if (ts.isSourceFile(at)) return; // not around: the declaration is in a type or in dead code
      const fn = this.code.get(at);
      if (!fn) return;
      // the methods of a class have no place for the variables of a function
      // around the class: the variable gets a name for the whole program
      if (isMember(at)) {
        const owner = this.code.get(v.owner as CodeNode);
        v.global = `${owner?.name ?? ''}.${v.name}`;
        return;
      }
      chain.push(fn);
    }
    for (const fn of chain) if (!fn.captures.includes(v)) fn.captures.push(v);
  }
}

/** The function that a declaration gives a name to. */
export function functionIn(d: ts.Node | undefined): FunctionNode | undefined {
  if (!d) return undefined;
  if (ts.isFunctionDeclaration(d) || ts.isFunctionExpression(d)) return d;
  // export default (text) => …
  const from = ts.isExportAssignment(d) ? d.expression : ts.isVariableDeclaration(d) && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? d.initializer : undefined;
  const e = from && bare(from);
  return e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) ? e : undefined;
}

/** The function around a node: the code that runs it. */
export function codeAround(n: ts.Node): CodeNode {
  let from = n;
  for (let p = n.parent; p; from = p, p = p.parent) {
    if (ts.isSourceFile(p)) return p;
    if (isFunctionNode(p)) {
      // a computed name and a decorator run where the class is
      if (from !== (p as ts.NamedDeclaration).name && !ts.isDecorator(from)) return p;
    } else if (ts.isPropertyDeclaration(p) && p.initializer === from && !isStatic(p)) {
      return makerNode(p.parent);
    }
  }
  return n.getSourceFile();
}

/** The code that makes an object of the class. */
export function makerNode(c: ts.ClassLikeDeclaration): CodeNode {
  return c.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body) ?? c;
}

/** The function is a member of an object literal: `{ show() {…}, get text() {…}, put: function () {…} }`. */
export function isInLiteral(n: CodeNode): boolean {
  if (ts.isMethodDeclaration(n) || ts.isAccessor(n)) return ts.isObjectLiteralExpression(n.parent);
  if (!ts.isFunctionExpression(n)) return false;
  const p = outerExpression(n).parent;
  return ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent);
}

/** The function whose object `this` is; undefined at the top of a file. */
export function thisOwner(n: ts.Node): CodeNode | undefined {
  let at = codeAround(n);
  while (ts.isArrowFunction(at) && !isMember(at)) at = codeAround(at);
  return ts.isSourceFile(at) ? undefined : at;
}

/** The function belongs to a class: a method, a constructor, a function in a field. */
export function isMember(n: CodeNode): boolean {
  if (ts.isSourceFile(n)) return false;
  if (ts.isClassLike(n) || ts.isConstructorDeclaration(n)) return true;
  if (ts.isMethodDeclaration(n) || ts.isAccessor(n)) return ts.isClassLike(n.parent);
  const p = outerExpression(n).parent;
  return ts.isPropertyDeclaration(p) && !isStatic(p) && fieldMethod(p) === n;
}

/** The expression with the parentheses and type marks around it. */
function outerExpression(n: ts.Node): ts.Node {
  while (
    ts.isParenthesizedExpression(n.parent) ||
    ts.isAsExpression(n.parent) ||
    ts.isNonNullExpression(n.parent) ||
    ts.isTypeAssertionExpression(n.parent) ||
    ts.isSatisfiesExpression(n.parent)
  ) {
    n = n.parent;
  }
  return n;
}

function nameNode(n: Exclude<CodeNode, ts.SourceFile>): ts.Node {
  return n.name ?? n;
}

/** The name that the code around gives to a function or a class without one. */
function givenName(n: ts.Node): string | undefined {
  const p = outerExpression(n).parent;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) return propertyName(p.name);
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(p.left)) {
    return p.left.name.text;
  }
  if (ts.isExportAssignment(p)) return 'default';
  const isDefault = ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
  return isDefault ? 'default' : undefined;
}

/** `const api = { list() {…} }`: the function has the name `api.list`. */
function holderName(n: ts.Node): string | undefined {
  if (!ts.isObjectLiteralExpression(n)) return undefined;
  return givenName(n);
}

type VariableNode = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | ts.FunctionDeclaration | ts.ClassLikeDeclaration | ts.FunctionExpression;

function isVariable(d: ts.Node): d is VariableNode {
  return (
    ts.isVariableDeclaration(d) ||
    (ts.isParameter(d) && !ts.isFunctionTypeNode(d.parent)) ||
    ts.isBindingElement(d) ||
    ts.isFunctionDeclaration(d) ||
    ts.isClassLike(d) ||
    ts.isFunctionExpression(d)
  );
}

/** The identifier stands for a value: it is no name of a property, a
 *  declaration or a label. */
function isUse(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === n;
  if (ts.isShorthandPropertyAssignment(p)) return true;
  if (ts.isExportSpecifier(p)) return (p.propertyName ?? p.name) === n && !p.parent.parent.moduleSpecifier;
  if (ts.isBindingElement(p)) return p.initializer === n;
  if (
    ts.isQualifiedName(p) ||
    ts.isJsxAttribute(p) ||
    ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p) ||
    ts.isImportSpecifier(p) ||
    ts.isImportClause(p) ||
    ts.isNamespaceImport(p) ||
    ts.isMetaProperty(p)
  ) {
    return false;
  }
  return (p as { name?: ts.Node }).name !== n;
}

/** Methods that put more into a list, a set or a map. */
const FILLS = new Set(['push', 'unshift', 'splice', 'fill', 'add', 'set']);

/** The code gives the variable a new value here. */
function isWritten(n: ts.Expression): boolean {
  let at: ts.Node = outerExpression(n);
  for (;;) {
    const p = at.parent;
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      return p.left === at && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
    }
    if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) {
      return p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken;
    }
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === at) return true;
    // [a, b] = …, { a, b: c } = …
    if (
      ts.isArrayLiteralExpression(p) ||
      ts.isObjectLiteralExpression(p) ||
      ts.isSpreadElement(p) ||
      ts.isSpreadAssignment(p) ||
      ts.isParenthesizedExpression(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === at) ||
      (ts.isShorthandPropertyAssignment(p) && p.name === at)
    ) {
      at = p;
      continue;
    }
    return false;
  }
}
