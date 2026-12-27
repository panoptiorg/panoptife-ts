// Frameworks that call functions by the name of their file and of their export:
// `src/routes/users/+server.ts` with `GET`, `app/users/page.tsx`, `server/api/x.get.ts`.
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { canonPath, HTTP_METHODS, httpContractName } from '../http.js';
import { hasDirective, looksLikeNext, nextRoots, routeFileOf, svelteKitPageDirs, svelteKitPageRoute, svelteKitPath, type NextRoots } from '../routes.js';
import type { Entries, Entry } from './entries.js';
import { isFunctionNode, type FunctionNode, type Project } from './project.js';
import { flatRoute, hasFlatRoutes } from './remix.js';

/** A folder with a package.json: an application of its own. */
interface App {
  readonly folder: string;
  readonly uses: ReadonlySet<string>;
  readonly next?: NextRoots;
  readonly isLambda: boolean;
  /** SvelteKit: the folders of the pages */
  readonly pages: Set<string>;
  /** Remix and React Router: the names of the files say the addresses */
  readonly flat: boolean;
}

const KIT = '@sveltejs/kit';
const LAMBDA_FILES = ['serverless.yml', 'serverless.yaml', 'serverless.ts', 'template.yml', 'template.yaml', 'samconfig.toml'];

export function addConventions(p: Project, entries: Entries): void {
  const apps = new Map<string, App>();
  const files = p.files.filter((sf) => !p.isInstalled(sf)).map((sf) => {
    const rel = p.pathOf(sf)!;
    const app = appOf(p, rel, apps);
    return { sf, app, rel: app.folder ? rel.slice(app.folder.length + 1) : rel };
  });
  for (const app of new Set(files.map((f) => f.app))) {
    for (const dir of svelteKitPageDirs(files.filter((f) => f.app === app).map((f) => f.rel))) app.pages.add(dir);
  }
  for (const { sf, app, rel } of files) new RouteFile(entries, sf, app, rel).add();
}

function appOf(p: Project, rel: string, known: Map<string, App>): App {
  let folder = path.posix.dirname(rel);
  while (folder !== '.' && !fs.existsSync(path.join(p.folder, folder, 'package.json'))) folder = path.posix.dirname(folder);
  if (folder === '.') folder = '';
  let app = known.get(folder);
  if (!app) {
    const at = path.join(p.folder, folder);
    const uses = packagesOf(at);
    app = {
      folder,
      uses,
      next: looksLikeNext(at, uses) ? nextRoots(at) : undefined,
      isLambda: uses.has('aws-lambda') || uses.has('@types/aws-lambda') || LAMBDA_FILES.some((f) => fs.existsSync(path.join(at, f))),
      pages: new Set(),
      flat: hasFlatRoutes(at, uses),
    };
    known.set(folder, app);
  }
  return app;
}

function packagesOf(folder: string): Set<string> {
  try {
    const own = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as Record<string, object | undefined>;
    return new Set(['dependencies', 'devDependencies', 'peerDependencies'].flatMap((k) => Object.keys(own[k] ?? {})));
  } catch {
    return new Set();
  }
}

const http = (method: string, at: string): Entry => ({ kind: 'http', contract: httpContractName(method, canonPath(at)), params: [] });
const page = (at: string): Entry => ({ kind: 'page', contract: `page:${canonPath(at)}`, params: [] });

class RouteFile {
  constructor(
    private readonly entries: Entries,
    private readonly sf: ts.SourceFile,
    private readonly app: App,
    private readonly rel: string,
  ) {}

  add(): void {
    const name = path.posix.basename(this.rel).replace(/\.[^.]*$/, '');
    if (this.rel.includes('src/routes/')) this.svelteKit(name);
    if (/(^|\/)hooks(\.server)?$/.test(this.rel.replace(/\.[^.]*$/, ''))) {
      for (const f of ['handle', 'handleError', 'handleFetch']) this.export(f, undefined, [`${KIT}.HandleInput`]);
    }
    if (this.app.next) this.next(name, this.app.next);
    if (this.uses(/^(@remix-run\/|react-router$|@react-router\/)/) && /^app\//.test(this.rel)) this.remix();
    if (this.uses(/^astro$/) && this.rel.startsWith('src/pages/')) this.astro();
    if (this.uses(/^(nuxt|nitropack|h3|nitro)$/)) this.nitro();
    if (this.app.isLambda) this.export('handler', { kind: 'http', contract: '', params: [] }, ['aws-lambda.Event']);
    for (const { fn, names } of this.entries.exportedMembers(this.sf, 'default')) {
      if (names[0] === 'fetch') this.entries.add(fn, { kind: 'http', contract: '', params: [] }, ['Request']); // a worker
    }
    if (this.app.next || this.uses(/^react(-dom)?$/)) this.actions();
  }

  private uses(name: RegExp): boolean {
    return [...this.app.uses].some((u) => name.test(u));
  }

  private export(name: string, entry: Entry | undefined, gives: readonly string[]): void {
    for (const fn of this.entries.exported(this.sf, name)) this.entries.add(fn, entry, gives);
  }

  private svelteKit(name: string): void {
    const at = svelteKitPath(this.rel);
    if (at === null) return;
    if (name === '+server') {
      for (const m of HTTP_METHODS) this.export(m, http(m, at), [`${KIT}.RequestEvent`]);
      this.export('fallback', http('', at), [`${KIT}.RequestEvent`]);
    } else if (name === '+page.server' || name === '+layout.server') {
      for (const fn of this.entries.exported(this.sf, 'load')) {
        const routes = svelteKitPageRoute(this.rel, 'load', this.app.pages);
        if (routes.length === 0) this.entries.add(fn, undefined, [`${KIT}.ServerLoadEvent`]);
        for (const r of routes) this.entries.add(fn, http(r.method, r.path), [`${KIT}.ServerLoadEvent`]);
      }
      for (const { fn } of this.entries.exportedMembers(this.sf, 'actions')) this.entries.add(fn, http('POST', at), [`${KIT}.RequestEvent`]);
    } else if (name === '+page' || name === '+layout') {
      this.export('load', page(at), [`${KIT}.LoadEvent`]);
    }
  }

  private next(name: string, roots: NextRoots): void {
    const file = routeFileOf(this.rel, true, roots);
    const route = ['next/server.NextRequest', 'next.RouteContext'];
    if (file?.framework === 'next-app') for (const m of HTTP_METHODS) this.export(m, http(m, file.display), route);
    if (file?.framework === 'next-pages-api') this.export('default', http('', file.display), ['next.NextApiRequest', 'next.NextApiResponse']);
    if (file?.framework === 'next-page') {
      this.export('default', page(file.display), ['next.PageProps']);
      this.export('generateMetadata', undefined, ['next.PageProps']);
    }
    if (/^(src\/)?pages\//.test(this.rel)) this.export('getServerSideProps', undefined, ['next.GetServerSidePropsContext']);
    if (name === 'middleware' || name === 'proxy') this.export(name, { kind: 'http', contract: '', params: [] }, ['next/server.NextRequest']);
  }

  private remix(): void {
    const at = this.app.flat ? flatRoute(this.rel) : undefined;
    const entry = (method: string): Entry => (at === undefined ? { kind: 'http', contract: '', params: [] } : http(method, at));
    const gives = ['react-router.LoaderFunctionArgs'];
    this.export('loader', entry('GET'), gives);
    this.export('action', entry(''), gives);
    for (const name of ['clientLoader', 'clientAction']) this.export(name, { kind: 'http', contract: '', params: [] }, gives);
  }

  private astro(): void {
    const at = '/' + this.rel.slice('src/pages/'.length).replace(/\.[^./]*$/, '').replace(/(^|\/)index$/, '');
    for (const m of [...HTTP_METHODS, 'ALL']) this.export(m, http(m === 'ALL' ? '' : m, at), ['astro.APIContext']);
  }

  /** `server/api/users/[id].get.ts` */
  private nitro(): void {
    const m = /(?:^|\/)(?:server\/)?(api|routes)\/(.+)\.[cm]?[jt]s$/.exec(this.rel);
    if (!m) return;
    const parts = (m[1] === 'api' ? `api/${m[2]}` : m[2]!).split('/');
    const [last = '', method = ''] = parts.pop()!.split('.');
    if (last !== 'index') parts.push(last);
    this.export('default', http(method.toUpperCase(), `/${parts.join('/')}`), ['h3.H3Event']);
  }

  /** React: the browser can call each exported function of a file with
   *  `'use server'`, and each function that starts with it. */
  private actions(): void {
    const all = (fn: FunctionNode): Entry => ({ kind: 'action', contract: '', params: fn.parameters.map((_, i) => i) });
    if (hasDirective(this.sf.statements, 'use server')) {
      const names = this.entries.exportsOf(this.sf);
      for (const n of names) for (const fn of this.entries.exported(this.sf, n)) this.entries.add(fn, all(fn));
      return;
    }
    if (!this.sf.text.includes('use server')) return;
    const visit = (n: ts.Node): void => {
      if (isFunctionNode(n) && n.body && ts.isBlock(n.body) && hasDirective(n.body.statements, 'use server')) this.entries.add(n, all(n));
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
  }
}
