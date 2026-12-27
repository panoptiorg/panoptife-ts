// The names of library functions, as the rules write them.
import { expect, test } from 'vitest';
import { facts, API } from './project.js';

const POOL = `export class Pool { constructor(address: string); query(text: string): Promise<Rows>; static quote(text: string): string; }
export interface Rows { rows: unknown[]; first(): string; }
type Send = { send(text: string): void };
export type Bus = Send & { close(): void };
export function connect(): Bus;
export default function open(address: string): Pool;
`;

const f = facts({
  'src/api.ts': API,
  'node_modules/pool/package.json': '{"name": "pool", "types": "index.d.ts"}',
  'node_modules/pool/index.d.ts': POOL,
  'node_modules/@types/acme__kit/package.json': '{"name": "@types/acme__kit", "types": "index.d.ts"}',
  'node_modules/@types/acme__kit/index.d.ts': 'export function run(text: string): void;\n',
  'src/typed.ts': `import open, { Pool, connect } from 'pool';
import * as pool from 'pool';
import { run } from '@acme/kit';
export async function method(text: string) { const p = new Pool('x'); return (await p.query(text)).first(); }
export function whole(text: string) { return pool.connect().send(text); }
export function fromDefault(text: string) { return open('x').query(text); }
export function ofClass(text: string) { return Pool.quote(text); }
export function scoped(text: string) { run(text); }
export function builtins(text: string, all: string[], m: Map<string, string>) {
  JSON.stringify(text); all.map((x) => x); text.trim(); Promise.all([text]); console.log(text); m.get(text); Object.keys(all); parseInt(text);
}
export function platform(text: string) { new URL(text); document.querySelector(text); encodeURIComponent(text); }
`,
  'src/node.ts': `import { readFile } from 'node:fs/promises';
import fs from 'fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
export function files(name: string) { fs.readFileSync(name); return readFile(path.join('/tmp', name)); }
export function events() { new EventEmitter().on('x', () => {}); }
export function streams() { process.stdout.write('x'); return process.argv[2]; }
`,
  'src/untyped.ts': `import { Client } from 'nothing';
import make from '@acme/none';
const { exec } = require('other');
import * as all from 'space';
export function method(text: string) { const c = new Client(); c.query(text); c.pool.send(text); }
export function made(text: string) { make({ a: 1 }).info(text); }
export function required(text: string) { exec(text); }
export function space(text: string) { all.sub.run(text); }
`,
  'src/own.ts': `export class Order { save(text: string) {} static of(text: string) { return new Order(); } }
const helper = { run(text: string) {}, deep: { go: (text: string) => {} } };
export function method(text: string) { Order.of(text).save(text); }
export function object(text: string) { helper.run(text); helper.deep.go(text); }
export function unknown(x: any, text: string) { x.save2(text); }
`,
});
const calls = (name: string): string[] => f.fn(name).callees;

test('a method has the name of its package, its class and itself', () => {
  expect(calls('typed.ts:method')).toEqual(['pool.Pool', 'pool.Pool.query', 'pool.Rows.first']);
});
test('a function has the same name with each form of the import', () => {
  expect(calls('typed.ts:whole')[0]).toBe('pool.connect');
  expect(calls('typed.ts:fromDefault')).toEqual(['pool.open', 'pool.Pool.query']);
});
test('a method of a type alias has the name of the alias that declares it', () => {
  expect(calls('typed.ts:whole')[1]).toBe('pool.Send.send');
});
test('a static method has no object as its first argument', () => {
  const c = f.fn('typed.ts:ofClass').call('pool.Pool.quote');
  expect(c.receiver).toBeUndefined();
  expect(c.args).toEqual([f.fn('typed.ts:ofClass').param(0)]);
});
test('types of @types have the name of the package that they describe', () => {
  expect(calls('typed.ts:scoped')).toEqual(['@acme/kit.run']);
});
test('functions of the language have the name of their object', () => {
  expect(calls('typed.ts:builtins')).toEqual(['JSON.stringify', 'Array.map', 'String.trim', 'Promise.all', 'console.log', 'Map.get', 'Object.keys', 'parseInt']);
});
test('functions of the browser have the name of the type that declares them', () => {
  expect(calls('typed.ts:platform')).toEqual(['URL', 'ParentNode.querySelector', 'encodeURIComponent']);
});
test('modules of Node.js have one name with and without `node:`', () => {
  expect(calls('node.ts:files')).toEqual(['fs.readFileSync', 'path.join', 'fs/promises.readFile']);
});
test('a class that is the module itself keeps its name', () => {
  expect(calls('node.ts:events')).toEqual(['events.EventEmitter', 'events.EventEmitter.on']);
});
test('process.stdout and process.argv are two variables', () => {
  const of = f.fn('node.ts:streams').globals;
  expect(new Set(of).size).toBe(2);
});
test('without types the name comes from the import and from the way to the object', () => {
  expect(calls('untyped.ts:method')).toEqual(['nothing.Client', 'nothing.Client.query', 'nothing.Client.pool.send']);
  expect(calls('untyped.ts:made')).toEqual(['@acme/none', '@acme/none().info']);
});
test('a function of `require` has the name of its module', () => {
  expect(calls('untyped.ts:required')).toEqual(['other.exec']);
});
test('a part of a namespace stands in the name', () => {
  expect(calls('untyped.ts:space')).toEqual(['space.sub.run']);
});
test('a method of the project has the name of its file and class', () => {
  expect(calls('own.ts:method')).toEqual(['src/own.ts:Order.of', 'src/own.ts:Order.save']);
});
test('a function in an object of the project has the names on the way to it', () => {
  expect(f.fn('own.ts:object').calls.flatMap((c) => c.targets)).toEqual(['src/own.ts:helper.run', 'src/own.ts:helper.deep.go']);
});
test('a method of an object that nobody knows has a question mark', () => {
  expect(calls('own.ts:unknown')).toEqual(['?.save2']);
});
