import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { writeProject } from '../src/facts/command.js';
import { dumpText } from '../src/flowir/dump.js';
import type { FlowPackageObj } from '../src/flowir/package.js';
import { loadFlowIrCodec } from '../src/flowir/pb.js';

const ROWS = {
  is: [{ name: 'axios', type: 'axios.AxiosInstance' }],
  client: [
    { callee: 'fetch', address: 'Arg(0)', method: 'Arg(1).<object#method>', body: 'Arg(1).<object#body>', headers: 'Arg(1).<object#headers>', answer: 'Return(0).<object#body>' },
    { callee: 'axios.AxiosInstance.get', address: 'Arg(1)', query: 'Arg(2).<object#params>', answer: 'Return(0).<object#data>' },
    { callee: 'graph.query', document: 'Arg(0)', variables: 'Arg(1)', answer: 'Return(0).<object#data>' },
    { callee: 'mq.Producer.publish', topic: 'Arg(1).<object#topic>', value: 'Arg(1).<object#list>.{}.<object#value>', key: 'Arg(1).<object#list>.{}.<object#key>' },
    { callee: 'graph.useMutation', document: 'Arg(0)', sends: 'Return(0)["0"]', variables: 'Arg(0).<object#variables>' },
  ],
  entry: [
    { callee: 'mq.Consumer.run', handler: 'Arg(1).<object#each>', kind: 'message', topic: ['Arg(1).<object#topics>.{}'], subscribe: 'mq.Consumer.subscribe' },
  ],
};

const FILES = {
  'package.json': '{"name": "shop", "dependencies": {"axios": "1"}}',
  'src/address.ts': "export const ORDERS = 'http://orders:8080';\n",
  'src/main.ts': `import axios from 'axios';
import { gql, query, useMutation } from 'graph';
import { Consumer, Producer } from 'mq';
import { ORDERS } from './address';
export async function add(id: string, name: string, page: string) {
  await fetch(\`\${ORDERS}/orders/\${id}?page=\${page}\`, { method: 'PUT', body: JSON.stringify({ name }), headers: { 'X-User': name } });
}
export async function own(id: string) {
  await fetch('/api/orders/' + id);
}
export async function unknown(id: string) {
  await fetch(process.env.API + '/v1/orders/' + id);
}
export async function find(name: string) {
  await axios.get('http://orders:8080/orders', { params: { name } });
}
async function api(path: string, options: { method?: string; json?: object } = {}) {
  const answer = await fetch(\`\${ORDERS}\${path}\`, { method: options.method ?? 'GET', body: JSON.stringify(options.json) });
  return answer.json();
}
export async function byWrapper(id: string, name: string) {
  return api('/orders/' + id, { method: 'PATCH', json: { name } });
}
export async function inWrapper(id: string) {
  return byWrapper(id, 'x');
}
const PART = gql\`fragment Part on Query { find(name: $name) { id } }\`;
const FIND = gql\`query Find($name: String, $id: ID) { ...Part one: order(id: $id, kind: 1) { id } } \${PART}\`;
export async function byDocument(name: string, id: string) {
  await query(FIND, { name, id });
}
export function byHook(name: string) {
  const [save] = useMutation(gql\`mutation Save($input: New!) { save(input: $input) { id } }\`);
  return save({ variables: { input: { name } } });
}
const ALL = 'shop.all';
export async function publish(id: string, note: string) {
  await new Producer().publish({ topic: 'shop.orders', list: [{ key: id, value: JSON.stringify({ note }) }] });
}
export async function publishTo(topic: string) {
  await new Producer().publish({ topic, list: [{ value: 'x' }] });
}
export async function consume() {
  const consumer = new Consumer();
  await consumer.subscribe({ topics: ['shop.orders', ALL] });
  await consumer.run({ each: async function received(message: { value: string }) { return message.value; } });
}
`,
};

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'requests-'));
let functions = new Map<string, string>();

beforeAll(() => {
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(folder, 'code', name)), { recursive: true });
    fs.writeFileSync(path.join(folder, 'code', name), text);
  }
  fs.writeFileSync(path.join(folder, 'rows.json'), JSON.stringify(ROWS));
  const out = path.join(folder, 'facts');
  writeProject({ folder: path.join(folder, 'code'), rows: path.join(folder, 'rows.json'), out, version: 'test', say: () => {} });
  const codec = loadFlowIrCodec();
  const text = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => dumpText(codec.decodePackage(fs.readFileSync(path.join(e.parentPath, e.name))) as FlowPackageObj)).join('');
  functions = new Map(text.split(/^(?=function )/m).map((f) => [/main\.ts:(\w+)/.exec(f)?.[1] ?? '', f]));
});
afterAll(() => fs.rmSync(folder, { recursive: true }));

/** The contract, the host and the parts of the first request of a function. */
const request = (name: string): string[] => {
  const f = functions.get(name) ?? '';
  const site = /rpc=(.*?)(?: host=(\S+))? callee=/.exec(f);
  return [site?.[1] ?? '', site?.[2] ?? '', ...[...f.matchAll(/^ {4}request \S+.* in (\S+)$/gm)].map((m) => m[1]!)];
};

test('an address with a constant of another file, and the parts of the request', () => {
  const [contract, host, ...parts] = request('add');
  expect([contract, host]).toEqual(['http:PUT /orders/{}', 'orders:8080']);
  expect(parts.sort()).toEqual(['body', 'headers', 'path', 'query.page']);
});

test('an address without a host goes to the same server', () => {
  expect(request('own')).toEqual(['http:GET /api/orders/{}', '/', 'path']);
});

test('an unknown host has the name of its setting', () => {
  expect(request('unknown')).toEqual(['http:GET /{}/v1/orders/{}', '{process.env.API}', 'path']);
});

test('the options of a client library have the query', () => {
  expect(request('find')).toEqual(['http:GET /orders', 'orders:8080', 'query']);
});

test('the call of a function that sends the request for it has the address', () => {
  const [contract, host, ...parts] = request('byWrapper');
  expect([contract, host]).toEqual(['http:PATCH /orders/{}', 'orders:8080']);
  expect(parts.sort()).toEqual(['body', 'path']);
  // the function says all about its request: its callers send no other one
  expect(request('inWrapper')).toEqual(['', '']);
});

test('each field of a document gets its own variables', () => {
  const parts = [...(functions.get('byDocument') ?? '').matchAll(/^ {4}request .* in (\S+ of \S+)$/gm)].map((m) => m[1]);
  expect(parts.sort()).toEqual(['args.id of graphql:Query.order', 'args.name of graphql:Query.find']);
});

test('the call of a function that a hook made sends the operation', () => {
  const [contract, , ...parts] = request('byHook');
  expect(contract).toBe('graphql:Mutation.save');
  expect(parts).toEqual([]);
});

test('a message has the contract of its topic', () => {
  expect(request('publish')[0]).toBe('kafka:shop.orders');
  const parts = [...(functions.get('publish') ?? '').matchAll(/^ {4}request .* in (\S+ of \S+)$/gm)].map((m) => m[1]);
  expect(parts.sort()).toEqual(['key of kafka:shop.orders', 'value of kafka:shop.orders']);
  expect(request('publishTo')[0]).toBe('');
});

test('the function for the messages has the topics that its consumer asks for', () => {
  const text = [...functions.values()].filter((f) => f.includes('endpoint message')).join('\n');
  expect([...text.matchAll(/endpoint message "(.*?)"/g)].map((m) => m[1]).sort()).toEqual(['kafka:shop.all', 'kafka:shop.orders']);
});
