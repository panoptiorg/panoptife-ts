// A project that uses the other packages of its repository.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { linkedFiles } from '../src/facts/linked.js';

let top = '';

function write(rel: string, text: string): void {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function link(name: string, to: string): void {
  const at = path.join(top, 'code/node_modules', name);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(path.join(top, to), at);
}

const filesOf = (text: string): string[] =>
  linkedFiles(path.join(top, 'code/packages/api'), [{ rel: 'src/index.ts', text }]).map((f) => f.rel);

beforeAll(() => {
  top = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-'));
  fs.mkdirSync(path.join(top, 'code/.git'), { recursive: true });
  write('code/packages/api/package.json', '{"name": "@acme/api"}');
  // the build has made dist, but the source is what a person reads
  write('code/packages/core/package.json', '{"name": "@acme/core", "main": "dist/index.js"}');
  write('code/packages/core/dist/index.js', 'exports.a = 1;');
  write('code/packages/core/src/index.ts', "export * from './a';\nexport * from '@acme/util';");
  write('code/packages/core/src/a.ts', 'export const a = 1;');
  write('code/packages/core/src/unused.ts', 'export const b = 1;');
  write('code/packages/util/package.json', '{"name": "@acme/util"}');
  write('code/packages/util/index.ts', "import '@acme/core';\nimport '@acme/api';\nexport const u = 1;");
  write('other/package.json', '{"name": "other"}');
  write('other/index.ts', 'export const o = 1;');
  for (const name of ['api', 'core', 'util']) link(`@acme/${name}`, `code/packages/${name}`);
  link('other', 'other');
  write('code/node_modules/installed/index.ts', 'export const i = 1;');
});

afterAll(() => fs.rmSync(top, { recursive: true, force: true }));

test('the source that the imports reach, also from package to package', () => {
  expect(filesOf("import { a } from '@acme/core';")).toEqual(['../core/src/a.ts', '../core/src/index.ts', '../util/index.ts']);
});

test('no installed package and no code of another repository', () => {
  expect(filesOf("import 'installed';\nimport 'other';")).toEqual([]);
});
