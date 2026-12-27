// NestJS: what stands in front of the address of a controller. The program says
// it at three places: `app.setGlobalPrefix('api')`, `app.enableVersioning()` and
// `RouterModule.register([{ path: 'admin', module: AdminModule }])`.
import ts from 'typescript';
import type { Entries } from './entries.js';
import { bare, type Project } from './project.js';
import { joined } from './routers.js';
import { HOLE } from './texts.js';

const CORE = '@nestjs/core';
const COMMON = '@nestjs/common';

type Class = ts.ClassLikeDeclaration;

/** One program of the project: `NestFactory.create(AppModule)`. */
interface App {
  /** undefined: the module is not known, so each controller can be in it */
  readonly controllers?: ReadonlySet<Class>;
  prefix: string;
  /** `v` when a version is a part of the address */
  version?: string;
  usual?: ts.Expression;
}

export class Nest {
  private apps?: App[];
  /** the paths of the modules, from `RouterModule.register` */
  private readonly paths = new Map<Class, string>();

  constructor(
    private readonly p: Project,
    private readonly entries: Entries,
  ) {}

  /** The addresses of a method of a controller. `own`: `users/:id`. */
  addresses(controller: Class, method: ts.MethodDeclaration, own: string): string[] {
    this.apps ??= this.read();
    const apps = this.apps.filter((a) => !a.controllers || a.controllers.has(controller));
    const module = [...this.paths].filter(([m]) => this.controllersOf(m, new Set(), false).has(controller)).map(([, path]) => path);
    const out = new Set<string>();
    for (const app of apps.length ? apps : [{ prefix: '' } as App]) {
      for (const v of this.versions(app, controller, method)) for (const m of module.length ? module : ['']) out.add(joined(app.prefix, v, m, own));
    }
    return [...out];
  }

  private versions(app: App, c: Class, m: ts.MethodDeclaration): string[] {
    if (app.version === undefined) return [''];
    const [first] = this.argumentsOf(c, 'Controller');
    const given = this.argumentsOf(m, 'Version')[0] ?? (first && this.entries.member(first, 'version')) ?? app.usual;
    if (!given) return [''];
    const texts = this.entries.texts(given);
    if (texts.length) return texts.map((v) => `${app.version}${v}`);
    return [bare(given).getText().endsWith('VERSION_NEUTRAL') ? '' : HOLE];
  }

  /** The arguments of the decorator with this name. */
  private argumentsOf(n: Class | ts.MethodDeclaration, name: string): readonly ts.Expression[] {
    for (const d of ts.getDecorators(n) ?? []) {
      const e = bare(d.expression);
      if (ts.isCallExpression(e) && this.p.library.callee(e)?.name === `${COMMON}.${name}`) return e.arguments;
    }
    return [];
  }

  private read(): App[] {
    const apps = new Map<ts.Node | undefined, App>();
    const appOf = (e: ts.Expression): App => {
      const made = this.entries.made(e) ?? e;
      let app = apps.get(made);
      if (!app) {
        const module = ts.isCallExpression(made) && made.arguments[0] ? this.p.classAt(made.arguments[0])?.node : undefined;
        app = { controllers: module && this.controllersOf(module, new Set(), true), prefix: '' };
        apps.set(made, app);
      }
      return app;
    };
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const name = n.expression.name.text;
        const [first] = n.arguments;
        if (name === 'setGlobalPrefix' && first) appOf(n.expression.expression).prefix = this.p.texts.of(first) ?? HOLE;
        else if (name === 'enableVersioning') this.versioning(appOf(n.expression.expression), first);
        else if (name === 'register' && first && this.p.library.callee(n)?.name === `${CORE}.RouterModule.register`) this.modules(first, '');
      }
      ts.forEachChild(n, visit);
    };
    for (const sf of this.p.files) if (/setGlobalPrefix|enableVersioning|RouterModule/.test(sf.text)) visit(sf);
    return [...apps.values()];
  }

  private versioning(app: App, options: ts.Expression | undefined): void {
    const type = options && this.entries.member(options, 'type');
    // a header or the media type can have the version too
    if (type && !type.getText().endsWith('.URI')) return;
    const prefix = options && this.entries.member(options, 'prefix');
    app.version = prefix ? (this.p.texts.of(prefix) ?? '') : 'v';
    app.usual = options && this.entries.member(options, 'defaultVersion');
  }

  /** `[{ path: 'admin', module: AdminModule, children: [UsersModule, …] }]` */
  private modules(e: ts.Expression, above: string): void {
    const list = this.entries.literal(e);
    if (!list || !ts.isArrayLiteralExpression(list)) return;
    for (const x of list.elements) {
      const path = this.entries.member(x, 'path');
      const at = path ? joined(above, this.p.texts.of(path) ?? HOLE) : above;
      const module = this.p.classAt(this.entries.member(x, 'module') ?? x)?.node;
      if (module) this.paths.set(module, at);
      const children = this.entries.member(x, 'children');
      if (children) this.modules(children, at);
    }
  }

  /** The controllers of a module, and of those that it imports. */
  private controllersOf(module: Class, seen: Set<Class>, all: boolean): Set<Class> {
    const out = new Set<Class>();
    if (seen.has(module)) return out;
    seen.add(module);
    const [parts] = this.argumentsOf(module, 'Module');
    const listed = (name: string): readonly ts.Expression[] => {
      const from = parts && this.entries.member(parts, name);
      const list = from && this.entries.literal(from);
      return list && ts.isArrayLiteralExpression(list) ? list.elements : [];
    };
    for (const x of listed('controllers')) {
      const c = this.p.classAt(x)?.node;
      if (c) out.add(c);
    }
    for (const x of all ? listed('imports') : []) {
      const c = this.importedModule(x);
      if (c) for (const y of this.controllersOf(c, seen, all)) out.add(y);
    }
    return out;
  }

  /** `UsersModule`, `UsersModule.forRoot(…)`, `forwardRef(() => UsersModule)` */
  private importedModule(e0: ts.Expression): Class | undefined {
    const e = bare(e0);
    if (!ts.isCallExpression(e)) return this.p.classAt(e)?.node;
    const f = bare(e.expression);
    if (ts.isPropertyAccessExpression(f)) return this.p.classAt(f.expression)?.node;
    const given = e.arguments[0] && bare(e.arguments[0]);
    return given && ts.isArrowFunction(given) && !ts.isBlock(given.body) ? this.p.classAt(given.body)?.node : undefined;
  }
}
