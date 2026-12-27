// The TypeScript program: the files of the project, the types of the language, of
// Node and of the installed packages, and the code of some packages.
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import ts from 'typescript';
import { Imports } from './imports.js';
import type { ModelFile } from './models.js';
import type { Packages } from './packages.js';
import type { Changed } from './rewrite.js';

/** A file of the project. */
export interface Unit {
  /** its path from the project */
  readonly rel: string;
  readonly text: string;
  /** a file whose text was changed first, such as a .svelte file */
  readonly changed?: Changed;
  /** the file of the project that the code belongs to, when a framework has it */
  readonly shown?: string;
  /** a model of a library, not a file of the project */
  readonly model?: ModelFile;
  /** a file of an installed package */
  readonly installed?: boolean;
}

/** The types of a package, and the file of the program with its code. */
interface TypedPackage {
  /** the name in the import */
  readonly spec: string;
  readonly types: ts.SourceFile;
  readonly code: ts.SourceFile;
}

interface Program {
  readonly checker: ts.TypeChecker;
  readonly files: ReadonlyMap<string, ts.SourceFile>;
  /** packages that the code names and that are not installed */
  readonly missing: string[];
  readonly typed: TypedPackage[];
  /** the first syntax error of each file that has one */
  readonly broken: ReadonlyMap<ts.SourceFile, SyntaxError>;
}

interface SyntaxError {
  readonly start: number;
  readonly text: string;
}

/** A .svelte file is TypeScript under this name: `Card.svelte.__pc.ts`. */
const SVELTE = '.__pc.ts';

const KINDS: Record<string, ts.ScriptKind> = {
  '.tsx': ts.ScriptKind.TSX,
  '.jsx': ts.ScriptKind.JSX,
  '.js': ts.ScriptKind.JS,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
};

const EXTENSIONS: Record<string, ts.Extension> = {
  '.tsx': ts.Extension.Tsx,
  '.jsx': ts.Extension.Jsx,
  '.js': ts.Extension.Js,
  '.mts': ts.Extension.Mts,
  '.cts': ts.Extension.Cts,
  '.mjs': ts.Extension.Mjs,
  '.cjs': ts.Extension.Cjs,
};

/** 8010 and others: types in a .js file, which many tools accept. */
const ONLY_TYPES = new Set([8]);

/** The types of a package that the frontend brings with it. */
function ownTypes(name: string): string | undefined {
  try {
    const at = path.dirname(createRequire(import.meta.url).resolve(`@types/${name}/package.json`));
    const file = path.join(at, 'index.d.ts');
    return fs.existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

/** `units`: in the order of their names, so each run gives the same facts. */
export function createProgram(root: string, units: Unit[], packages: Packages): Program {
  const library = path.join(path.dirname(ts.sys.getExecutingFilePath()), 'lib.esnext.full.d.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: [library],
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    allowImportingTsExtensions: true,
    allowNonTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
    disableSourceOfProjectReferenceRedirect: true,
  };
  const nameOf = (rel: string): string => path.join(root, rel) + (rel.endsWith('.svelte') ? SVELTE : rel.startsWith('<') ? '.ts' : '');
  const own = new Map(units.map((u) => [nameOf(u.rel), u]));
  const parsed = new Map<string, ts.SourceFile | undefined>();

  const files: ts.ModuleResolutionHost = {
    fileExists: (f) => own.has(f) || ts.sys.fileExists(f),
    readFile: (f) => own.get(f)?.text ?? ts.sys.readFile(f),
    directoryExists: ts.sys.directoryExists,
    getDirectories: (d) => ts.sys.getDirectories(d).sort(),
    // the name of a package is in the path before a link is followed
    realpath: (f) => f,
    getCurrentDirectory: () => root,
  };
  const imports = new Imports(root, new Set(units.filter((u) => !u.model).map((u) => u.rel)), options, files);
  const typed = new Map<string, { spec: string; types: string; code: string }>();
  const models = new Map(units.flatMap((u) => (u.model?.packages ?? []).map((name) => [name, u.rel] as const)));

  const installed = path.join(root, 'node_modules/@types/node/index.d.ts');
  const node = fs.existsSync(installed) ? installed : ownTypes('node');
  const types = new Set(ts.getAutomaticTypeDirectiveNames(options, files));
  if (node) types.add('node');
  options.types = [...types].sort();

  const module = (spec: string, from: string): ts.ResolvedModuleFull | undefined => {
    const unit = own.get(from);
    const file = unit && (unit.model ? models.get(spec) : imports.file(unit.rel, spec));
    const inProgram = (rel: string): ts.ResolvedModuleFull => ({ resolvedFileName: nameOf(rel), extension: EXTENSIONS[path.extname(rel)] ?? ts.Extension.Ts, isExternalLibraryImport: false });
    if (file) return inProgram(file);
    const real = unit?.installed ? packages.realPath(unit.rel) : undefined;
    const types = imports.types(from, spec) ?? (real ? imports.types(real, spec) : undefined);
    const code = unit && !unit.model ? packages.entry(unit.rel, spec) : undefined;
    if (types && code) typed.set(types.resolvedFileName, { spec, types: types.resolvedFileName, code: nameOf(code) });
    return types ?? (code ? inProgram(code) : undefined);
  };
  const reference = (name: string, from: string): ts.ResolvedTypeReferenceDirective | undefined => {
    if (name === 'node' && node) return { primary: true, resolvedFileName: node };
    return ts.resolveTypeReferenceDirective(name, from, options, files).resolvedTypeReferenceDirective;
  };

  const program = ts.createProgram({
    rootNames: [...own.keys()],
    options,
    host: {
      ...files,
      getSourceFile: (name) => {
        if (!parsed.has(name)) {
          const unit = own.get(name);
          const text = unit?.text ?? ts.sys.readFile(name);
          const kind = (unit && KINDS[path.extname(unit.rel)]) ?? ts.ScriptKind.TS;
          parsed.set(name, text === undefined ? undefined : ts.createSourceFile(name, text, ts.ScriptTarget.Latest, unit !== undefined, kind));
        }
        return parsed.get(name);
      },
      getDefaultLibFileName: () => library,
      writeFile: () => {},
      getCurrentDirectory: () => root,
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      resolveModuleNameLiterals: (all, from) => all.map((l) => ({ resolvedModule: module(l.text, from) })),
      resolveTypeReferenceDirectiveReferences: (all, from) =>
        all.map((r) => ({
          resolvedTypeReferenceDirective: reference(typeof r === 'string' ? r : r.fileName, from),
        })),
    },
  });
  const found = new Map<string, ts.SourceFile>();
  for (const [name, u] of own) {
    const sf = program.getSourceFile(name);
    if (sf) found.set(u.rel, sf);
  }
  const pairs = [...typed.values()].flatMap(({ spec, ...x }) => {
    const [types, code] = [program.getSourceFile(x.types), program.getSourceFile(x.code)];
    return types && code ? [{ spec, types, code }] : [];
  });
  const broken = new Map<ts.SourceFile, SyntaxError>();
  for (const sf of found.values()) {
    const first = program.getSyntacticDiagnostics(sf).find((d) => d.category === ts.DiagnosticCategory.Error && !ONLY_TYPES.has(Math.floor(d.code / 1000)));
    if (first) broken.set(sf, { start: first.start, text: ts.flattenDiagnosticMessageText(first.messageText, ' ') });
  }
  return { broken, checker: program.getTypeChecker(), files: found, missing: [...imports.missing].sort(), typed: pairs };
}
