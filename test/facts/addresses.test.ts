// Addresses that code builds, and names that configuration files give to folders.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/parts.ts': `export function direct(text: string) { const to = new URL('https://a.b/'); to.searchParams.set('q', text); return to.href; }
export function held(text: string) { const to = new URL('https://a.b/'); const params = to.searchParams; params.append('q', text); return to.search; }
export function taken(text: string) { const to = new URL('https://a.b/'); const { searchParams } = to; searchParams.set('q', text); return to.href; }
export function alone(text: string) { const params = new URLSearchParams(); params.set('q', text); return params.toString(); }
export function inner(text: string) { const to = new URL('https://a.b/'); const p = to.searchParams; const put = () => { p.set('q', text); }; put(); return to.href; }
`,
  'tools/names.ts': `const more = { $more: 'src/more' };
export const alias: Record<string, string> = { $shared: 'src/shared', ...more };
export const viteAlias = [{ find: '$listed', replacement: path.resolve(__dirname, '../src/listed') }];
`,
  'svelte.config.js': `import { alias } from './tools/names.js';
export default { kit: { alias } };
`,
  'vite.config.ts': `import { viteAlias } from './tools/names';
const other = { resolve: { alias: { $url: fileURLToPath(new URL('./src/url', import.meta.url)), $outside: path.resolve(__dirname, '../x'), $made: make() } } };
export default { resolve: { alias: viteAlias }, other };
`,
  'src/shared/a.ts': 'export function a(text: string) { return text; }\n',
  'src/more/b.ts': 'export function b(text: string) { return text; }\n',
  'src/listed/c.ts': 'export function c(text: string) { return text; }\n',
  'src/url/d.ts': 'export function d(text: string) { return text; }\n',
  'src/names.ts': `import { a } from '$shared/a';
import { b } from '$more/b';
import { c } from '$listed/c';
import { d } from '$url/d';
export function names(text: string) { a(text); b(text); c(text); d(text); }
`,
});

const calls = (name: string): string[] => f.fn(name).callees;

test('a change of the parameters of an address names the address', () => {
  for (const name of ['direct', 'taken']) {
    const call = f.fn(name).call('URL.searchParams.set');
    expect(call.args).toHaveLength(4);
  }
  expect(calls('held')).toContain('URL.searchParams.append');
});

test('parameters without an address keep the name of their class', () => {
  expect(calls('alone')).toContain('URLSearchParams.set');
});

test('an import finds folders that constants of the configuration name', () => {
  expect(calls('names')).toEqual(['src/shared/a.ts:a', 'src/more/b.ts:b', 'src/listed/c.ts:c', 'src/url/d.ts:d']);
});
