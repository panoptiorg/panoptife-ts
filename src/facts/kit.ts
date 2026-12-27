// SvelteKit calls the `load` functions of a page and of the layouts around it,
// and gives what they return to the components. No file of the project has this
// code, so it is written here: one function for each page and each endpoint.
import * as path from 'node:path';
import ts from 'typescript';
import type { Unit } from './program.js';
import { propertyName } from './project.js';
import { Changed, Rewrite } from './rewrite.js';

const ROUTE = /^((?:.*\/)?src)\/routes(?:\/.*)?\/(\+page(?:@[^/]*)?\.svelte|\+server\.[jt]s)$/;

export function kitRoutes(units: readonly Unit[]): Unit[] {
  const files = new Map(units.map((u) => [u.rel, u.text]));
  const out: Unit[] = [];
  for (const { rel } of units) {
    const [, src, name] = ROUTE.exec(rel) ?? [];
    if (!src || !name) continue;
    const route = new Route(files, src, path.posix.dirname(rel));
    const text = name === '+server.ts' || name === '+server.js' ? route.endpoint(rel) : route.page(rel);
    if (text) out.push(callerOf(rel, text));
  }
  return out;
}

/** Code of a framework that calls a file of the project. Its place is the file. */
export function callerOf(rel: string, text: string): Unit {
  return { rel: `${rel}.__route.ts`, shown: rel, text, changed: new Changed('', text, [new Rewrite('').add(text, 0)]) };
}

class Route {
  private readonly imports: string[] = [];
  private readonly lines: string[] = ['const event: any = { locals: {} };'];
  private made = 0;

  constructor(
    private readonly files: ReadonlyMap<string, string>,
    private readonly src: string,
    private readonly folder: string,
  ) {}

  /** The hook runs before each request, and the route sees what it puts into `locals`. */
  private hook(): boolean {
    const file = this.script(`${this.src}/hooks.server`, 'handle');
    if (file) this.lines.push(`await ${this.use(file)}.handle({ event, resolve: async () => undefined });`);
    return file !== undefined;
  }

  endpoint(rel: string): string | undefined {
    if (!this.hook()) return undefined;
    const at = this.use(rel);
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'fallback']) if (this.has(rel, m)) this.lines.push(`await ${at}.${m}(event);`);
    return this.text();
  }

  page(rel: string): string {
    this.hook();
    const folders: string[] = [];
    for (let at = this.folder; at !== this.src; at = path.posix.dirname(at)) folders.unshift(at);
    let above = { server: '{}', all: '{}' };
    const shown: string[] = [];
    for (const at of folders) {
      above = this.load(at, '+layout', above);
      const layout = [...this.files.keys()].find((f) => path.posix.dirname(f) === at && /^\+layout(@.*)?\.svelte$/.test(path.posix.basename(f)));
      if (layout) shown.push(`${this.useDefault(layout)}({ data: ${above.all} });`);
    }
    const { all } = this.load(this.folder, '+page', above);
    // each component of the page can read them as `page.data` and `page.form`
    this.imports.push("import { page } from '$app/state';");
    this.lines.push(`const form = ${this.actions()};`, `page.data = ${all};`, 'page.form = form;');
    this.lines.push(...shown, `${this.useDefault(rel)}({ data: ${all}, form });`);
    return this.text();
  }

  /** Runs the `load` functions of a folder; what the pages below it get. */
  private load(folder: string, of: string, above: { server: string; all: string }): { server: string; all: string } {
    const next = { ...above };
    const run = (file: string, given: string, before: string): string => {
      const name = `d${this.made++}`;
      this.lines.push(`const ${name} = await ${this.use(file)}.load({ ...event, ${given}parent: async () => (${before}) });`);
      return name;
    };
    const merged = (before: string, own: string): string => {
      const name = `d${this.made++}`;
      this.lines.push(`const ${name} = { ...${before}, ...${own} };`);
      return name;
    };
    const onServer = this.script(`${folder}/${of}.server`, 'load');
    const both = this.script(`${folder}/${of}`, 'load');
    let own = '';
    if (onServer) {
      own = run(onServer, '', above.server);
      next.server = merged(above.server, own);
    }
    if (both) own = run(both, own && `data: ${own}, `, above.all);
    if (own) next.all = merged(above.all, own);
    return next;
  }

  private actions(): string {
    const file = this.script(`${this.folder}/+page.server`, 'actions');
    if (!file) return 'undefined';
    const all = this.use(file);
    const name = `d${this.made++}`;
    const calls = actionNames(this.files.get(file)!).map((n) => `event.is === ${JSON.stringify(n)} ? await ${all}.actions[${JSON.stringify(n)}](event) : `);
    this.lines.push(`const ${name}: any = ${calls.join('')}undefined;`);
    return `{ ...${name}, ...${name}.data }`; // `fail(400, data)` has the data in a part
  }

  private script(name: string, exports: string): string | undefined {
    return [`${name}.ts`, `${name}.js`].find((f) => this.has(f, exports));
  }

  private has(file: string, name: string): boolean {
    return new RegExp(`\\b${name}\\b`).test(this.files.get(file) ?? '');
  }

  private use(file: string): string {
    const name = `m${this.made++}`;
    this.imports.push(`import * as ${name} from '${this.pathTo(file.replace(/\.[jt]s$/, ''))}';`);
    return name;
  }

  private useDefault(file: string): string {
    const name = `C${this.made++}`;
    this.imports.push(`import ${name} from '${this.pathTo(file)}';`);
    return name;
  }

  private pathTo(file: string): string {
    const to = path.posix.relative(this.folder, file);
    return to.startsWith('.') ? to : `./${to}`;
  }

  private text(): string {
    return `${this.imports.join('\n')}\nexport async function request() {\n${this.lines.join('\n')}\n}\n`;
  }
}

/** `export const actions = { default: …, remove: … }` */
function actionNames(text: string): string[] {
  const out: string[] = [];
  for (const st of ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest).statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      let e = ts.isIdentifier(d.name) && d.name.text === 'actions' ? d.initializer : undefined;
      while (e && (ts.isSatisfiesExpression(e) || ts.isAsExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
      if (e && ts.isObjectLiteralExpression(e)) out.push(...e.properties.flatMap((m) => propertyName(m.name) ?? []));
    }
  }
  return out;
}
