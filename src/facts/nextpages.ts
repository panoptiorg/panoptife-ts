// Next.js calls `getServerSideProps` of a page, and gives the `props` that it
// returns to the component. No file of the project has this code, so it is
// written here: one function for each page.
import * as path from 'node:path';
import { callerOf } from './kit.js';
import type { Unit } from './program.js';

const PAGE = /(^|\/)pages\/(?!api\/).+\.[jt]sx?$/;
const GIVES = /\bexport\b[^\n;=(]*\b(getServerSideProps|getStaticProps)\b/;

export function nextPages(units: readonly Unit[]): Unit[] {
  const out: Unit[] = [];
  for (const { rel, text } of units) {
    const name = PAGE.test(rel) ? GIVES.exec(text)?.[1] : undefined;
    if (!name) continue;
    const file = JSON.stringify(`./${path.posix.basename(rel).replace(/\.[jt]sx?$/, '')}`);
    out.push(
      callerOf(
        rel,
        [
          `import * as file from ${file};`,
          `import Page from ${file};`,
          'export async function request() {',
          'const context: any = {};',
          `const given: any = await file.${name}(context);`,
          'Page({ ...given.props });',
          '}\n',
        ].join('\n'),
      ),
    );
  }
  return out;
}
