// Where an import leads: to a file of the project, or to the types of an
// installed package.
import * as fs from 'node:fs';
import { isBuiltin } from 'node:module';
import * as path from 'node:path';
import ts from 'typescript';
import { aliasTargetOf, importNames, type ImportNames } from '../repo.js';

/** The endings that an import can leave out. */
const ENDINGS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.svelte.ts', '.svelte.js'];

/** Folders that a build writes from `src`. */
const BUILT = new Set(['dist', 'build', 'out', 'lib', 'es', 'esm', 'cjs', 'types']);

const CONDITIONS = ['source', 'development', 'svelte', 'types', 'import', 'module', 'node', 'default', 'require'];
const MAIN = ['source', 'svelte', 'types', 'typings', 'module', 'main'];

/** A folder that says what names its files can import. */
interface Folder {
  readonly rel: string;
  readonly names: ImportNames;
  /** `baseUrl` of tsconfig.json, from the project */
  readonly base?: string;
}

/** What a package.json has. */
export type Json = Record<string, unknown>;

/** A package of the project itself. */
interface Package {
  readonly rel: string;
  readonly json: Json;
}

/** `@acme/ui` for `@acme/ui/button`; undefined for a name that no package can have. */
export function packageName(spec: string): string | undefined {
  const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  return /^(@[\w.-]+\/)?[\w.-]+$/.test(name) ? name : undefined;
}

const join = (a: string, b: string): string => path.posix.normalize(path.posix.join(a, b));

export class Imports {
  /** packages that the code names and that are not installed */
  readonly missing = new Set<string>();
  private readonly folders = new Map<string, Folder | undefined>();
  private readonly packages = new Map<string, Package>();
  private readonly installed = new Map<string, ts.ResolvedModuleFull | undefined>();

  constructor(
    private readonly root: string,
    private readonly files: ReadonlySet<string>,
    private readonly options: ts.CompilerOptions,
    private readonly host: ts.ModuleResolutionHost,
  ) {
    const seen = new Set<string>();
    for (const f of files) {
      if (/(^|\/)node_modules\//.test(f)) continue;
      for (let at = path.posix.dirname(f); !seen.has(at); at = path.posix.dirname(at)) {
        seen.add(at);
        const json = readJson(path.join(root, at, 'package.json'));
        if (typeof json?.name === 'string' && !this.packages.has(json.name)) this.packages.set(json.name, { rel: at, json });
      }
    }
  }

  /** The file of the project that an import names. */
  file(from: string, spec: string): string | undefined {
    if (/^\.\.?(\/|$)/.test(spec)) return this.existing(join(path.posix.dirname(from), spec));
    if (spec.startsWith('/')) return undefined;
    for (let at = path.posix.dirname(from); ; at = path.posix.dirname(at)) {
      const folder = this.folder(at);
      if (folder) {
        const target = aliasTargetOf(folder.names, spec);
        const found = target && !target.startsWith('<') ? this.existing(join(at, target)) : undefined;
        if (found) return found;
        const based = folder.base === undefined ? undefined : this.existing(join(folder.base, spec));
        if (based) return based;
      }
      if (at === '.') break;
    }
    return this.ofPackage(spec);
  }

  /** The types of an installed package. */
  types(from: string, spec: string): ts.ResolvedModuleFull | undefined {
    const key = `${path.dirname(from)}\0${spec}`;
    if (this.installed.has(key)) return this.installed.get(key);
    const found = ts.resolveModuleName(spec, from, this.options, this.host).resolvedModule;
    const typed = found && /\.d\.[cm]?ts$/.test(found.resolvedFileName) ? found : undefined;
    this.installed.set(key, typed);
    if (!found && from.startsWith(this.root) && !from.includes('/node_modules/')) this.miss(from, spec);
    return typed;
  }

  private miss(from: string, spec: string): void {
    if (/^(\.|\/|[a-z]+:)/.test(spec) || isBuiltin(spec) || /\.\w+(\?.*)?$/.test(spec)) return;
    const name = packageName(spec);
    if (name === undefined || this.packages.has(name)) return;
    for (let at = path.dirname(from); at.startsWith(this.root); at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'node_modules', name))) return;
      const alias = this.folder(path.relative(this.root, at) || '.');
      if (alias && aliasTargetOf(alias.names, spec) !== null) return;
    }
    this.missing.add(name);
  }

  private existing(target: string): string | undefined {
    // `./x.js` in the code can be the file x.ts
    const js = /\.([cm]?)js(x?)$/.exec(target);
    if (js) {
      const stem = target.slice(0, -js[0].length);
      for (const ending of js[1] ? [`.${js[1]}ts`] : ['.ts', '.tsx']) {
        if (this.files.has(stem + ending)) return stem + ending;
      }
    }
    if (this.files.has(target)) return target;
    for (const stem of [target, target === '.' ? 'index' : `${target}/index`]) {
      for (const ending of ENDINGS) if (this.files.has(stem + ending)) return stem + ending;
    }
    return undefined;
  }

  private folder(rel: string): Folder | undefined {
    if (!this.folders.has(rel)) {
      const dir = path.join(this.root, rel);
      const own = rel === '.' || ['package.json', 'tsconfig.json', 'svelte.config.js', 'svelte.config.ts'].some((f) => fs.existsSync(path.join(dir, f)));
      const base = own ? baseUrl(path.join(dir, 'tsconfig.json')) : undefined;
      const from = base === undefined ? undefined : path.relative(this.root, base).split(path.sep).join('/');
      this.folders.set(rel, own ? { rel, names: importNames(dir), base: from?.startsWith('..') ? undefined : from } : undefined);
    }
    return this.folders.get(rel);
  }

  /** `@scope/name/sub` of a package in the same project: its source, not what a
   *  build wrote from it. */
  private ofPackage(spec: string): string | undefined {
    const parts = spec.split('/');
    const n = spec.startsWith('@') ? 2 : 1;
    const own = this.packages.get(parts.slice(0, n).join('/'));
    if (!own) return undefined;
    const sub = parts.slice(n).join('/');
    for (const target of entryFiles(own.json, sub, CONDITIONS, MAIN)) {
      const found = this.source(own.rel, target);
      if (found) return found;
    }
    const names = sub ? [`src/${sub}`, sub] : ['src/index', 'index', 'src/main', 'main'];
    for (const name of names) {
      const found = this.existing(join(own.rel, name));
      if (found) return found;
    }
    return undefined;
  }

  private source(rel: string, target: string): string | undefined {
    const parts = path.posix.normalize(target).split('/');
    const file = parts.pop()!;
    const stem = file.replace(/(\.d)?\.[cm]?[jt]sx?$/, '');
    // dist/index.js, dist/esm/index.js, dist/src/index.js
    const folders = [parts];
    const rest = [...parts];
    while (rest.length && BUILT.has(rest[0]!)) {
      rest.shift();
      folders.push(['src', ...rest], [...rest]);
    }
    for (const f of folders) {
      const found = this.existing(join(rel, [...f, file].join('/'))) ?? this.existing(join(rel, [...f, stem].join('/')));
      if (found) return found;
    }
    return undefined;
  }
}

/** The files that package.json gives for the package or for a part of it.
 *  `conditions`: the keys of `exports` that count, in this order; `main`: the
 *  other keys that name a file. */
export function entryFiles(json: Json, sub: string, conditions: readonly string[], main: readonly string[]): string[] {
  const out: string[] = [];
  const add = (v: unknown, star: string): void => {
    if (typeof v === 'string') out.push(v.replace(/\*/g, () => star));
    else if (Array.isArray(v)) v.forEach((x) => add(x, star));
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const c of conditions) if (c in o) add(o[c], star);
    }
  };
  const exports = json.exports;
  const key = sub ? `./${sub}` : '.';
  if (exports && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).some((k) => k.startsWith('.'))) {
    const map = exports as Record<string, unknown>;
    if (key in map) add(map[key], '');
    for (const k of Object.keys(map)) {
      const at = k.indexOf('*');
      if (at >= 0 && key.startsWith(k.slice(0, at)) && key.endsWith(k.slice(at + 1)) && key.length >= k.length - 1) {
        add(map[k], key.slice(at, key.length - (k.length - at - 1)));
      }
    }
  } else if (!sub) add(exports, '');
  if (!sub) for (const k of main) add(json[k], '');
  return out;
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** `baseUrl` of a tsconfig.json, also when it comes from a file that it extends. */
function baseUrl(file: string, depth = 0): string | undefined {
  const text = depth > 5 ? undefined : ts.sys.readFile(file);
  if (text === undefined) return undefined;
  const config = ts.parseConfigFileTextToJson(file, text).config as Record<string, unknown> | undefined;
  const own = (config?.compilerOptions as Record<string, unknown> | undefined)?.baseUrl;
  if (typeof own === 'string') return path.resolve(path.dirname(file), own);
  const parents = config?.extends;
  for (const e of Array.isArray(parents) ? parents : [parents]) {
    if (typeof e !== 'string' || !e.startsWith('.')) continue;
    const found = baseUrl(path.resolve(path.dirname(file), e.endsWith('.json') ? e : `${e}.json`), depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}
