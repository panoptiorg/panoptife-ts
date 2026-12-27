// What the branches of a function tell about its values.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/a.ts': `import { log } from './api';
const ROLES = ['admin', 'user'];
const TABLE = { name: 'n', size: 's' };
const grown: string[] = []; grown.push('x');
export const isId = (text: string): boolean => /^\\d+$/.test(text);
export function early(text: string) { if (!isId(text)) return; log(text); }
export function inside(text: string) { if (isId(text)) log(text); }
export function none(text: string) { isId(text); log(text); }
export function oneWay(text: string, b: boolean) { if (b) { if (!isId(text)) return; } log(text); }
export function both(text: string, other: string) { if (isId(text) && isId(other)) log(text); }
export function constant(text: string) { if (text === 'a') log(text); }
export function not(text: string) { if (text !== 'a') return; log(text); }
export function member(text: string) { if (!ROLES.includes(text)) throw new Error('no'); log(text); }
export function changed(text: string) { if (grown.includes(text)) log(text); }
export function key(text: string) { if (text in TABLE) log(text); }
export function place(text: string) { if (ROLES.indexOf(text) === -1) return; log(text); }
export function choice(text: string) { switch (text) { case 'a': case 'b': log(text); } }
export function named(text: string) { const ok = isId(text); if (ok) log(text); }
export function isOther(text: string): boolean { if (!isId(text)) return false; return true; }
export function numbers(x: string | number) { if (typeof x === 'number') log(x); }
export function ofField(x: { n: string | number }) { if (typeof x.n !== 'number') return; log(x.n); }
export function thrown(text: string) { check(text); log(text); }
function check(text: string) { if (!isId(text)) throw new Error('no'); }
`,
});
const at = (name: string): string[] => f.fn(name).checksAt(f.fn(name).call('src/api.ts:log'));

test('after `if (!isId(x)) return` the call gave true', () => {
  expect(at('early')).toEqual(['src/a.ts:isId is true']);
});
test('inside of `if (isId(x))` the call gave true', () => {
  expect(at('inside')).toEqual(['src/a.ts:isId is true']);
});
test('a call without a branch tells nothing', () => {
  expect(at('none')).toEqual([]);
});
test('a check that another way goes around tells nothing', () => {
  expect(at('oneWay')).toEqual([]);
});
test('`&&` needs both calls', () => {
  expect(at('both')).toHaveLength(2);
});
test('`x === "a"` tells that x is a constant', () => {
  expect(at('constant')).toEqual(['value 0 is a constant']);
  expect(at('not')).toEqual(['value 0 is a constant']);
});
test('an element of a constant list is a constant', () => {
  expect(at('member')).toEqual(['value 0 is a constant']);
  expect(at('place')).toEqual(['value 0 is a constant']);
});
test('a list that the code changes is no constant list', () => {
  expect(at('changed').filter((c) => c.endsWith('constant'))).toEqual([]);
});
test('a key of a constant table is a constant', () => {
  expect(at('key')).toEqual(['value 0 is a constant']);
});
test('in a `case` the value is still the same value', () => {
  const fn = f.fn('choice');
  expect(fn.leads(fn.param(0), fn.call('src/api.ts:log').args[0]!)).toBe(true);
});
test('a check does not take the value away, also when it gives the name a constant type', () => {
  const fn = f.fn('constant');
  expect(fn.leads(fn.param(0), fn.call('src/api.ts:log').args[0]!)).toBe(true);
});
test('a check with a name counts like the call', () => {
  expect(at('named')).toEqual(['src/a.ts:isId is true']);
});
test('a function says each way in which it can end', () => {
  expect(f.fn('isOther').endings).toEqual(['false', 'true']);
});
test('`typeof x.n === "number"` is a check of the field', () => {
  expect(at('ofField')).toEqual(['typeof.number is true']);
});
test('a value with `typeof x === "number"` holds no text', () => {
  const fn = f.fn('numbers');
  expect(fn.typeOf(fn.call('src/api.ts:log').args[0]!)).toBe('number');
});
test('the result of a comparison is a check of its own', () => {
  expect(f.fn('a.ts:isId').endings).toEqual(['true when RegExp.test is true', 'false when RegExp.test is false']);
});
