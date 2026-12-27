// The names of library functions and types, as rules write them:
// `pg.Pool.query`, `fs.readFile`, `Array.map`, `JSON.stringify`, `console.log`.
import ts from 'typescript';

/** The package of a file of a library; '' for the language itself. */
export function packageOf(file: string): string {
  const at = file.lastIndexOf('/node_modules/');
  if (at < 0) return '';
  const parts = file.slice(at + '/node_modules/'.length).split('/');
  if (parts[0] === 'typescript' && parts[1] === 'lib') return '';
  const name = parts[0]!.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]!;
  if (!name.startsWith('@types/')) return name;
  const typed = name.slice('@types/'.length);
  return typed.includes('__') ? `@${typed.replace('__', '/')}` : typed;
}

/** Types of Node that have a name in the global namespace `NodeJS` too. */
const OF_NODE: Record<string, string> = {
  EventEmitter: 'events.EventEmitter',
  ReadableStream: 'stream.Readable',
  WritableStream: 'stream.Writable',
  ReadWriteStream: 'stream.Duplex',
};

const isStaticMember = (d: ts.Declaration): boolean =>
  ts.canHaveModifiers(d) && !!ts.getModifiers(d)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);

type Resolver = (name: string, at: undefined, meaning: ts.SymbolFlags, noGlobals: boolean) => ts.Symbol | undefined;

export class Names {
  private readonly known = new Map<ts.Declaration, string>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /** The full name of a function, a method, a class or a variable of a library. */
  of(d: ts.Declaration): string {
    let name = this.known.get(d);
    if (name === undefined) {
      name = this.make(d);
      this.known.set(d, name);
    }
    return name;
  }

  /** Another name for a function whose own name is not enough. */
  give(d: ts.Declaration, name: string): void {
    this.known.set(d, name);
  }

  /** The full name of a type. Methods of `Console` have the name `console.log`,
   *  but the type keeps its own name. */
  ofType(d: ts.Declaration): string {
    return this.make(d, true);
  }

  /** The function belongs to an object: `list.map`, `pool.query`. A rule counts
   *  the object as argument 0. A function of a module, of a class itself
   *  (`Promise.all`) or of the one object with this name (`JSON`, `console`) has
   *  no such argument. */
  isObjectMethod(d: ts.Declaration): boolean {
    if (ts.isClassLike(d.parent)) return !isStaticMember(d);
    const type = ts.isTypeLiteralNode(d.parent) ? ts.findAncestor(d.parent, (n) => ts.isTypeAliasDeclaration(n) || ts.isVariableDeclaration(n)) : d.parent;
    if (!type || !(ts.isInterfaceDeclaration(type) || ts.isTypeAliasDeclaration(type))) return false;
    const name = type.name.text;
    if (/Constructor$/.test(name) && ts.isInterfaceDeclaration(type) && this.holder(type, name) !== name) return false;
    const lower = name[0]!.toLowerCase() + name.slice(1);
    const module = ts.findAncestor(d, (n) => ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name)) as ts.ModuleDeclaration | undefined;
    const one = [this.global(name), this.global(lower), this.whole(module?.name ?? d.getSourceFile())];
    return !one.some((v) => v && v.flags & ts.SymbolFlags.Variable && this.isTypeOf(v, d.parent as ts.Declaration));
  }

  private make(d: ts.Declaration, asType = false): string {
    const parts: string[] = [];
    const at: ts.Declaration[] = [];
    let module: string | undefined;
    let whole: ts.Symbol | undefined;
    const add = (name: string, of: ts.Declaration): void => {
      parts.push(name);
      at.push(of);
    };
    for (let n: ts.Node = d; !ts.isSourceFile(n); n = n.parent) {
      if (ts.isModuleDeclaration(n)) {
        if (n.flags & ts.NodeFlags.GlobalAugmentation) {
          module = '';
          break;
        }
        if (ts.isStringLiteral(n.name)) {
          module = n.name.text.replace(/^node:/, '');
          whole = this.whole(n.name);
          break;
        }
        add(n.name.text, n);
      } else if (ts.isInterfaceDeclaration(n) || ts.isClassLike(n)) {
        const own = n === d && asType;
        add(own ? (n.name?.text ?? 'default') : this.holder(n, n.name?.text ?? 'default'), n);
      } else if (
        ts.isFunctionDeclaration(n) ||
        ts.isVariableDeclaration(n) ||
        ts.isMethodSignature(n) ||
        ts.isMethodDeclaration(n) ||
        ts.isPropertySignature(n) ||
        ts.isPropertyDeclaration(n) ||
        ts.isAccessor(n) ||
        ts.isEnumDeclaration(n) ||
        ts.isEnumMember(n) ||
        ts.isTypeAliasDeclaration(n)
      ) {
        add(n.name ? n.name.getText() : 'default', n);
      }
    }
    if (module === undefined) {
      const sf = d.getSourceFile();
      module = ts.isExternalModule(sf) ? packageOf(sf.fileName) : '';
      whole = this.whole(sf);
      const i = parts.length - 1;
      if (i >= 0 && /\$\d+$/.test(parts[i]!)) parts[i] = this.exportName(sf, at[i]!) ?? parts[i]!;
    }
    if (whole) this.withoutWhole(parts, at, whole);
    if (module === '' && parts[parts.length - 1] === 'NodeJS' && parts.length > 1) {
      parts.pop();
      const known = OF_NODE[parts[parts.length - 1]!];
      if (known) parts.splice(-1, 1, known);
    }
    if (module) parts.push(module);
    return parts.reverse().join('.');
  }

  /** A bundle of types calls a function `create$6` and exports it as `string`. */
  private exportName(sf: ts.SourceFile, d: ts.Declaration): string | undefined {
    const s = (d as unknown as { symbol?: ts.Symbol }).symbol;
    const module = this.checker.getSymbolAtLocation(sf);
    const names = module && s ? this.checker.getExportsOfModule(module) : [];
    return names.find((x) => x.name !== 'default' && (x.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(x) : x) === s)?.name;
  }

  /** What `export = x` gives. */
  private whole(module: ts.Node): ts.Symbol | undefined {
    const whole = this.checker.getSymbolAtLocation(module)?.exports?.get('export=' as ts.__String);
    return whole && whole.flags & ts.SymbolFlags.Alias ? this.checker.getAliasedSymbol(whole) : whole;
  }

  /** `export = x`: the parts of x are the parts of the module. A class keeps its
   *  name for its objects: `events.once`, but `events.EventEmitter.on`. */
  private withoutWhole(parts: string[], at: ts.Declaration[], whole: ts.Symbol): void {
    const last = at[at.length - 1];
    if (last && whole.declarations?.includes(last)) {
      const member = at[at.length - 2];
      if (ts.isClassLike(last) && !(member && isStaticMember(member))) return;
      if (ts.isInterfaceDeclaration(last)) return;
      parts.pop();
      at.pop();
    }
    // const path: PlatformPath; export = path;
    const type = at[at.length - 1];
    if (parts.length < 2 || !type || !ts.isInterfaceDeclaration(type) || !(whole.flags & ts.SymbolFlags.Variable)) return;
    if (this.isTypeOf(whole, type)) parts.pop();
  }

  private isTypeOf(variable: ts.Symbol, type: ts.Declaration): boolean {
    return !!this.checker.getTypeOfSymbol(variable).getSymbol()?.declarations?.includes(type);
  }

  /** The name that a method has before its own name. */
  private holder(n: ts.InterfaceDeclaration | ts.ClassLikeDeclaration, name: string): string {
    if (!ts.isInterfaceDeclaration(n)) return name;
    // interface ArrayConstructor { from(…) }, declare var Array: ArrayConstructor
    const made = /^(.+)Constructor$/.exec(name);
    if (made && this.global(made[1]!)) return made[1]!;
    const plain = /^Readonly(Array|Map|Set)$/.exec(name);
    if (plain) return plain[1]!;
    if (name === 'CallableFunction' || name === 'NewableFunction') return 'Function';
    // interface Console { log(…) }, declare var console: Console
    const lower = name[0]!.toLowerCase() + name.slice(1);
    const variable = lower === name ? undefined : this.global(lower);
    if (variable && this.isTypeOf(variable, n)) return lower;
    return name;
  }

  /** The type, or the function, with this name that each file can use: `URL`, `fetch`. */
  globalType(name: string): ts.Type | undefined {
    if (!/^\w+$/.test(name)) return undefined;
    const type = this.global(name, ts.SymbolFlags.Interface | ts.SymbolFlags.Class);
    if (type) return this.checker.getDeclaredTypeOfSymbol(type);
    const f = this.global(name, ts.SymbolFlags.Function);
    return f && this.checker.getTypeOfSymbol(f);
  }

  private global(name: string, of: ts.SymbolFlags = ts.SymbolFlags.Value): ts.Symbol | undefined {
    const resolve = (this.checker as unknown as { resolveName?: Resolver }).resolveName;
    return resolve?.call(this.checker, name, undefined, of, false);
  }
}
