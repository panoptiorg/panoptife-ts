// Functions as values, the variables that they capture, and arguments.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/closures.ts': `import { log, remote } from './api';
export function counter(text: string) { let seen = ''; const put = () => { seen = text; }; put(); return seen; }
export function constant(text: string) { const name = text; return () => name; }
export function plain(text: string) { let name = 'a'; name = text; return name; }
export function overwritten(text: string) { let name = text; name = 'a'; return name; }
export function later() { let last = ''; setTimeout(() => log(last)); last = remote(); }
export function hoisted() { return inner('x'); function inner(text: string) { return text; } }
export function given(run: (text: string) => string) { return run('x'); }
export function hands() { return given((text) => text); }
export function twice() { const make = (a: string) => (b: string) => { log(a); return b; }; return make(remote())('b'); }
`,
  'src/arguments.ts': `export function defaults(text = 'none') { return text; }
export function rest(first: string, ...others: string[]) { return others[1]; }
export function parts({ name, tags: [tag] }: { name: string; tags: string[] }) { return name + tag; }
export function list() { return arguments[1]; }
export function spread(all: string[]) { rest('a', ...all); }
export function bound(text: string) { const one = rest.bind(null, 'x'); return one(text); }
export function called(text: string) { return rest.call(null, 'x', text) + rest.apply(null, ['x', text]); }
`,
  'src/module.ts': `import { log, remote } from './api';
export let current = 'a';
export function set() { current = remote(); }
export const config = { port: 'a', nested: { host: 'b' } };
export default (text: string) => text;
`,
  'src/made.ts': `const twice = (run: (text: string) => string) => (text: string) => run(run(text));
export default twice((text) => text);
`,
  'src/user.ts': `import echo, { config, current } from './module';
import * as all from './module';
import made from './made';
import { log } from './api';
export function show() { log(current); }
export function port() { return config.nested.host; }
export function whole() { return all.config.port; }
export function run() { return echo('x'); }
export function runMade() { return made('x'); }
`,
});

test('a variable that an inner function changes is one place for both', () => {
  const inner = f.fn('counter.put');
  expect(inner.steps.map((s) => [s.op, s.part])).toEqual([['read', '*'], ['write', '*']]);
  const outer = f.fn('counter');
  expect(outer.parts('write').filter((p) => p.startsWith('capture'))).toHaveLength(2);
});
test('a write of a variable takes the place of the old value', () => {
  const plain = f.fn('plain');
  expect(plain.leads(plain.param(0), plain.result)).toBe(true);
  const over = f.fn('overwritten');
  expect(over.leads(over.param(0), over.result)).toBe(false);
});
test('a function that runs later sees the last value of a variable', () => {
  expect(f.reached()).toContain('closures.ts:6');
});
test('a function can stand behind its call', () => {
  expect(f.fn('hoisted').call('src/closures.ts:hoisted.inner').args).toHaveLength(1);
});
test('a call of a parameter is a call of a function value', () => {
  const given = f.fn('given');
  expect(given.calls[0]!.site.funcValue ?? 0).toBe(given.param(0));
});
test('a function that gives a function keeps the variables of both', () => {
  expect(f.reached()).toContain('closures.ts:10');
});
test('a default value and the argument come to the same parameter', () => {
  const d = f.fn('defaults');
  expect(d.leads(d.param(0), d.result)).toBe(true);
  expect(d.f.nodes.some((_, i) => d.constant(i) === 'none' && d.leads(i, d.result))).toBe(true);
});
test('each argument of a rest parameter has its place in the list', () => {
  const r = f.fn('rest');
  expect(r.leads(r.param(2), r.result, ['["1"]'])).toBe(true);
  expect(r.steps.find((s) => s.op === 'read')!.part).toBe('["1"]');
  expect(r.steps.find((s) => s.from === r.param(1))!.part).toBe('["0"]');
});
test('a pattern in a parameter reads the parts', () => {
  expect(f.fn('parts').parts('read')).toEqual(['name', 'tags', '["0"]']);
});
test('`arguments` is the list of all arguments', () => {
  const l = f.fn('list');
  expect(l.leads(l.param(1), l.result)).toBe(true);
});
test('the elements of a spread list can come to each argument behind it', () => {
  const s = f.fn('spread');
  const c = s.call('src/arguments.ts:rest');
  expect(s.constant(c.args[0]!)).toBe('a');
  expect(s.leads(s.param(0), c.args[1]!)).toBe(true);
});
test('call, apply and bind call the function itself', () => {
  expect(f.fn('called').callees).toEqual(['src/arguments.ts:rest', 'src/arguments.ts:rest']);
  const c = f.fn('called').calls[0]!;
  expect(c.args[2]).toBe(f.fn('called').param(0)); // behind the object and 'x'
  expect(f.fn('rest$bound').callees).toEqual(['src/arguments.ts:rest']);
});
test('a variable of a module is one place for all files', () => {
  expect(f.fn('module.ts:set').globals).toEqual(['src/module.ts:current']);
  expect(f.fn('user.ts:show').globals).toEqual(['src/module.ts:current']);
  expect(f.reached()).toContain('user.ts:5');
});
test('a constant object keeps its parts', () => {
  expect(f.fn('user.ts:port').parts('read')).toEqual(['*', 'nested', 'host']);
  expect(f.fn('user.ts:whole').parts('read')).toEqual(['*', 'port']);
});
test('a default export is a function of the project', () => {
  expect(f.fn('user.ts:run').calls[0]!.targets).toEqual(['src/module.ts:default']);
});
test('the function that a default export makes is a value in its file', () => {
  expect(f.fn('user.ts:runMade').globals).toEqual(['src/made.ts:default']);
});
