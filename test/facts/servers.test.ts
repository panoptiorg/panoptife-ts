// Handlers, routers, middleware, and the requests between programs. The rows
// describe a small web library without types, `web`.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const gives = ['web.Request', 'web.Answer'];
const rows = {
  is: [
    { name: 'web()', type: 'web.App' },
    { name: 'web.Router()', type: 'web.App' },
    { name: 'client', type: 'client.Client' },
    { name: 'client.Client.create()', type: 'client.Client' },
  ],
  entry: [
    { callee: 'web.App.use', handler: 'Arg(1)', kind: 'http', before: true, gives },
    ...['get', 'post'].map((m) => ({ callee: `web.App.${m}`, handler: 'Arg(2)', kind: 'http', method: m.toUpperCase(), address: 'Arg(1)', gives })),
    { callee: 'web.App.route', handler: 'Arg(1).<object#handler>', kind: 'http', method: 'Arg(1).<object#method>', address: 'Arg(1).<object#url>', gives },
    { callee: 'queue.Consumer.on', handler: 'Arg(2)', event: 'message', kind: 'queue', request: [0] },
    { decorator: 'web/decorators.Get', under: 'web/decorators.Controller', kind: 'http', method: 'GET', address: 'Arg(0)' },
    { type: 'web.Handler', kind: 'http', gives },
  ],
  mount: [{ callee: 'web.App.use', router: 'Arg(1)', address: 'Arg(1)' }],
  message: [{ type: 'web.Request', kind: 'http', parts: ['<object#body>', '<object#query>', '<object#params>'], places: { body: '<object#body>', query: '<object#query>', path: '<object#params>' } }],
  parameter: [{ decorator: 'web/decorators.Param', request: true, place: 'path' }],
  answer: [{ type: 'web.Answer', part: '<object#body>' }],
  client: [
    { callee: 'fetch', address: 'Arg(0)', method: 'Arg(1).<object#method>', body: 'Arg(1).<object#body>', headers: 'Arg(1).<object#headers>', answer: 'Return(0).<object#body>' },
    { callee: 'client.Client.get', address: 'Arg(1)', query: 'Arg(2).<object#params>', answer: 'Return(0).<object#data>' },
    { callee: 'client.Client.create', base: 'Arg(1).<object#baseURL>' },
  ],
};

const f = facts(
  {
    'src/api.ts': API,
    'src/orders.ts': `import web from 'web';
export const orders = web.Router();
orders.get('/:id', (req, res) => { res.send(req.params.id); });
orders.post('/', save);
function save(req, res) { const { name } = req.body; res.json({ name, user: req.user }); }
`,
    'src/main.ts': `import web from 'web';
import { orders } from './orders';
import { hidden } from './hidden';
import { log, remote } from './api';
const app = web();
app.use((req, res, next) => { req.user = remote(); next(); });
app.use('/v1/orders', orders);
app.get('/me', function me(req, res) { log(req.user); });
app.get('/both', function first(req, res, next) { req.role = remote(); next(); }, function second(req, res) { log(req.role); });
app.route({ method: 'POST', url: '/objects', handler: function made(req) { return req.body; } });
hidden(app);
`,
    'src/hidden.ts': `const PATH = '/hidden';
export function hidden(app) { for (const kind of ['a']) app.get(PATH + '/x', function show(req, res) { res.send('x'); }); }
`,
    'src/decorators.ts': `import { Controller, Get, Param } from 'web/decorators';
@Controller('users')
export class Users { @Get(':id') one(@Param('id') id: string) { return id; } }
`,
    'src/typed.ts': `import type { Handler } from 'web';
export const typed: Handler = (req, res) => { res.send(req.query.q); };
`,
    'src/queue.ts': `import { Consumer } from 'queue';
const c = new Consumer();
c.on('message', function taken(m) { return m; });
c.on('error', function failed(m) { return m; });
`,
    'src/hosts.ts': `export const ORDERS = 'http://orders:8080';
`,
    'src/client.ts': `import client from 'client';
import { ORDERS } from './hosts';
const api = client.create({ baseURL: 'https://users.test/v2' });
export async function add(id: string, name: string, page: string) {
  await fetch(\`\${ORDERS}/orders/\${id}?page=\${page}\`, { method: 'PUT', body: JSON.stringify({ name }), headers: { 'X-User': name } });
}
export async function own(id: string) { return (await fetch('/api/orders/' + id)).json(); }
export async function unknown(id: string) { await fetch(process.env.API + '/v1/orders/' + id); }
export async function find(name: string) { return (await client.get('http://orders:8080/orders', { params: { name } })).data; }
export async function based(id: string) { return (await api.get('/users/' + id)).data; }
export function go(to: string) { location.href = to; location.assign(to); }
`,
  },
  { rows },
);
const entry = (name: string) => f.fn(name).entries[0]!;
const request = (name: string, callee: string) => {
  const c = f.fn(`client.ts:${name}`).call(callee);
  return { contract: c.contract, host: c.host, places: c.request.map((r) => r.split(' in ')[1]) };
};

test('a router has the path under which the program hangs it', () => {
  expect(entry('save').contract).toBe('http:POST /v1/orders');
  expect(f.entries).toContain('src/orders.ts:$1 http:GET /v1/orders/{}');
});
test('a function that gets the router adds handlers to it', () => {
  expect(entry('hidden.show').contract).toBe('http:GET /hidden/x');
});
test('a handler can be a part of an object, with its method and path', () => {
  expect(entry('made').contract).toBe('http:POST /objects');
});
test('a decorator makes an entry, below the path of its class', () => {
  expect(f.fn('Users.one').entries).toMatchObject([{ contract: 'http:GET /users/{}', request: ['0 in path.id'] }]);
});
test('the type of a variable makes its function an entry', () => {
  expect(entry('typed.ts:typed').kind).toBe('http');
});
test('a row with `event` counts only for this event', () => {
  expect(f.fn('taken').entries).toMatchObject([{ kind: 'queue', params: [0] }]);
  expect(f.fn('failed').entries).toEqual([]);
});
test('an entry knows which parts of the request it reads', () => {
  expect(entry('save').request).toEqual(expect.arrayContaining(['0.body in body']));
});
test('the types of the rows give the names of the methods', () => {
  expect(f.fn('save').callees).toEqual(['web.Answer.json']);
});
test('what `app.use` puts into the request reaches the handlers', () => {
  expect(f.reached()).toContain('main.ts:8');
});
test('a handler gets what the one in front of it in the same call left', () => {
  expect(f.reached()).toContain('main.ts:9');
});
test('a request has its address, its host and its parts', () => {
  expect(request('add', 'fetch')).toEqual({ contract: 'http:PUT /orders/{}', host: 'orders:8080', places: expect.arrayContaining(['body', 'headers', 'path', 'query.page']) });
});
test('an address without a host goes to the same server', () => {
  expect(request('own', 'fetch')).toMatchObject({ contract: 'http:GET /api/orders/{}', host: '/' });
});
test('a host that the code does not say gets no name of a host', () => {
  const { contract, host, places } = request('unknown', 'fetch');
  expect([contract, places]).toEqual(['http:GET /{}/v1/orders/{}', ['path']]);
  expect(host).not.toMatch(/^[\w.:/-]+$/); // no name of a real host
});
test('the options of a client have the query', () => {
  expect(request('find', 'client.Client.get')).toEqual({ contract: 'http:GET /orders', host: 'orders:8080', places: ['query'] });
});
test('a client keeps the base of its addresses', () => {
  expect(request('based', 'client.Client.get')).toMatchObject({ contract: 'http:GET /v2/users/{}', host: 'users.test' });
});
test('the answer has its place in the result', () => {
  expect(f.fn('client.ts:find').call('client.Client.get').response).toEqual(['0.data in body']);
});
test('the text goes into the address of the page, and no variable keeps it', () => {
  const go = f.fn('client.ts:go');
  expect(go.callees).toEqual(['location.assign']);
  expect(go.steps).toMatchObject([{ op: 'write', part: 'href', owners: ['Location'], from: go.param(0) }]);
  expect(go.globals).not.toContain('location');
});
