// Object literals: their functions, `this`, getters and setters.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/direct.ts': `import { log, remote } from './api';
const store = {
  last: '',
  put(x: string) { this.last = x; return this; },
  show() { log(this.last); },
  plain(x: string) { return x; },
};
export function direct() { store.put(remote()); store.show(); }
`,
  'src/made.ts': `import { log, remote } from './api';
interface Store { put(x: string): void; show(): void }
const make = (): Store => {
  const o = { last: '', put(x: string) { this.last = x; }, show() { log(this.last); } };
  return o;
};
export function made() { const s = make(); s.put(remote()); s.show(); }
`,
  'src/counted.ts': `import { log, remote } from './api';
export function counted() {
  let n = 0;
  const o = { text: remote(), show() { n++; log(this.text); } };
  o.show();
}
`,
  'src/getters.ts': `import { log, remote } from './api';
const box = { get text() { return remote(); }, held: '', set value(x: string) { this.held = x; } };
export function read() { log(box.text); }
export function write() { box.value = 'a'; }
`,
});

test('a function that uses `this` keeps its object', () => {
  const make = f.fn('make');
  const object = make.steps.find((s) => s.op === 'write' && s.part === 'last')!.to;
  const kept = make.steps.filter((s) => s.op === 'write' && s.from === object);
  expect(kept).toHaveLength(2);
  const put = make.steps.find((s) => s.op === 'write' && s.part === 'put')!;
  expect(put.to).toBe(object);
  expect(kept.map((s) => s.to)).toContain(put.from);
});
test('the object goes through a factory and an interface', () => {
  expect(f.reached().some((x) => x.startsWith('made.ts:'))).toBe(true);
});
test('a direct call names the function and gives the object', () => {
  const [, put, show] = f.fn('direct').calls;
  expect(put!.name).toBe('src/direct.ts:store.put');
  expect(put!.receiver).toBeDefined();
  expect(show!.name).toBe('src/direct.ts:store.show');
});
test('a function that also changes a variable around it still has its object', () => {
  expect(f.reached().some((x) => x.startsWith('counted.ts:'))).toBe(true);
});
test('a read of a property calls its getter', () => {
  expect(f.fn('read').callees).toContain('src/getters.ts:box.get text');
});
test('a write to a property calls its setter with the value', () => {
  const set = f.fn('write').call('src/getters.ts:box.set value');
  expect(set.args).toHaveLength(2);
});
