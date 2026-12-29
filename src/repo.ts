// Repo layout: source walk, path aliases, git commit, schema location.
// Everything here is derived syntactically and works without the target's
// node_modules (the walk skips it): `svelte.config.{js,ts,mjs}` is parsed,
// never executed.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const SRC_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.svelte']);
/** React code also lives in `.jsx`, and CommonJS
 *  modules in `.cjs`. Joined to the walk with JSX on (`--no-jsx` keeps the
 *  previous walk byte for byte). */
const SRC_EXT_JSX = new Set([...SRC_EXT, '.jsx', '.cjs']);
/** The file extensions the walk reads. */
export function sourceExtensions(jsx: boolean): string[] {
  return [...(jsx ? SRC_EXT_JSX : SRC_EXT)].sort();
}
const SKIP_DIR = new Set([
  'node_modules',
  '.git',
  '.svelte-kit',
  'dist',
  'build',
  'coverage',
  '__tests__',
  '__mocks__',
  '.turbo',
  '.vercel',
]);

/** `$services` stands for the folder `src/services`. */
interface Alias {
  prefix: string;
  target: string;
}

/** The names that an import can use for files of the repository. */
export interface ImportNames {
  alias: Alias[];
  /** package.json `"imports"`: the raw keys (with any `*`) and package-relative
   *  targets (with any `*`), resolved against the repo dir */
  pkgImports: Array<{ key: string; target: string }>;
}

export interface RepoInfo extends ImportNames {
  dir: string;
  repoId: string;
  commitSha: string;
  /** absolute paths, sorted */
  files: string[];
  schemaPaths: string[];
  /** `.tsx`/`.jsx` (and `index.tsx`/`index.jsx`) are import candidates — the
   *  `--no-jsx` switch */
  jsx: boolean;
}

interface LoadOpts {
  /** walk `.jsx`/`.cjs`, resolve imports to `.tsx`/`.jsx` */
  jsx?: boolean;
  /** top-level directories walked even when `src/`
   *  exists (Next.js serves a root `app/`/`pages/` over `src/app`) */
  extraRoots?: string[];
}

function isTestFile(rel: string): boolean {
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) ||
    rel.includes('/__tests__/') ||
    rel.includes('/__mocks__/') ||
    rel.startsWith('tests/')
  );
}

/** Deterministic depth-first walk with sorted entries. */
function walk(root: string, rel = '', ext: ReadonlySet<string> = SRC_EXT): string[] {
  const out: string[] = [];
  const abs = rel ? path.join(root, rel) : root;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIR.has(e.name) || e.name.startsWith('.')) continue;
      out.push(...walk(root, r, ext));
    } else if (e.isFile()) {
      if (!ext.has(path.extname(e.name))) continue;
      if (e.name.endsWith('.d.ts')) continue;
      if (isTestFile(r)) continue;
      out.push(r);
    }
  }
  return out;
}

function gitSha(dir: string): string {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/** The names that `svelte.config` and `vite.config` give to folders, read
 *  without running the files. The project's own names come before the names of a
 *  shared package. */
function configAliases(dir: string): Alias[] {
  const own: Alias[] = [];
  const shared: Alias[] = [];
  for (const config of ['svelte.config', 'vite.config']) {
    for (const ending of ['.js', '.ts', '.mjs', '.mts']) {
      const file = path.join(dir, config + ending);
      if (!fs.existsSync(file)) continue;
      const sf = parsed(file);
      own.push(...aliasEntriesOf(sf, dir));
      // Many repositories wrap their config in a shared package's factory:
      // `export default await defineConfig({ kit: { alias: {...} } })` with the
      // factory imported from a bare package specifier. The factory adds its
      // own literal aliases (and spreads the user's entries after them), so
      // they are read from the installed package file the same way.
      shared.push(...sharedConfigAliases(dir, sf));
      break;
    }
  }
  return [...own, ...shared];
}

const parsed = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

/** The entries of every property named `alias`: an object, or a list of
 *  `{ find, replacement }`. The object, or an object that it spreads, can be a
 *  constant of the file or of a file that it imports with a relative path. A
 *  target that is not a constant path is not guessed: the alias stays out.
 *  `root` is given for files of the project only: a path that a package builds
 *  from its own folder names nothing in the project. */
function aliasEntriesOf(sf: ts.SourceFile, root?: string): Alias[] {
  const aliases: Alias[] = [];
  const add = (key: string | null, value: ts.Expression, from: ts.SourceFile): void => {
    const target = key ? folderOf(value, from, root) : null;
    if (!key || !target) return;
    // `$shared/*` matches `$shared/x`: the alias is the prefix, the `*` adds nothing
    aliases.push({ prefix: key.replace(/\/\*$/, ''), target: target.replace(/\/?\*$/, '') });
  };
  const entries = (value: ts.Expression, from: ts.SourceFile, depth: number): void => {
    if (depth > 5) return;
    const at = constantOf(value, from);
    if (!at) return;
    if (ts.isArrayLiteralExpression(at.value)) {
      for (const item of at.value.elements) {
        if (!ts.isObjectLiteralExpression(item)) continue;
        const part = (name: string): ts.Expression | undefined =>
          item.properties.filter(ts.isPropertyAssignment).find((p) => p.name.getText(at.file) === name)?.initializer;
        const find = part('find');
        const replacement = part('replacement');
        if (find && replacement && ts.isStringLiteralLike(find)) add(find.text, replacement, at.file);
      }
    } else if (ts.isObjectLiteralExpression(at.value)) {
      for (const entry of at.value.properties) {
        if (ts.isSpreadAssignment(entry)) entries(entry.expression, at.file, depth + 1);
        if (!ts.isPropertyAssignment(entry)) continue;
        const named = ts.isIdentifier(entry.name) || ts.isStringLiteralLike(entry.name);
        add(named ? (entry.name as ts.Identifier | ts.StringLiteral).text : null, entry.initializer, at.file);
      }
    }
  };
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && n.name.text === 'alias') {
      entries(n.initializer, sf, 0);
    } else if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'alias') {
      entries(n.name, sf, 0);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return aliases;
}

/** The value of an expression without its type notes; for a name, the value of
 *  the `const` that it names in its file or in a file imported by a relative path. */
function constantOf(value: ts.Expression, file: ts.SourceFile, depth = 0): { value: ts.Expression; file: ts.SourceFile } | null {
  while (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) {
    value = value.expression;
  }
  if (!ts.isIdentifier(value)) return { value, file };
  if (depth > 5) return null;
  const name = value.text;
  for (const st of file.statements) {
    if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Const) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) {
          return constantOf(d.initializer, file, depth + 1);
        }
      }
    }
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const spec = st.moduleSpecifier.text;
    if (!spec.startsWith('.')) continue;
    const bindings = st.importClause?.namedBindings;
    const named = bindings && ts.isNamedImports(bindings) ? bindings.elements.find((e) => e.name.text === name) : undefined;
    const isDefault = st.importClause?.name?.text === name;
    if (!named && !isDefault) continue;
    const other = configModule(path.resolve(path.dirname(file.fileName), spec));
    if (!other) return null;
    if (named) return constantOf(named.propertyName && ts.isIdentifier(named.propertyName) ? named.propertyName : named.name, other, depth + 1);
    const made = other.statements.find(ts.isExportAssignment);
    return made ? constantOf(made.expression, other, depth + 1) : null;
  }
  return null;
}

/** The parsed file that a relative import of a configuration file names. */
function configModule(base: string): ts.SourceFile | null {
  const stem = base.replace(/\.[cm]?js$/, '');
  for (const file of [base, ...['.ts', '.js', '.mts', '.mjs', '/index.ts', '/index.js'].map((e) => stem + e)]) {
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return parsed(file);
  }
  return null;
}

/** The folder or file of the project that a constant path names: a text,
 *  `path.resolve(__dirname, 'src/lib')`, `path.join(…)`, or
 *  `fileURLToPath(new URL('./src/lib', import.meta.url))`. */
function folderOf(value: ts.Expression, file: ts.SourceFile, root: string | undefined): string | null {
  if (ts.isStringLiteralLike(value)) return value.text.replace(/^\.\//, '') || null;
  if (!root) return null;
  const here = path.dirname(file.fileName);
  const inProject = (full: string): string | null => {
    const rel = path.relative(root, full).split(path.sep).join('/');
    return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
  };
  const inFolder = (e: ts.Expression): boolean =>
    e.getText(file) === '__dirname' || e.getText(file) === 'import.meta.dirname';
  const ofUrl = (e: ts.Expression | undefined): string | null => {
    if (e && ts.isPropertyAccessExpression(e) && e.name.text === 'pathname') e = e.expression;
    if (!e || !ts.isNewExpression(e) || e.expression.getText(file) !== 'URL') return null;
    const [to, from] = e.arguments ?? [];
    if (!to || !from || !ts.isStringLiteralLike(to) || from.getText(file) !== 'import.meta.url') return null;
    return inProject(path.resolve(here, to.text));
  };
  if (!ts.isCallExpression(value)) return ofUrl(value);
  const called = value.expression.getText(file).split('.').pop();
  if (called === 'fileURLToPath') return ofUrl(value.arguments[0]);
  if (called !== 'resolve' && called !== 'join') return null;
  const [first, ...rest] = value.arguments;
  if (!first || !rest.every(ts.isStringLiteralLike)) return null;
  const parts = rest.map((e) => (e as ts.StringLiteralLike).text);
  if (inFolder(first)) return inProject(path.resolve(here, ...(called === 'join' ? [path.join('.', ...parts)] : parts)));
  if (called === 'resolve' && ts.isStringLiteralLike(first)) return inProject(path.resolve(root, first.text, ...parts));
  return null;
}

/** `export default await defineConfig(...)` where `defineConfig` is imported
 *  from a bare package specifier: the installed package file is found through
 *  the package's `exports` (conditions `import`, then `default`; then
 *  `module`/`main`; a `.d.ts` is not a source of values), parsed with the
 *  TypeScript parser — never evaluated — and its literal alias entries are
 *  taken with the same rule. One level only: the file the specifier names,
 *  not the files it imports. The caller puts these entries after the
 *  repository's own, so the repository wins for the same key. */
function sharedConfigAliases(dir: string, sf: ts.SourceFile): Alias[] {
  const aliases: Alias[] = [];
  for (const st of sf.statements) {
    if (!ts.isExportAssignment(st)) continue;
    let e = st.expression;
    while (
      ts.isAwaitExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression;
    }
    if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) continue;
    const factory = e.expression.text;
    // the import the factory came from
    let spec: string | null = null;
    for (const imp of sf.statements) {
      if (!ts.isImportDeclaration(imp) || !ts.isStringLiteral(imp.moduleSpecifier)) continue;
      const s = imp.moduleSpecifier.text;
      if (s.startsWith('.') || s.startsWith('/') || /^[#$~]|^@\//.test(s)) continue;
      const nb = imp.importClause?.namedBindings;
      const named =
        nb && ts.isNamedImports(nb)
          ? nb.elements.some((el) => el.name.text === factory)
          : false;
      if (named || imp.importClause?.name?.text === factory) {
        spec = s;
        break;
      }
    }
    if (!spec) continue;
    // the installed package: <node_modules>/<name>/package.json
    const parts = spec.split('/');
    const pkgName = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
    const sub = parts.slice(spec.startsWith('@') ? 2 : 1);
    const pkgRoot = path.join(dir, 'node_modules', pkgName);
    let pkgJson: Record<string, unknown> | undefined;
    try {
      pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      pkgJson = undefined;
    }
    if (!pkgJson) continue;
    const rel = packageEntryTarget(pkgJson, sub.length ? `./${sub.join('/')}` : '.');
    if (!rel || rel.endsWith('.d.ts')) continue; // types are not a source of values
    const file = path.join(pkgRoot, rel.replace(/^\.\//, ''));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    const psf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    aliases.push(...aliasEntriesOf(psf));
  }
  return aliases;
}

/** The file an `exports` subpath names under the `import`/`default`
 *  conditions, or `module`/`main` when there is no `exports` map. */
function packageEntryTarget(pkgJson: Record<string, unknown>, sub: string): string | null {
  const fromConditions = (v: unknown): string | null => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const c of ['import', 'default']) {
        if (c in (v as Record<string, unknown>)) {
          const t = fromConditions((v as Record<string, unknown>)[c]);
          if (t !== null) return t;
        }
      }
    }
    return null;
  };
  const exports = pkgJson['exports'];
  if (exports && typeof exports === 'object' && !Array.isArray(exports)) {
    const ex = exports as Record<string, unknown>;
    if (sub !== '.' && sub in ex) return fromConditions(ex[sub]);
    if (sub === '.' && typeof exports === 'object' && !Array.isArray(exports) && !('.' in ex)) {
      // a flat exports object whose keys are conditions, not subpaths
      return fromConditions(exports);
    }
    return '.' in ex ? fromConditions(ex['.']) : null;
  }
  for (const k of ['module', 'main']) {
    const v = pkgJson[k];
    if (typeof v === 'string') return v;
  }
  return null;
}

/**
 * `compilerOptions.paths` from tsconfig.json AND its relative `extends` chain.
 * SvelteKit generates `.svelte-kit/tsconfig.json` and puts EVERY project alias
 * there (`$services`, `$shared`, `$apps`, …) — the repo's own tsconfig
 * only extends it. Skipping that file is what left a project alias such as
 * `$services/core/client` unresolved (checker resolution). Paths are
 * resolved against the declaring file's own directory, then made repo-relative;
 * anything outside the repo is dropped. Package `extends` (node_modules) is not
 * followed — those never carry in-repo paths.
 */
function tsconfigAliases(dir: string): Alias[] {
  const out: Alias[] = [];
  const seen = new Set<string>();
  const visit = (file: string, depth: number): void => {
    if (depth > 5 || seen.has(file) || !fs.existsSync(file)) return;
    seen.add(file);
    let cfg: Record<string, unknown>;
    try {
      cfg = (ts.parseConfigFileTextToJson(file, fs.readFileSync(file, 'utf8')).config ??
        {}) as Record<string, unknown>;
    } catch {
      return;
    }
    const co = (cfg.compilerOptions ?? {}) as Record<string, unknown>;
    const base = path.resolve(path.dirname(file), (co.baseUrl as string | undefined) ?? '.');
    const paths = (co.paths ?? {}) as Record<string, string[]>;
    for (const k of Object.keys(paths).sort()) {
      const v = paths[k]?.[0];
      if (!v) continue;
      const abs = path.resolve(base, v.replace(/\/?\*$/, ''));
      const rel = path.relative(dir, abs).split(path.sep).join('/');
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      out.push({ prefix: k.replace(/\/?\*$/, ''), target: rel });
    }
    const ext = cfg.extends;
    for (const e of Array.isArray(ext) ? ext : ext ? [ext] : []) {
      if (typeof e !== 'string' || !e.startsWith('.')) continue;
      visit(path.resolve(path.dirname(file), e.endsWith('.json') ? e : e + '.json'), depth + 1);
    }
  };
  visit(path.join(dir, 'tsconfig.json'), 0);
  return out;
}

/** The keys of package.json `"imports"` whose target resolves to a condition:
 *  `#lib/*` → `./src/lib/*`, and a conditions object read STATICALLY as the
 *  first string of `types`, `import`, `default` (in that order, nested
 *  objects too). The file is JSON — read, never executed. Targets stay
 *  package-relative with any `*` kept: the resolver substitutes the matched
 *  suffix, so `./src/lib/*.ts` resolves `#lib/x` to `src/lib/x.ts`. */
function packageImports(dir: string): Array<{ key: string; target: string }> {
  const p = path.join(dir, 'package.json');
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
  } catch {
    return [];
  }
  const imports = pkg['imports'];
  if (!imports || typeof imports !== 'object' || Array.isArray(imports)) return [];
  // first string among these conditions, nested objects included
  const targetOf = (v: unknown): string | null => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const c of ['types', 'import', 'default']) {
        if (c in (v as Record<string, unknown>)) {
          const t = targetOf((v as Record<string, unknown>)[c]);
          if (t !== null) return t;
        }
      }
    }
    return null; // a `false`/`null` condition or a non-string leaf: not usable
  };
  const out: Array<{ key: string; target: string }> = [];
  for (const k of Object.keys(imports).sort()) {
    if (!k.startsWith('#')) continue;
    const t = targetOf((imports as Record<string, unknown>)[k]);
    if (t === null || !t.startsWith('./')) continue;
    out.push({ key: k, target: t.replace(/^\.\//, '') });
  }
  return out;
}

const DEFAULT_ALIAS = [
  { prefix: '$lib', target: 'src/lib' },
  { prefix: '$app', target: '<virtual>' }, // never in-repo; stays opaque
];

export function findSchemas(dir: string, explicit: string[]): string[] {
  if (explicit.length) return explicit.map((s) => path.resolve(s));
  const out: string[] = [];
  for (const c of ['schema.graphql', 'schema.gql', 'schema.graphqls']) {
    const p = path.join(dir, c);
    if (fs.existsSync(p)) out.push(p);
  }
  if (out.length) return out;
  // .graphqlrc.yml / codegen.yaml may name a local snapshot
  for (const c of ['.graphqlrc.yml', '.graphqlrc.yaml', 'codegen.yaml', 'codegen.yml']) {
    const p = path.join(dir, c);
    if (!fs.existsSync(p)) continue;
    for (const m of fs.readFileSync(p, 'utf8').matchAll(/([\w./-]+\.graphqls?)/g)) {
      const cand = path.join(dir, m[1]!);
      if (fs.existsSync(cand) && !out.includes(cand)) out.push(cand);
    }
  }
  return out;
}

/** The names that an import can use for files of a folder: aliases of the
 *  configuration files, and `imports` of package.json. */
export function importNames(abs: string): ImportNames {
  const alias: Alias[] = [];
  const havePrefix = new Set<string>();
  for (const a of [...configAliases(abs), ...tsconfigAliases(abs), ...DEFAULT_ALIAS]) {
    if (havePrefix.has(a.prefix)) continue; // first declaration wins, deterministically
    havePrefix.add(a.prefix);
    alias.push(a);
  }
  // longest prefix first so `$services` beats `$s`
  alias.sort((a, b) => b.prefix.length - a.prefix.length || (a.prefix < b.prefix ? -1 : 1));
  // exact `#keys` win over `*` patterns: sort puts the pattern-free keys first
  const pkgImports = packageImports(abs).sort((a, b) =>
    (a.key.includes('*') ? 1 : 0) - (b.key.includes('*') ? 1 : 0) || (a.key < b.key ? -1 : 1),
  );
  return { alias, pkgImports };
}

export function loadRepo(
  dir: string,
  repoId: string | undefined,
  schemas: string[],
  opts: LoadOpts = {},
): RepoInfo {
  const jsx = opts.jsx ?? true;
  const abs = path.resolve(dir);
  const { alias, pkgImports } = importNames(abs);
  const roots = fs.existsSync(path.join(abs, 'src')) ? ['src'] : [''];
  if (roots[0] === 'src') {
    for (const r of opts.extraRoots ?? []) {
      if (fs.existsSync(path.join(abs, r)) && !roots.includes(r)) roots.push(r);
    }
  }
  const files: string[] = [];
  for (const r of roots) files.push(...walk(abs, r, jsx ? SRC_EXT_JSX : SRC_EXT));
  files.sort();
  return {
    dir: abs,
    repoId: repoId || path.basename(abs),
    commitSha: gitSha(abs),
    files,
    alias,
    pkgImports,
    schemaPaths: findSchemas(abs, schemas),
    jsx,
  };
}

/** The alias or package-import target a specifier's key names (repo-relative,
 *  any `*` substituted), or null when no key matches. A `<virtual>` target
 *  comes back as-is: the caller decides what an unresolvable virtual module
 *  means. */
export function aliasTargetOf(repo: ImportNames, spec: string): string | null {
  if (spec.startsWith('.')) return null;
  for (const a of repo.alias) {
    if (spec === a.prefix || spec.startsWith(a.prefix + '/')) {
      return a.target.startsWith('<')
        ? a.target
        : path.posix.normalize(a.target + spec.slice(a.prefix.length));
    }
  }
  // package.json `"imports"`: an exact `#key`, or a `#prefix*` pattern
  // whose `*` takes the rest of the specifier
  for (const pi of repo.pkgImports) {
    if (spec === pi.key) return path.posix.normalize(pi.target);
    if (pi.key.endsWith('*') && spec.startsWith(pi.key.slice(0, -1))) {
      const suffix = spec.slice(pi.key.length - 1);
      if (suffix.includes('*')) continue;
      return path.posix.normalize(
        pi.target.includes('*') ? pi.target.replace('*', suffix) : pi.target,
      );
    }
  }
  return null;
}

/** The candidate files an import specifier names, in resolution order, or
 *  null when no key matches (or the key names a virtual module). */
function importCandidates(repo: RepoInfo, fromRel: string, spec: string): string[] | null {
  let base: string | null;
  if (spec.startsWith('.')) {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  } else {
    base = aliasTargetOf(repo, spec);
    if (base !== null && base.startsWith('<')) return null;
  }
  if (base === null) return null;
  const cands: string[] = [];
  // an explicit `.js`/`.mjs`/`.cjs` ending (after an alias substitution or in
  // a relative import) probes the TypeScript way: the `.ts`/`.tsx` sibling is
  // the body the specifier names; a `.d.ts` is types, not a body, so it is
  // never a candidate. `.svelte` endings are taken as they are.
  const explicit = /\.([cm]?js)$/.exec(base);
  if (explicit) {
    const stem = base.slice(0, -explicit[0].length);
    const tsExt = explicit[1] === 'mjs' ? '.mts' : explicit[1] === 'cjs' ? '.cts' : '.ts';
    cands.push(stem + tsExt);
    if (explicit[1] === 'js' && repo.jsx) cands.push(stem + '.tsx');
  }
  cands.push(
    base,
    base + '.ts',
    base + '.js',
    base + '.svelte',
    base + '.svelte.ts',
    base + '/index.ts',
    base + '/index.js',
    base + '/index.svelte.ts',
  );
  // Appended, never interleaved: a specifier that resolved before resolves to
  // the same file; only one that used to stay opaque (`./Child` -> Child.tsx)
  // gains a target.
  if (repo.jsx) {
    cands.push(base + '.tsx', base + '.jsx', base + '/index.tsx', base + '/index.jsx');
  }
  return cands;
}

/** Resolve an import specifier to a repo-relative file, or null if external. */
export function resolveImport(
  repo: RepoInfo,
  fromRel: string,
  spec: string,
  exists: (rel: string) => boolean,
): string | null {
  const cands = importCandidates(repo, fromRel, spec);
  if (!cands) return null;
  for (const c of cands) if (exists(c)) return c;
  return null;
}
