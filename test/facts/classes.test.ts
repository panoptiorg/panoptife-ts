// Classes: their objects, the classes below them, `this`.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'src/api.ts': API,
  'src/shapes.ts': `import { log, remote } from './api';
export class Shape {
  size = remote();
  constructor(protected readonly name: string) {}
  get title() { return this.name; }
  set title(text: string) { log(text); }
  show() { return this.title; }
  draw() { return this.show(); }
}
export class Circle extends Shape {
  show() { return 'circle ' + super.show(); }
}
export class Plain { constructor(readonly id: string) {} text() { return this.id; } }
export function circle(name: string) { return new Circle(name).show(); }
export function any(shape: Shape) { return shape.show(); }
export function plain(id: string) { return new Plain(id).text(); }
export function set(shape: Plain & { title: string }, c: Circle) { c.title = 'x'; }
`,
  'src/repo.ts': `import { log, remote } from './api';
interface Store { save(text: string): void }
class Memory implements Store { save(text: string) { log(text); } }
class Disk implements Store { save(text: string) { log('disk'); } }
export class Service { constructor(private store: Store) {} put(text: string) { this.store.save(text); } }
export function run() { new Service(Math.random() > 1 ? new Memory() : new Disk()).put(remote()); }
`,
  'src/private.ts': `export class Box { #text = ''; #clean() { return this.#text; } put(text: string) { this.#text = text; return this.#clean(); } }
export class Small extends Box {}
`,
  'src/arrow.ts': `import { log } from './api';
export class Button { constructor(private label: string) {} click = () => { log(this.label); }; }
export function press() { new Button('a').click(); }
`,
  'src/generic.ts': `class Base { id() { return 'a'; } }
class Below extends Base { id() { return 'b'; } }
export function idOf<T extends Base>(x: T) { return x.id(); }
`,
  'src/library.ts': `import { Readable } from 'node:stream';
export class Lines extends Readable { _read() { this.push('x'); } }
`,
});

test('a class without a constructor hands its arguments to the one above', () => {
  const c = f.fn('Circle.constructor').call('src/shapes.ts:Shape.constructor');
  expect(c.args.slice(0, 2)).toEqual([f.fn('Circle.constructor').self, f.fn('Circle.constructor').param(0)]);
});
test('`new` runs the constructor with the new object', () => {
  const run = f.fn('circle');
  const [make, show] = run.calls;
  expect(make!.name).toBe('src/shapes.ts:Circle.constructor');
  expect(show!.receiver).toBe(make!.receiver);
});
test('a parameter with `readonly` or `private` is a field of the object', () => {
  const made = f.fn('Shape.constructor');
  expect(made.leads(made.param(0), made.self, ['name'])).toBe(true);
});
test('the values of fields go into the object in the constructor', () => {
  const made = f.fn('Shape.constructor');
  expect(made.leads(made.call('src/api.ts:remote').result!, made.self, ['size'])).toBe(true);
});
test('a class that no class extends has exactly one method', () => {
  expect(f.fn('plain').call('src/shapes.ts:Plain.text').targets).toEqual(['src/shapes.ts:Plain.text']);
});
test('an object can be of each class below its type', () => {
  expect([...f.fn('any').calls[0]!.targets].sort()).toEqual(['src/shapes.ts:Circle.show', 'src/shapes.ts:Shape.show']);
});
test('`this` can be an object of each class below', () => {
  expect([...f.fn('Shape.draw').calls[0]!.targets].sort()).toEqual(['src/shapes.ts:Circle.show', 'src/shapes.ts:Shape.show']);
});
test('`super.show()` is the method of the class above', () => {
  expect(f.fn('Circle.show').calls[0]!.targets).toEqual(['src/shapes.ts:Shape.show']);
});
test('a getter is a call', () => {
  expect(f.fn('Shape.show').calls.flatMap((c) => c.targets)).toContain('src/shapes.ts:Shape.get title');
});
test('a setter is a call with the value', () => {
  const c = f.fn('shapes.ts:set').calls[0]!;
  expect(c.targets).toContain('src/shapes.ts:Shape.set title');
  expect(f.fn('shapes.ts:set').constant(c.args[1]!)).toBe('x');
});
test('a call over an interface reaches each class that has it', () => {
  expect([...f.fn('Service.put').calls[0]!.targets].sort()).toEqual(['src/repo.ts:Disk.save', 'src/repo.ts:Memory.save']);
  expect(f.reached()).toContain('repo.ts:3');
});
test('a private method is known also when the class has classes below it', () => {
  expect(f.fn('Box.put').calls[0]!.targets).toEqual(['src/private.ts:Box.#clean']);
});
test('an arrow function in a field sees the object as `this`', () => {
  const click = f.fn('Button.click');
  expect(click.parts('read')).toContain('label');
});
test('a value of the type `T extends Base` has the methods of Base and of the classes below', () => {
  expect([...f.fn('idOf').calls[0]!.targets].sort()).toEqual(['src/generic.ts:Base.id', 'src/generic.ts:Below.id']);
});
test('a method that a library class gives has the name of the library', () => {
  expect(f.fn('Lines._read').callees).toEqual(['stream.Readable.push']);
});
