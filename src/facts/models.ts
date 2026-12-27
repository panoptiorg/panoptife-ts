// Models of libraries that keep data or call functions of the program: stores,
// hooks, queries. A model is a small program in models/. Its first line says
// which packages it describes, and its functions have the names of the library.
// The project calls them like code of its own.
//
// A parameter `$site` gets an object that stays: one for each place in the
// project that calls the function. So a model can keep what a call gave.
// The function `<name>$again($site)` is what the library does later, at any
// time and any number of times: it computes a value again, it calls a handler.
// A parameter `$key` gets the object that stays for the text or the variable in
// the first argument: `setContext('user', x)` and `getContext('user')` have the
// same one.
//
// `<name>$2` is the form of the function with two arguments.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Fn, Variable } from './ir.js';
import { assignedBy } from './commonjs.js';
import { packageOf } from './names.js';
import { functionIn, isFunctionNode, type ClassInfo, type Project } from './project.js';

export interface ModelFile {
  readonly packages: readonly string[];
  readonly text: string;
}

export interface Model {
  readonly fn: Fn;
  readonly node?: ts.SignatureDeclaration;
  /** the call makes an object of this class */
  readonly makes?: ClassInfo;
  /** the parameter `$site` or `$key` */
  readonly site?: { readonly index: number; readonly node: ts.ParameterDeclaration; readonly byKey: boolean };
  /** `<name>$again` */
  again?: Fn;
}

const FOLDER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../models');

let all: ModelFile[] | undefined;

function modelFiles(): ModelFile[] {
  all ??= fs
    .readdirSync(FOLDER)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => {
      const text = fs.readFileSync(path.join(FOLDER, f), 'utf8');
      return { packages: /^\/\/ packages: (.+)$/m.exec(text)![1]!.trim().split(/\s+/), text };
    });
  return all;
}

/** Has the package a model? */
export const hasModel = (name: string): boolean => modelFiles().some((m) => m.packages.some((p) => p === name || p.startsWith(`${name}/`)));

/** The models of the packages that the texts name. */
export function modelsFor(texts: readonly string[]): ModelFile[] {
  return modelFiles().filter((m) => {
    const names = new RegExp(`['"](?:${m.packages.map((p) => p.replace(/[/.]/g, '\\$&')).join('|')})(?:/[^'"]*)?['"]`);
    return texts.some((t) => names.test(t));
  });
}

/** The name of a model where a file has its path: `<react>`. No file has such a name. */
export const modelPath = (m: ModelFile): string => `<${m.packages[0]!.replace(/\//g, '-')}>`;

/** How many classes the search for a method follows upwards. */
const FAR = 6;

export class Models {
  private readonly found = new Map<string, Model>();
  private readonly classes = new Map<string, ClassInfo>();
  private readonly variables = new Map<string, ts.Symbol>();
  private readonly results = new Map<string, string | undefined>();
  /** the types that a package gives for the classes in its code */
  readonly declared = new Map<ClassInfo, ts.Type>();

  /** the names in the rules of the user that end with a star, without it */
  private readonly starts: readonly string[];

  /** `ruled`: the functions that have a rule of the user. The rule counts, and
   *  not the code of the package. */
  constructor(
    private readonly p: Project,
    files: ReadonlyMap<ts.SourceFile, ModelFile>,
    typed: ReadonlyArray<{ spec: string; types: ts.SourceFile; code: ts.SourceFile }>,
    private readonly ruled: ReadonlySet<string>,
  ) {
    this.starts = [...ruled].filter((n) => n.endsWith('*')).map((n) => n.slice(0, -1));
    for (const [sf, m] of files) this.read(sf, m.packages);
    for (const { spec, types, code } of typed) this.readPackage(spec, types, code);
    for (const all of [this.found, this.variables]) for (const name of all.keys()) if (this.isRuled(name)) all.delete(name);
  }

  isRuled(name: string): boolean {
    return this.ruled.has(name) || this.starts.some((s) => name.startsWith(s));
  }

  /** A variable that a package exports, in its code. */
  variable(name: string): Variable | undefined {
    const s = this.variables.get(name);
    return s && this.p.variableOf(s);
  }

  get(name: string): Model | undefined {
    return this.found.get(name);
  }

  /** The model for a call. A package can give the function of another package,
   *  so its name in the import counts too. */
  ofCall(name: string, callee: ts.Expression | undefined, args: number): Model | undefined {
    if (this.found.size === 0) return undefined;
    for (const n of [name, callee && this.p.library.reached(callee)?.name]) {
      const m = n && (this.found.get(`${n}$${args}`) ?? this.found.get(n));
      if (m) return m;
    }
    return undefined;
  }

  /** The class of the model that a type of the library means. */
  classOf(type: string): ClassInfo | undefined {
    return this.classes.get(type);
  }

  /** The method of an object, by the types of its library: `StoreApi.setState`. */
  method(of: ts.Type, name: string, depth = 0): Fn | undefined {
    if (this.classes.size === 0 || depth > 3) return undefined;
    for (const s of [of.aliasSymbol, of.getSymbol()]) {
      const c = s && this.classes.get(this.p.types.nameOf(s));
      const fn = (c && this.p.methodOf(c, name)) ?? (s && this.methodAbove(s, name));
      if (fn) return fn;
    }
    for (const x of of.isUnionOrIntersection() ? of.types : []) {
      const fn = this.method(x, name, depth + 1);
      if (fn) return fn;
    }
    return undefined;
  }

  /** `class Card extends React.Component`: a method of the class above. Its name in
   *  the import counts, so the types of the library can be missing. */
  private methodAbove(s: ts.Symbol, name: string, depth = 0): Fn | undefined {
    if (depth > FAR) return undefined;
    const d = s.valueDeclaration;
    const above = d && ts.isClassLike(d) && this.p.isOwn(d) ? d.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression : undefined;
    if (!above) return undefined;
    const c = this.classes.get(this.p.library.reached(above)?.name ?? '');
    if (c) return this.p.methodOf(c, name);
    const next = this.p.symbolAt(ts.isPropertyAccessExpression(above) ? above.name : above);
    return next && this.methodAbove(next, name, depth + 1);
  }

  /** `svelte/store.writable()` is a `svelte/store.Writable`. */
  madeBy(call: string): string | undefined {
    if (this.found.size === 0 || !call.endsWith('()')) return undefined;
    if (!this.results.has(call)) {
      const m = this.found.get(call.slice(0, -2));
      const sig = m?.node && this.p.checker.getSignatureFromDeclaration(m.node);
      const c = m?.makes ?? (sig && this.p.classOfType(this.p.checker.getReturnTypeOfSignature(sig)));
      const of = c && [...this.classes].find(([name, x]) => x === c && name.startsWith(call.slice(0, call.lastIndexOf('.') + 1)));
      this.results.set(call, of?.[0]);
    }
    return this.results.get(call);
  }

  /** The code of a package: each name that its types export has the code that
   *  the package exports under this name. */
  private readPackage(spec: string, types: ts.SourceFile, code: ts.SourceFile): void {
    const ch = this.p.checker;
    const names = this.p.types.names;
    const exported = (sf: ts.SourceFile): Map<string, ts.Symbol> => {
      // a file with `exports.x = …` has a symbol too, but not for the checker
      const module = ch.getSymbolAtLocation(sf) ?? (sf as unknown as { symbol?: ts.Symbol }).symbol;
      const whole = module?.exports?.get('export=' as ts.__String);
      return new Map([...(module ? ch.getExportsOfModule(module) : []), ...(whole ? [whole] : [])].map((s) => [s.name, this.p.resolved(s)]));
    };
    const inCode = exported(code);
    const of = packageOf(types.fileName);
    for (const [name, s] of exported(types)) {
      const d = s.valueDeclaration;
      const to = inCode.get(name);
      if (!d || !to || !this.p.isRead(d)) continue;
      const known = this.found.get(names.of(d));
      // two parts of a package can have functions with one name: `@acme/api/client.create`
      if (known && known.fn !== this.codeBehind(to)) names.give(d, `${spec}.${name}`);
      this.addExport(names.of(d), to);
    }
    // a class that is not exported is the type of what a function gives
    for (const c of this.p.classes.values()) {
      const name = c.node.getSourceFile() === code ? classNameOf(c.node) : undefined;
      if (name && !this.classes.has(`${of}.${name}`)) this.addInstalled(c, `${of}.${name}`);
    }
    for (const st of types.statements) {
      const s = ts.isClassDeclaration(st) && st.name && ch.getSymbolAtLocation(st.name);
      const c = s && this.classes.get(names.of(st));
      if (c) this.declared.set(c, ch.getDeclaredTypeOfSymbol(s));
    }
  }

  private addExport(name: string, s: ts.Symbol): void {
    const c = this.p.classOf(this.behind(s));
    if (c) return this.addInstalled(c, name);
    const fn = this.codeBehind(s);
    if (fn) this.found.set(name, { fn });
    else if (this.p.variableOf(this.behind(s))) this.variables.set(name, this.behind(s));
  }

  private codeBehind(s: ts.Symbol): Fn | undefined {
    const right = assignedBy(s.valueDeclaration);
    const d = right ?? this.behind(s).valueDeclaration;
    const n = d && (functionIn(d) ?? d);
    return n && isFunctionNode(n) ? this.p.code.get(n) : (this.p.classOf(this.behind(s))?.maker ?? undefined);
  }

  /** `exports.put = put` is the function `put`. */
  private behind(s: ts.Symbol): ts.Symbol {
    const right = assignedBy(s.valueDeclaration);
    return (right && ts.isIdentifier(right) ? this.p.symbolAt(right) : undefined) ?? s;
  }

  private addInstalled(c: ClassInfo, name: string): void {
    this.classes.set(name, c);
    this.readClass(c, name, (full, fn, _node, makes) => fn && this.found.set(full, { fn, makes }));
  }

  private read(sf: ts.SourceFile, packages: readonly string[]): void {
    const add = (name: string, fn: Fn | undefined, node: ts.SignatureDeclaration | undefined, makes?: ClassInfo): void => {
      if (!fn) return;
      const index = node?.parameters.findIndex((x) => /^\$(site|key)$/.test(x.name.getText())) ?? -1;
      const at = node?.parameters[index];
      const site = at && { index, node: at, byKey: at.name.getText() === '$key' };
      for (const p of packages) this.found.set(name ? `${p}.${name}` : p, { fn, node, makes, site });
    };
    const addClass = (c: ClassInfo, name: string): void => {
      for (const p of packages) this.classes.set(`${p}.${name}`, c);
      this.readClass(c, name, add);
    };
    for (const st of sf.statements) {
      // export { Store as Writable, Store as Readable }
      if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const e of st.exportClause.elements) {
          const s = this.p.checker.getExportSpecifierLocalTargetSymbol(e);
          const d = s?.valueDeclaration;
          if (d && ts.isClassDeclaration(d)) addClass(this.p.classes.get(d)!, e.name.text);
          if (d && ts.isFunctionDeclaration(d)) add(e.name.text, this.p.code.get(d), d);
        }
      }
      if (!ts.canHaveModifiers(st) || !ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const isDefault = ts.getModifiers(st)!.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (ts.isFunctionDeclaration(st) && st.name) add(isDefault ? '' : st.name.text, this.p.code.get(st), st);
      if (ts.isClassDeclaration(st) && st.name) addClass(this.p.classes.get(st)!, st.name.text);
    }
    for (const [name, m] of this.found) m.again = this.found.get(`${name}$again`)?.fn;
  }

  private readClass(c: ClassInfo, name: string, add: (name: string, fn: Fn | undefined, node: ts.SignatureDeclaration | undefined, makes?: ClassInfo) => void): void {
    const made = c.node.members.find(ts.isConstructorDeclaration);
    add(name, c.maker, made, c);
    for (let up: ClassInfo | undefined = c; up; up = up.base) {
      for (const m of up.node.members) {
        if (!isFunctionNode(m) || ts.isConstructorDeclaration(m) || !m.name) continue;
        const full = `${name}.${m.name.getText()}`;
        if (up === c || !this.found.has(full)) add(full, this.p.code.get(m), m);
      }
    }
  }
}

/** `var Ok = class _Ok {…}` and `class Ok {…}` have the name `Ok`. */
function classNameOf(n: ts.ClassLikeDeclaration): string | undefined {
  if (ts.isClassDeclaration(n)) return n.name?.text;
  return ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name) ? n.parent.name.text : n.name?.text;
}
