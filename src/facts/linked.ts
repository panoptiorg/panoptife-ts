// The other packages of a repository that a project uses. `node_modules/@acme/core`
// is a link to `packages/core` then, and its source is code of the program, not a
// library. Only the files that the project reaches by its imports count.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sourceFiles } from './files.js';
import { Imports, packageName } from './imports.js';
import { importsOf } from './packages.js';

interface Source {
  /** the path from the project: `../core/src/index.ts` */
  readonly rel: string;
  readonly text: string;
}

export function linkedFiles(folder: string, program: readonly Source[]): Source[] {
  const root = fs.realpathSync(folder); // the links lead to paths without links
  const top = repositoryOf(root);
  if (top === undefined || top === root) return [];
  const linked = new Links(root, top);
  const own = new Set(program.map((u) => u.rel));
  const known = new Set(own);
  const resolver = (): Imports => new Imports(root, known, {}, { fileExists: () => false, readFile: () => undefined });
  let imports = resolver();
  const out = new Map<string, Source>();
  const work = [...program];
  for (let u = work.pop(); u; u = work.pop()) {
    for (const spec of importsOf(u.text)) {
      const more = linked.files(u.rel, spec);
      if (more.length) {
        for (const rel of more) known.add(rel);
        imports = resolver();
      }
      const rel = imports.file(u.rel, spec);
      if (rel === undefined || own.has(rel) || out.has(rel)) continue;
      const file = { rel, text: fs.readFileSync(path.join(root, rel), 'utf8') };
      out.set(rel, file);
      work.push(file);
    }
  }
  return [...out.values()].sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

class Links {
  private readonly seen = new Set<string>();

  constructor(
    private readonly root: string,
    private readonly top: string,
  ) {}

  /** The files of a package that an import names, at its first use. */
  files(from: string, spec: string): string[] {
    const name = /^[./]/.test(spec) ? undefined : packageName(spec);
    if (name === undefined) return [];
    for (let at = path.dirname(path.join(this.root, from)); isIn(at, this.top); at = path.dirname(at)) {
      const real = realPath(path.join(at, 'node_modules', name));
      if (real === undefined) continue;
      if (this.seen.has(real) || real.includes(`${path.sep}node_modules${path.sep}`) || !isIn(real, this.top) || isIn(real, this.root)) return [];
      this.seen.add(real);
      return sourceFiles(real).map((f) => path.relative(this.root, path.join(real, f)).split(path.sep).join('/'));
    }
    return [];
  }
}

const isIn = (at: string, folder: string): boolean => at === folder || at.startsWith(folder + path.sep);

function realPath(at: string): string | undefined {
  try {
    return fs.realpathSync(at);
  } catch {
    return undefined;
  }
}

/** The folder of the git repository around the project. */
function repositoryOf(root: string): string | undefined {
  for (let at = root; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (at === path.dirname(at)) return undefined;
  }
}
