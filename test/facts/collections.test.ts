// Lists, maps, objects and texts.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/a.ts': `export function object(a: string, b: string) { return { a, b: b, ['c']: 'x' }; }
export function pair(a: string, b: string) { const o = { a, b }; return o.a; }
export function list(a: string, b: string) { const all = [a, b]; return all[1]; }
export function dynamic(all: Record<string, string>, key: string) { return all[key]; }
export function write(all: Record<string, string>, key: string, a: string) { all[key] = a; all['name'] = a; }
export function map(m: Map<string, string>, k: string, a: string) { m.set('id', a); m.set(k, a); return m.get('id'); }
export function copy(o: { a: string; b: string }, c: string) { return { ...o, b: c }; }
export function others(o: { a: string; b: string; c: string }) { const { a, ...rest } = o; return rest; }
export function assign(o: object, p: { x: string }) { return Object.assign(o, p); }
export function push(a: string) { const all: string[] = []; all.push(a); return all[0]; }
export function mapped(all: string[]) { return all.map((x) => x + '!'); }
export function joined(name: string) { return \`https://a.b/\${name}?x=\${name.length}\`; }
export function plus(name: string) { return 'a' + 'b' + name; }
export function removed(o: { a?: string }) { delete o.a; return o; }
export function swap(a: string, b: string) { [a, b] = [b, a]; return a; }
export function deep(o: { a: { b: string }[] }) { return o.a[0]!.b; }
export function optional(o?: { a?: { b: string } }) { return o?.a?.b; }
`,
  'src/api.ts': API,
});

test('an object keeps each part under its name', () => {
  expect(f.fn('object').parts('write')).toEqual(['a', 'b', 'c']);
});
test('one part of an object is not another one', () => {
  const fn = f.fn('pair');
  expect(fn.parts('read')).toEqual(['a']);
});
test('an element of a list has its place', () => {
  const fn = f.fn('a.ts:list');
  expect(fn.parts('write')).toEqual(['["0"]', '["1"]']);
  expect(fn.parts('read')).toEqual(['["1"]']);
});
test('a key that the code calculates can be each part', () => {
  expect(f.fn('dynamic').parts('read')).toEqual(['?']);
  expect(f.fn('a.ts:write').parts('write')).toEqual(['?', 'name']);
});
test('the calls of a map have its keys', () => {
  const fn = f.fn('a.ts:map');
  expect(fn.callees).toEqual(['Map.set', 'Map.set', 'Map.get']);
  expect(fn.calls.map((c) => fn.constant(c.args[1]!))).toEqual(['id', undefined, 'id']);
});
test('a part behind a spread takes the place of the old one', () => {
  const fn = f.fn('a.ts:copy');
  expect(fn.steps.find((s) => s.from === fn.param(0))).toMatchObject({ op: 'copy', without: 'b' });
  expect(fn.steps.find((s) => s.from === fn.param(1))).toMatchObject({ op: 'write', part: 'b' });
  expect(fn.leads(fn.param(0), fn.result, [])).toBe(true);
});
test('`...rest` has no part that the pattern took', () => {
  expect(f.fn('others').steps.some((s) => s.without === 'a')).toBe(true);
});
test('Object.assign puts the parts into the first object and gives it', () => {
  const fn = f.fn('assign');
  expect(fn.leads(fn.param(1), fn.param(0))).toBe(true);
  expect(fn.leads(fn.param(0), fn.result)).toBe(true);
});
test('`push` gets its arguments as one list', () => {
  const fn = f.fn('push');
  const [list, added] = fn.call('Array.push').args;
  expect(fn.steps.find((s) => s.from === fn.param(0))).toMatchObject({ op: 'write', to: added, part: '["0"]' });
  expect(fn.leads(list!, fn.result, ['["0"]'])).toBe(true);
});
test('`map` calls its function', () => {
  const fn = f.fn('mapped');
  expect(fn.call('Array.map').args).toHaveLength(2);
  expect(f.names).toContain('src/a.ts:mapped$1');
});
test('a joined text knows the constant text before each part', () => {
  expect(f.fn('joined').steps.filter((s) => s.op === 'make' && s.before !== undefined).map((s) => s.before)).toEqual(['https://a.b/', 'https://a.b/?x=']);
  expect(f.fn('plus').steps.filter((s) => s.before !== undefined).map((s) => s.before)).toEqual(['ab']);
});
test('two variables can change places', () => {
  const fn = f.fn('swap');
  expect(fn.parts('read')[0]).toBe('["0"]');
  expect(fn.leads(fn.param(1), fn.result)).toBe(true);
});
test('a way over several parts reads each of them', () => {
  expect(f.fn('deep').parts('read')).toEqual(['a', '["0"]', 'b']);
  expect(f.fn('optional').parts('read')).toEqual(['a', 'b']);
});
test('a deleted part does not stay', () => {
  const fn = f.fn('removed');
  const written = fn.steps.find((s) => s.op === 'write')!;
  expect(written).toMatchObject({ part: 'a', to: fn.param(0) });
  expect(fn.constant(written.from)).toBe('undefined');
});
