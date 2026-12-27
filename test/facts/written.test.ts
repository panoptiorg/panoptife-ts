// A type does not exist when the program runs. Only code makes a number, a
// yes/no value or a constant.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/a.ts': `import { log } from './api';
interface Page { limit: number; order: 'asc'; on: boolean; ids: number[] }
type Event = { type: 'add'; name: string } | { type: 'del'; id: string };
const MODES = { fast: 'f' } as const;
enum Role { Admin = 'admin' }
const isId = (text: string): boolean => /^x$/.test(text);
const own = (x: any): number => x;
export function field(x: any) { log((x as Page).limit); }
export function yesNo(x: any) { log((x as Page).on); }
export function element(x: any) { log((x as Page).ids[0]); }
export function cast(x: any) { log(x as number); }
export function parameter(x: number) { log(x); }
export function ofOwn(x: any) { log(own(x)); }
export function sum(x: any) { log((x as Page).limit + 1); }
export function named(x: any) { const n: number = x; log(n); }
export function product(x: any) { log((x as Page).limit * 2); }
export function made(x: string) { log(Number(x)); }
export function length(x: string) { log(x.length); }
export function inferred(x: string) { const n = Number(x); log(n); }
export function test(x: string) { const ok = isId(x); log(ok); }
export function literal(x: any) { log((x as Page).order); }
export function castLiteral(x: string) { log(x as 'a'); }
export function namedLiteral(x: any) { const a: 'a' = x; log(a); }
export function ofUnion(x: any) { const e = x as Event; if (e.type === 'add') return; log(e.type); }
export function constant() { const a = 'a'; log(a); }
export function ofTable() { log(MODES.fast); }
export function ofEnum() { log(Role.Admin); }
export function changed(x: any) { const o = { k: 'a' as const }; o.k = x; log(o.k); }
export function changedNumber(x: any) { const o = { n: 1 }; o.n = x; log(o.n); }
export function ofClass(x: Choice) { log(x.kind); }
export function ofLibraryType(x: any) { log((x as RegExpMatchArray).index!); }
export function ofLibrary() { log(Number.MAX_SAFE_INTEGER); }
class Choice { kind: 'a' = 'a'; }
`,
});
const typeAt = (name: string): string => {
  const fn = f.fn(`src/a.ts:${name}`);
  return fn.typeOf(fn.call('src/api.ts:log').args[0]!);
};
const isConstant = (name: string): boolean => {
  const fn = f.fn(`src/a.ts:${name}`);
  return fn.isConst(fn.call('src/api.ts:log').args[0]!);
};

test.each(['field', 'yesNo', 'element', 'parameter', 'ofOwn', 'sum', 'changedNumber', 'ofLibraryType'])('%s: the type only promises that it is no text', (name) => {
  expect(typeAt(name)).toBe('string');
});
test.each(['cast', 'named'])('%s: a value without a type gets none', (name) => {
  expect(typeAt(name)).not.toBe('number');
});
test.each(['product', 'made', 'length', 'inferred', 'ofLibrary'])('%s: the code makes a number', (name) => {
  expect(typeAt(name)).toBe('number');
});
test('the result of a check is yes or no', () => {
  expect(typeAt('test')).toBe('boolean');
});
test.each(['literal', 'castLiteral', 'namedLiteral', 'ofUnion', 'changed', 'ofClass'])('%s: a type with one value is no constant', (name) => {
  expect(isConstant(name)).toBe(false);
});
test.each(['constant', 'ofTable', 'ofEnum'])('%s: the code has the constant', (name) => {
  expect(isConstant(name)).toBe(true);
});

test('a pipe of NestJS that converts makes a number', () => {
  const g = facts({
    'src/a.ts': `const Query = (name: string, pipe?: unknown): ParameterDecorator => () => {};
class ParseIntPipe {}
export class Orders {
  one(@Query('n', ParseIntPipe) n: number, @Query('m') m: number) { return [n, m]; }
}
`,
  });
  const fn = g.fn('Orders.one');
  expect([fn.typeOf(fn.param(0)), fn.typeOf(fn.param(1))]).toEqual(['number', 'string']);
});
