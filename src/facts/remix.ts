// The addresses that Remix and React Router make from the names of files:
// `app/routes/users.$id.tsx` is `/users/{}`.
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The address of a route file; undefined: the name of the file does not say it. */
export function flatRoute(rel: string): string | undefined {
  const m = /^app\/routes\/(.+)\.[cm]?[jt]sx?$/.exec(rel);
  if (!m) return undefined;
  const [name = '', file, ...deeper] = m[1]!.split('/');
  // `users.$id/route.tsx` is the same as `users.$id.tsx`; other files of a folder are no routes
  if (deeper.length || (file !== undefined && file !== 'route' && file !== 'index')) return undefined;
  const parts = [...name.matchAll(/(?:\[[^\]]*\]|[^.[])+/g)].map(([part]) => part);
  const out: string[] = [];
  parts.forEach((part, i) => {
    if (part === '$') out.push('{*}');
    else if (part.startsWith('$')) out.push('{}');
    // `_index`, and a layout without an address: `_auth`
    else if (!part.startsWith('_') && !(part === 'index' && i === parts.length - 1)) out.push(part.replace(/_$/, '').replace(/\[([^\]]*)\]/g, '$1'));
  });
  return `/${out.join('/')}`;
}

/** Do the names of the files say the addresses? Always in Remix; in React Router
 *  only when `app/routes.ts` says so. */
export function hasFlatRoutes(folder: string, uses: ReadonlySet<string>): boolean {
  if ([...uses].some((u) => u.startsWith('@remix-run/'))) return true;
  for (const name of ['routes.ts', 'routes.js']) {
    try {
      return fs.readFileSync(path.join(folder, 'app', name), 'utf8').includes('flatRoutes(');
    } catch {
      // the other name
    }
  }
  return false;
}
