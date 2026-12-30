// Code outside of the folder: installed packages, linked packages, models.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { API, facts, read, write } from './project.js';

const at = 'node_modules/';
const plain = (name: string): string => `exports.${name} = function ${name}(text) { return text; };\n`;
const one = (text: string): string => `import { log, remote } from './api';\n${text}`;
const minified = `exports.small=function(e){return e};${'var a=1;'.repeat(100)}`;
const letters = `exports.short = function (e) { return e; };\n${Array.from({ length: 20 }, (_, i) => `function f${i}(e, t) { return e + t; }`).join('\n')}`;

const f = facts({
  'src/api.ts': API,
  'vite.config.ts': "import { tool } from 'tool';\nexport default tool('x');\n",
  'src/result.ts': one("import { ok } from '@acme/result';\nexport function run() { log(ok(remote())); }\n"),
  'src/others.ts': `import { small } from 'small';
import { short } from 'short';
import { huge } from 'huge';
import { both } from 'both';
import { ruled } from 'ruled';
import { outer } from 'outer';
export const all = [small('a'), short('a'), huge('a'), both('a'), ruled('a'), outer('a')];
`,
  [`${at}@acme/result/package.json`]: '{"name": "@acme/result", "main": "dist/index.js"}',
  [`${at}@acme/result/dist/index.js`]: "const { wrap } = require('./wrap');\nconst deep = require('@acme/deep');\nconst other = require('stranger');\nexports.ok = function ok(value) { return deep.deep(wrap(value)); };\n",
  [`${at}@acme/result/dist/wrap.js`]: plain('wrap'),
  [`${at}@acme/result/dist/unused.js`]: plain('unused'),
  [`${at}@acme/deep/package.json`]: '{"name": "@acme/deep"}',
  [`${at}@acme/deep/index.js`]: plain('deep'),
  [`${at}stranger/package.json`]: '{"name": "stranger"}',
  [`${at}stranger/index.js`]: plain('stranger'),
  [`${at}tool/package.json`]: '{"name": "tool"}',
  [`${at}tool/index.js`]: plain('tool'),
  [`${at}small/package.json`]: '{"name": "small"}',
  [`${at}small/index.js`]: minified,
  [`${at}short/package.json`]: '{"name": "short"}',
  [`${at}short/index.js`]: letters,
  [`${at}huge/package.json`]: '{"name": "huge"}',
  [`${at}huge/index.js`]: `${plain('huge')}${'// a line of text that a person can write\n'.repeat(16_000)}`,
  [`${at}both/package.json`]: '{"name": "both", "main": "old.js", "exports": {".": {"import": "./new.mjs", "require": "./old.js"}}}',
  [`${at}both/old.js`]: plain('old'),
  [`${at}both/new.mjs`]: 'export function both(text) { return text; }\n',
  [`${at}ruled/package.json`]: '{"name": "ruled"}',
  [`${at}ruled/index.js`]: plain('ruled'),
  [`${at}outer/package.json`]: '{"name": "outer"}',
  [`${at}outer/index.js`]: "const s = require('stranger');\nexports.outer = function outer(text) { return s.stranger(text); };\n",
}, { rows: { packages: ['ruled'] } });
const isRead = (file: string): boolean => f.functions.some((x) => x.file.endsWith(file));

test('the code of a package that the project imports is read', () => {
  expect(isRead('@acme/result/dist/index.js')).toBe(true);
  expect(f.reached()).toEqual(['result.ts:3']);
});
test('only the files that the entry of the package reaches', () => {
  expect(isRead('dist/wrap.js')).toBe(true);
  expect(isRead('dist/unused.js')).toBe(false);
});
test('a package of a package is read only in the same scope', () => {
  expect(isRead('@acme/deep/index.js')).toBe(true);
  expect(isRead('stranger/index.js')).toBe(false);
});
test('a package that only a config file imports is not read', () => {
  expect(isRead('tool/index.js')).toBe(false);
});
test('a package with rules is not read', () => {
  expect(isRead('ruled/index.js')).toBe(false);
});
test('`import` in the package.json comes before `require` and `main`', () => {
  expect(isRead('both/new.mjs')).toBe(true);
  expect(isRead('both/old.js')).toBe(false);
});
test('a file with very long lines is not read', () => {
  expect(isRead('small/index.js')).toBe(false);
});
test('a file with names of one letter is not read', () => {
  expect(isRead('short/index.js')).toBe(false);
});
test('a package with more than 600,000 characters is not read', () => {
  expect(isRead('huge/index.js')).toBe(false);
});
test('a function of a package that is not read keeps its name', () => {
  expect(f.fn('others.ts:<module>').callees).toEqual(expect.arrayContaining(['small.small', 'huge.huge', 'ruled.ruled']));
});

test('a linked package of the same repository is source code', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'links-'));
  try {
    const code = path.join(top, 'code');
    fs.mkdirSync(path.join(code, '.git'), { recursive: true });
    write(path.join(code, 'packages/core'), { 'package.json': '{"name": "@acme/core", "main": "dist/index.js"}', 'src/index.ts': 'export const same = (text: string) => text;\n', 'src/unused.ts': 'export const a = 1;\n', 'dist/index.js': 'exports.same = (e) => e;\n' });
    write(path.join(code, 'packages/web'), { 'src/api.ts': API, 'src/main.ts': one("import { same } from '@acme/core';\nexport function run() { log(same(remote())); }\n") });
    fs.mkdirSync(path.join(code, 'packages/web/node_modules/@acme'), { recursive: true });
    fs.symlinkSync(path.join(code, 'packages/core'), path.join(code, 'packages/web/node_modules/@acme/core'));
    const linked = read(path.join(code, 'packages/web'), path.join(top, 'facts'));
    expect(linked.reached()).toEqual(['main.ts:3']);
    expect(linked.functions.some((x) => /unused|dist/.test(x.file))).toBe(false);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

const js = facts({
  'src/api.js': "exports.remote = function remote() { return ''; };\nexports.log = function log(text) {};\n",
  'src/users.js': "const { remote } = require('./api');\nmodule.exports = { find, all: () => remote() };\nfunction find(id) { return id; }\n",
  'src/main.js': "const users = require('./users');\nconst { log } = require('./api');\nexports.run = function () { log(users.all()); log(users.find('x')); };\n",
});

test('`require` gives what `module.exports` has', () => {
  expect(js.reached()).toContain('main.js:3');
  expect(js.fn('main.js:run').calls.flatMap((c) => c.targets)).toEqual(expect.arrayContaining(['src/users.js:find', 'src/users.js:exports.all']));
});

const models = facts({
  'src/api.ts': API,
  'src/swr.ts': one("import useSWR from 'swr';\nexport function Shown() { const { data } = useSWR('/x', () => remote()); log(data); return null; }\n"),
  'src/stores.ts': one(`import { derived, writable } from 'svelte/store';
export const a = writable('');
export const b = writable('');
export const loud = derived(a, (text) => text + '!');
export function fill() { a.set(remote()); }
export function show() { loud.subscribe((text) => log(text)); }
export function other() { b.subscribe((text) => log(text)); }
`),
  'src/zustand.ts': one(`import { create } from 'zustand';
export const useCart = create((set) => ({ name: '', fill: () => set({ name: remote() }) }));
export function Cart() { log(useCart((state) => state.name)); return null; }
`),
});

test('a model says how a library uses the functions of the project', () => {
  expect(models.reached()).toContain('swr.ts:3');
});
test('each call that makes a store makes one of its own', () => {
  expect(models.reached()).toContain('stores.ts:7');
  const made = models.fn('stores.ts:<module>').calls.filter((c) => c.name === '<svelte-store>:writable').map((c) => c.args.at(-1));
  expect(new Set(made).size).toBe(2);
});
test('the state of a store reaches the components that pick from it', () => {
  expect(models.reached()).toContain('zustand.ts:4');
});

test('files that cannot be parsed are left out, and the user reads it', () => {
  const broken = facts({ 'src/a.ts': 'export function ok() { return 1; }\n', 'src/B.svelte': '<script>let = ;</script>\n{#if}\n' });
  expect(broken.names).toContain('src/a.ts:ok');
  expect(broken.said.join('\n')).toContain('src/B.svelte');
});
test('`leaveOut` leaves out files', () => {
  expect(facts({ 'src/a.ts': 'export function ok() {}', 'gen/b.ts': 'export function no() {}' }, { leaveOut: /^gen\// }).names).toEqual(['src/a.ts:<module>', 'src/a.ts:ok']);
});
test('`leaveOut` leaves out installed packages by their name', () => {
  const files = {
    'src/a.ts': "import { line } from 'charts';\nimport { ok } from '@acme/result';\nexport const all = [line('a'), ok('a')];\n",
    [`${at}charts/package.json`]: '{"name": "charts"}',
    [`${at}charts/index.js`]: plain('line'),
    [`${at}@acme/result/package.json`]: '{"name": "@acme/result"}',
    [`${at}@acme/result/index.js`]: plain('ok'),
  };
  const read = (leaveOut?: RegExp): string[] => facts(files, { leaveOut }).functions.map((x) => x.file).filter((x) => x.startsWith(at));
  expect(new Set(read())).toEqual(new Set([`${at}charts/index.js`, `${at}@acme/result/index.js`]));
  expect(new Set(read(/^charts$/))).toEqual(new Set([`${at}@acme/result/index.js`]));
  expect(facts(files, { leaveOut: /^charts$/ }).said.join('\n')).toContain('left out the packages charts');
});
