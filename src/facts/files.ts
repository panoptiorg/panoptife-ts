// The source files of a project: all folders, without tests, without what a
// tool wrote, and without the installed packages.
import * as fs from 'node:fs';
import * as path from 'node:path';

const SOURCE = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.svelte']);

/** Folders that hold no code of the project. */
const SKIP = new Set(['node_modules', 'bower_components', 'dist', 'build', 'out', 'coverage', 'storybook-static', 'vendor']);

const TEST_FOLDER = /(^|\/)(__tests__|__mocks__|__fixtures__|tests?|e2e|cypress|playwright)(\/|$)/;
const TEST_FILE = /\.(test|spec|stories|story|cy|e2e)\.[cm]?[jt]sx?$/;
const WRITTEN = /(\.d\.[cm]?ts|\.min\.[cm]?js)$/;

/** A file with one very long line is the output of a tool. */
const LONGEST_LINE = 20_000;

export function sourceFiles(folder: string): string[] {
  const out: string[] = [];
  const read = (rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(folder, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.') && !TEST_FOLDER.test(at)) read(at);
      } else if (e.isFile() && SOURCE.has(path.extname(e.name)) && !WRITTEN.test(e.name) && !TEST_FILE.test(e.name)) out.push(at);
    }
  };
  read('');
  return out.sort();
}

export function isOutput(text: string): boolean {
  for (let from = 0; from < text.length; ) {
    const end = text.indexOf('\n', from);
    if ((end < 0 ? text.length : end) - from > LONGEST_LINE) return true;
    if (end < 0) return false;
    from = end + 1;
  }
  return false;
}
