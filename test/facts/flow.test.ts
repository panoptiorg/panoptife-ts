// The order of the code: exceptions, promises, generators, loops.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/throws.ts': `import { log, remote } from './api';
export function fails(text: string) { if (text) throw { text }; return 'a'; }
export function calm() { return 'a'; }
export function catches() { try { return fails(remote()); } catch (e) { log((e as { text: string }).text); return ''; } }
export function passes() { return fails(remote()); }
export function above() { try { passes(); } catch (e) { log(e); } }
export function quiet() { try { calm(); } catch (e) { log(e); } }
export function last(text: string) { try { return text; } finally { log('end'); } }
export function before() { let at = 'a'; try { at = remote(); fails(at); at = 'b'; } catch { log(at); } }
export function rejects() { return Promise.reject(new Error(remote())); }
`,
  'src/promises.ts': `import { log, remote } from './api';
async function load() { return remote(); }
export async function waits() { log(await load()); }
export function then() { load().then((text) => log(text)); }
export function chain() { load().then((text) => text + '!').then((text) => log(text)); }
export async function all() { const [a, b] = await Promise.all(['x', load()]); log(b); return a; }
export function made() { new Promise<string>((done) => done(remote())).then((text) => log(text)); }
export async function caught() { await Promise.reject(remote()).catch((e) => log(e)); }
export async function loop() { for await (const text of lines()) log(text); }
async function* lines() { yield remote(); }
`,
  'src/generators.ts': `import { log, remote } from './api';
function* names() { yield 'a'; yield remote(); }
export function loop() { for (const name of names()) log(name); }
export function spread() { log([...names()]); }
function* outer() { yield* names(); }
export function inner() { for (const name of outer()) log(name); }
`,
  'src/loops.ts': `export function sum(all: string[]) { let out = ''; for (const x of all) out += x; return out; }
export function keys(all: Record<string, string>) { let out = ''; for (const k in all) out = k; return out; }
export function count(text: string) { let old = ''; let now = ''; for (let i = 0; i < 3; i++) { old = now; now = text; } return old; }
export function pick(kind: string, a: string, b: string) { switch (kind) { case 'a': return a; case 'b': break; default: return ''; } return b; }
export function either(a: string, b?: string) { return b ?? a; }
export function choose(yes: boolean, a: string, b: string) { return yes ? a : b; }
export function never(a: string) { return 'x'; console.log(a); }
`,
});

test('an exception with data is a second result of the call', () => {
  const fn = f.fn('passes');
  const c = fn.call('src/throws.ts:fails');
  expect(c.thrown).toBeDefined();
  expect(fn.leads(c.thrown!, fn.error!)).toBe(true);
});
test('a function that throws nothing has no second result', () => {
  expect(f.fn('quiet').call('src/throws.ts:calm').thrown).toBeUndefined();
});
test('`catch` gets the data of the exception', () => {
  expect(f.reached()).toContain('throws.ts:4');
});
test('an exception goes through the functions between', () => {
  expect(f.reached()).toContain('throws.ts:6');
});
test('the code of `finally` runs on each way', () => {
  expect(f.fn('throws.ts:last').callees).toContain('src/api.ts:log');
  const fn = f.fn('throws.ts:last');
  expect(fn.leads(fn.param(0), fn.result)).toBe(true);
});
test('`catch` sees each value that a variable had in the `try`', () => {
  const fn = f.fn('throws.ts:before');
  const seen = fn.call('src/api.ts:log').args[0]!;
  expect(fn.leads(fn.call('src/api.ts:remote').result!, seen)).toBe(true);
  expect(fn.f.nodes.flatMap((_, i) => (fn.constant(i) && fn.leads(i, seen) ? [fn.constant(i)] : [])).sort()).toEqual(['a', 'b']);
});
test('`await` gives the value of the promise', () => {
  expect(f.reached()).toContain('promises.ts:3');
});
test('`then` calls its function with the value', () => {
  expect(f.reached()).toContain('promises.ts:4');
});
test('the result of a `then` goes to the next one', () => {
  expect(f.reached()).toContain('promises.ts:5');
});
test('Promise.all keeps the places of the values', () => {
  const fn = f.fn('promises.ts:all');
  const list = fn.call('Promise.all');
  expect(fn.parts('write')).toEqual(['["0"]', '["1"]']);
  expect(fn.leads(list.result!, fn.call('src/api.ts:log').args[0]!, ['["1"]'])).toBe(true);
  expect(fn.leads(list.result!, fn.result, ['["0"]'])).toBe(true);
});
test('a new promise gives what its function gives to the first parameter', () => {
  expect(f.reached()).toContain('promises.ts:7');
});
test('`catch` of a promise gets the reason', () => {
  expect(f.reached()).toContain('promises.ts:8');
});
test('`for await` takes the values of an async generator', () => {
  expect(f.reached()).toContain('promises.ts:9');
});
test('a loop and a spread take the values of a generator', () => {
  expect(f.reached()).toEqual(expect.arrayContaining(['generators.ts:3', 'generators.ts:4']));
});
test('`yield*` hands on the values of another generator', () => {
  expect(f.reached()).toContain('generators.ts:6');
});
test('a loop joins the values of all rounds', () => {
  const sum = f.fn('sum');
  expect(sum.leads(sum.param(0), sum.result, ['[]'])).toBe(true);
  const count = f.fn('count');
  expect(count.leads(count.param(0), count.result)).toBe(true);
});
test('`for … in` gives the keys and not the values', () => {
  expect(f.fn('loops.ts:keys').parts('read')).toEqual(['{key}']);
});
test('each way through a `switch`, `??` or `?:` gives its value', () => {
  for (const [name, params] of [['pick', [1, 2]], ['either', [0, 1]], ['choose', [1, 2]]] as const) {
    const fn = f.fn(name);
    for (const p of params) expect(fn.leads(fn.param(p), fn.result), `${name} ${p}`).toBe(true);
  }
  expect(f.fn('pick').leads(f.fn('pick').param(0), f.fn('pick').result)).toBe(false);
});
test('code behind a `return` does not run', () => {
  expect(f.fn('never').callees).toEqual([]);
});
