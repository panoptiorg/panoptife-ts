// The code of installed packages. A package that no rule and no model describes is
// read like a part of the program, when its files are plain code: the types of the
// package give the names, its code says what happens. So a small package with the
// client or the logger of a company needs no rules.
import * as fs from 'node:fs';
import { isBuiltin } from 'node:module';
import * as path from 'node:path';
import { entryFiles, packageName, type Json } from './imports.js';

interface PackageFile {
  /** its path from the project: `node_modules/@acme/result/dist/index.js` */
  readonly rel: string;
  readonly text: string;
}

interface Folder {
  readonly rel: string;
  /** without links */
  readonly real: string;
  readonly json: Json;
}

const CODE = ['svelte', 'import', 'module', 'node', 'default', 'require'];
const MAIN = ['svelte', 'module', 'main'];
const ENDINGS = ['', '.js', '.mjs', '.cjs', '.ts', '.svelte', '/index.js', '/index.mjs', '/index.cjs', '/index.ts'];
const READS = /\.(?:[cm]?[jt]s|[jt]sx|svelte)$/;
const TYPES = /\.d\.[cm]?ts$/;

/** Files that only a build or a check uses. */
const TOOL = /(^|\/)[\w.-]+\.config\.[cm]?[jt]s$/;

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

/** More text than this is a large library: it needs rules. */
const PACKAGE_LIMIT = 600_000;
const LIMIT = 5_000_000;

/** A line that a person or a plain compiler does not write. */
const LONG_LINE = 500;

/** `(e, t = {}) =>`, `function(e, t)`: the names in the first parentheses. */
const PARAMETERS = /(?:\bfunction\s*[\w$]*|[\w$#]+)?\s*\(([\w$\s,=]+)\)\s*(?:=>|\{)/g;
const KEYWORD_BEFORE = /\b(?:if|for|while|switch|catch|with)\s*$/;

/** The build made the names short: most parameters have one or two letters. */
function hasShortNames(text: string): boolean {
  let all = 0;
  let short = 0;
  for (const m of text.matchAll(PARAMETERS)) {
    if (KEYWORD_BEFORE.test(m[0].slice(0, m[0].indexOf('(')))) continue;
    for (const part of m[1]!.split(',')) {
      const name = part.split('=')[0]!.trim();
      if (!name) continue;
      all++;
      if (name.length <= 2) short++;
    }
  }
  return all >= 30 && short > all * 0.7;
}

/** The build made the code small: names of one letter, one line for all. */
function isSmall(text: string): boolean {
  if (hasShortNames(text)) return true;
  let long = 0;
  for (let from = 0; from < text.length; ) {
    const at = text.indexOf('\n', from);
    const end = at < 0 ? text.length : at;
    if (end - from > LONG_LINE) long += end - from;
    from = end + 1;
  }
  return long > text.length / 4;
}

export class Packages {
  readonly files: PackageFile[] = [];
  /** the packages whose code is in the program */
  readonly names = new Set<string>();
  private readonly folders = new Map<string, Folder | undefined>();
  private readonly byReal = new Map<string, Folder>();
  private readonly folderOf = new Map<string, Folder>();
  private readonly entries = new Map<string, string | undefined>();
  private readonly found = new Set<string>();
  private left = LIMIT;

  /** `isKnown`: a rule or a model describes the package, or the user leaves it out. */
  constructor(
    private readonly root: string,
    program: ReadonlyArray<{ rel: string; text: string }>,
    private readonly isKnown: (name: string) => boolean,
  ) {
    const own: PackageFile[] = program.filter((f) => !TOOL.test(f.rel));
    const scopes = new Set<string>();
    for (let next = own; next.length > 0; ) {
      const add: PackageFile[] = [];
      for (const f of next) {
        for (const spec of importsOf(f.text)) {
          if (spec.startsWith('.')) continue;
          const scope = /^@[^/]+\//.exec(spec)?.[0];
          // what a package needs for itself says little about the project, unless it is of the same family
          if (next !== own && !(scope && scopes.has(scope))) continue;
          const files = this.read(f.rel, spec);
          if (scope && next === own && files.length > 0) scopes.add(scope);
          add.push(...files);
        }
      }
      this.files.push(...add);
      next = add;
    }
    this.files.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  }

  /** The file with the code that an import names; undefined when the program does not have it. */
  entry(from: string, spec: string): string | undefined {
    if (/^[./]/.test(spec) || isBuiltin(spec)) return undefined;
    const key = `${path.posix.dirname(from)}\0${spec}`;
    if (!this.entries.has(key)) this.entries.set(key, this.find(from, spec));
    const file = this.entries.get(key);
    return file && this.found.has(file) ? file : undefined;
  }

  /** The path of a file of a package without links: the packages that it needs are beside this one. */
  realPath(rel: string): string | undefined {
    const f = this.folderOf.get(rel);
    return f && path.join(f.real, rel.slice(f.rel.length));
  }

  private find(from: string, spec: string): string | undefined {
    const name = packageName(spec);
    const folder = name === undefined || this.isKnown(name) ? undefined : this.folder(from, name);
    if (!folder) return undefined;
    for (const target of entryFiles(folder.json, spec.slice(name!.length + 1), CODE, MAIN)) {
      const file = this.existing(folder, path.posix.join(folder.rel, target));
      if (file) return file;
    }
    return this.existing(folder, path.posix.join(folder.rel, spec.slice(name!.length + 1) || 'index'));
  }

  /** The files of a package that an import brings: its entry, and what this one imports from the package. */
  private read(from: string, spec: string): PackageFile[] {
    if (this.entry(from, spec) || /^[./]/.test(spec) || isBuiltin(spec)) return [];
    const file = this.entries.get(`${path.posix.dirname(from)}\0${spec}`);
    if (!file || this.left <= 0) return [];
    const folder = this.folderOf.get(file)!;
    const out = new Map<string, PackageFile>();
    let size = 0;
    for (const work = [file]; work.length > 0; ) {
      const rel = work.pop()!;
      if (out.has(rel) || this.found.has(rel)) continue;
      const text = fs.readFileSync(path.join(this.root, rel), 'utf8');
      size += text.length;
      if (size > PACKAGE_LIMIT || size > this.left) return [];
      if (isSmall(text)) continue;
      out.set(rel, { rel, text });
      for (const s of importsOf(text)) {
        const at = s.startsWith('.') ? this.existing(folder, path.posix.join(path.posix.dirname(rel), s)) : undefined;
        if (at) work.push(at);
      }
    }
    if (!out.has(file)) return [];
    this.left -= size;
    this.names.add(packageName(spec)!);
    for (const rel of out.keys()) this.found.add(rel);
    return [...out.values()];
  }

  private existing(folder: Folder, target: string): string | undefined {
    if (!target.startsWith(`${folder.rel}/`)) return undefined;
    for (const ending of ENDINGS) {
      const rel = target + ending;
      if (!READS.test(rel) || TYPES.test(rel) || !isFile(path.join(this.root, rel))) continue;
      this.folderOf.set(rel, folder);
      return rel;
    }
    return undefined;
  }

  /** The folder of a package, for a file that imports it. */
  private folder(from: string, name: string): Folder | undefined {
    const real = this.realPath(from);
    for (const start of [path.join(this.root, from), real]) {
      if (!start) continue;
      for (let at = path.dirname(start); at.startsWith(this.root); at = path.dirname(at)) {
        const found = path.basename(at) === 'node_modules' ? undefined : this.installed(path.join(at, 'node_modules', name));
        if (found) return found;
        const beside = path.basename(at) === 'node_modules' ? this.installed(path.join(at, name)) : undefined;
        if (beside) return beside;
      }
    }
    return undefined;
  }

  private installed(at: string): Folder | undefined {
    if (!this.folders.has(at)) this.folders.set(at, this.open(at));
    return this.folders.get(at);
  }

  private open(at: string): Folder | undefined {
    let json: Json;
    let real: string;
    try {
      json = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')) as Json;
      real = fs.realpathSync(at);
    } catch {
      return undefined;
    }
    // a link to a package of the project itself
    if (!real.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
    const known = this.byReal.get(real);
    if (known) return known;
    const folder = { rel: path.relative(this.root, at).split(path.sep).join('/'), real, json };
    this.byReal.set(real, folder);
    return folder;
  }
}

export function importsOf(text: string): string[] {
  return [...new Set([...text.matchAll(IMPORT)].map((m) => m[2]!))];
}

function isFile(at: string): boolean {
  return fs.statSync(at, { throwIfNoEntry: false })?.isFile() ?? false;
}
