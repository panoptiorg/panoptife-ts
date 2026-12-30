// The fields of a GraphQL operation: also the ones of a nested type, when the
// schema of the repository says their parent type. And the gateway client: the
// document is at the call that makes the client, the variables at `.call`.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const SCHEMA = `
type Query { me: User, agent: Agent }
type Mutation { staff: StaffMutations }
type User { id: ID }
type Agent { startA(input: In!): Issue, other: Other }
type Other { startB(input: In!): Issue }
type StaffMutations { invite(input: In!): Start }
type Start { issue: Issue }
type Issue { id: ID }
input In { email: String }
`;

const QUERY_ROW = { callee: 'gql.query', document: 'Arg(0)', variables: 'Arg(1)', answer: 'Return(0).<object#data>' };

const OPS = `import gql from 'graphql-tag';
import { query } from 'gql';

const browser = true;

const FRAGMENT = gql\`fragment Start on StaffMutations { invite(input: $payload) { issue { id } } }\`;
const START = gql\`mutation Start($payload: In!) { staff { invite(input: $payload) { issue { id } } } }\`;
const ALIAS = gql\`mutation Alias($payload: In!) { staff { start: invite(input: $payload) { issue { id } } } }\`;
const TWO = gql\`query Two($a: In!, $b: In!) { agent { startA(input: $a) { id } other { startB(input: $b) { id } } } }\`;
const WITH_FRAGMENT = gql\`mutation WithFragment($payload: In!) { staff { ...Start } }\${FRAGMENT}\`;
const MAYBE = gql\`mutation Maybe($payload: In!) { staff { invite(input: $payload) { issue { id } } } }\`;

export function start(email: string) {
  query(START, { payload: { email } });
}
export function alias(email: string) {
  query(ALIAS, { payload: { email } });
}
export function two(a: string, b: string) {
  query(TWO, { a: { email: a }, b: { email: b } });
}
export function withFragment(email: string) {
  query(WITH_FRAGMENT, { payload: { email } });
}
export function whenBrowser(email: string) {
  query(browser && MAYBE, { payload: { email } });
}
export function orUndefined(email: string) {
  query(browser ? MAYBE : undefined, { payload: { email } });
}
`;

const f = facts(
  {
    'src/api.ts': API,
    'schema.graphql': SCHEMA,
    'src/ops.ts': OPS,
    'src/negative.ts': `import { query } from 'mystery';
import { START } from './ops';

export function hidden(email: string) {
  query(START, { payload: { email } });
}
`,
  },
  { rows: { client: [QUERY_ROW] } },
);

/** The places of the request of the call of `gql.query` in the function. */
const places = (name: string): string[] => f.fn(`ops.ts:${name}`).call('gql.query').request.map((r) => r.split(' in ')[1]);

test('a nested field with arguments has the contract of its parent type', () => {
  const c = f.fn('ops.ts:start').call('gql.query');
  expect(c.contract).toBe('graphql:Mutation.staff');
  expect(places('start')).toContain('args.input of graphql:StaffMutations.invite');
  expect(places('start')).not.toContain('args.payload of graphql:Mutation.staff');
});

test('a nested field keeps the alias of its way in the answer', () => {
  const c = f.fn('ops.ts:alias').call('gql.query');
  expect(c.response).toContain('0.data.staff in data of graphql:Mutation.staff');
  expect(c.response).toContain('0.data.staff.start in data of graphql:StaffMutations.invite');
});

test('two nested fields get each its own contract and variables', () => {
  expect(places('two')).toEqual(
    expect.arrayContaining(['args.input of graphql:Agent.startA', 'args.input of graphql:Other.startB']),
  );
  expect(places('two')).toHaveLength(2);
});

test('a fragment spread keeps the parent type of the fragment', () => {
  expect(places('withFragment')).toContain('args.input of graphql:StaffMutations.invite');
});

test('the document behind `cond && gql` and `cond ? gql : undefined` is read', () => {
  for (const name of ['whenBrowser', 'orUndefined']) {
    const c = f.fn(`ops.ts:${name}`).call('gql.query');
    expect(c.contract).toBe('graphql:Mutation.staff');
    expect(c.request.map((r) => r.split(' in ')[1])).toContain('args.input of graphql:StaffMutations.invite');
  }
});

test('a client without a rule sends nothing', () => {
  const c = f.fn('negative.ts:hidden').call('mystery.query');
  expect(c.contract).toBe('');
  expect(c.request).toEqual([]);
});

// without the schema of the repository the parent type of a nested field is not known
const g = facts(
  {
    'src/api.ts': API,
    'src/ops.ts': OPS,
  },
  { rows: { client: [QUERY_ROW] } },
);

test('without a schema only the root fields count', () => {
  const c = g.fn('ops.ts:start').call('gql.query');
  expect(c.contract).toBe('graphql:Mutation.staff');
  expect(c.request).toEqual([]);
  expect(c.response).toContain('0.data.staff in data of graphql:Mutation.staff');
  expect(c.response.some((r) => r.includes('invite'))).toBe(false);
});

// the gateway client: the document is at `create`, the variables at `call` of the handler.
// The object of a method is argument 0, so both are at `Arg(1)`. A second row without `sends`
// says that the operation is there already, before any call sends it. A third row with `sends`
// without `.call` says the handler itself: the code can call it directly, `client(variables)`.
const GATEWAY_ROW = {
  callee: '@acme/gateway.makeGateway().create',
  sends: 'Return(0).<object#getHandler()>.<object#call>',
  document: 'Arg(1).<object#document>',
  variables: 'Arg(1)',
};

const GATEWAY_ROWS = [
  GATEWAY_ROW,
  { ...GATEWAY_ROW, sends: 'Return(0).<object#getHandler()>', variables: 'Arg(0)' },
  { callee: GATEWAY_ROW.callee, document: GATEWAY_ROW.document },
];

const GATEWAY = {
  'src/api.ts': API,
  'schema.graphql': SCHEMA,
  'src/shared/api/core/client.ts': `import { makeGateway } from '@acme/gateway';

export const Gateway = makeGateway({ apiBaseUrl: 'https://gw.test/api' });
`,
  'src/shared/api/endpoints/agent/start/index.ts': `import gql from 'graphql-tag';
import { browser } from '@acme/gateway';
import { Gateway } from '../../../core/client';

export const $gateway = Gateway.create({
  name: 'StaffInvite',
  document: !browser && gql\`
    mutation StaffInvite($payload: In!) {
      staff {
        invite(input: $payload) {
          issue { id }
        }
      }
    }
  \`,
  mapper,
});

function mapper(value: unknown) {
  return value;
}

export const client = $gateway.getHandler('agent/start');
`,
  // a query operation without variables: only its declaration is there
  'src/shared/api/endpoints/agent/me/index.ts': `import gql from 'graphql-tag';
import { Gateway } from '../../../core/client';

export const $me = Gateway.create({
  document: import.meta.env.SSR && gql\`query Me { me { id } }\`,
});

export const meClient = $me.getHandler('me');
`,
  // another library of the same shape, with no row: it must send nothing
  'src/shared/api/core/other.ts': `import { makeGateway } from '@other/gateway';

export const OtherGateway = makeGateway({});
`,
  'src/shared/api/endpoints/other/list/index.ts': `import gql from 'graphql-tag';
import { OtherGateway } from '../../../core/other';

export const $other = OtherGateway.create({
  document: gql\`mutation Other($payload: In!) { staff { invite(input: $payload) { issue { id } } } }\`,
});

export const otherClient = $other.getHandler('other/list');
`,
  'src/stores/start.ts': `import { client } from '../shared/api/endpoints/agent/start';
import { meClient } from '../shared/api/endpoints/agent/me';
import { otherClient } from '../shared/api/endpoints/other/list';

export function start(email: string) {
  return client.call({ payload: { email } });
}

export function direct(email: string) {
  return client({ payload: { email } });
}

export function me() {
  return meClient.call();
}
`,
  'src/stores/other.ts': `import { otherClient } from '../shared/api/endpoints/other/list';

export function other(email: string) {
  return otherClient.call({ payload: { email } });
}
`,
  // a function with the name of a handler method, from another module: no row says anything about it
  'src/stores/same.ts': `function getHandler(url: string) {
  return { call: (variables: unknown) => variables };
}

const local = getHandler('agent/start');

export function same(email: string) {
  return local.call({ payload: { email } });
}
`,
};

const h = facts(GATEWAY, { rows: { client: GATEWAY_ROWS } });

test('the call of the gateway handler sends the operation of its endpoint', () => {
  const fn = h.fn('start.ts:start');
  const c = fn.calls.find((x) => x.contract.startsWith('graphql:'));
  expect(c?.contract).toBe('graphql:Mutation.staff');
  const part = c?.request.find((r) => r.endsWith('of graphql:StaffMutations.invite'));
  expect(part).toMatch(/^\d+ in args\.input of /);
  // the value in that part is the object that holds the email of the function
  const at = Number(part!.split(' ')[0]);
  expect(fn.leads(fn.param(0), c!.args[at]!)).toBe(true);
});

test('the declared operation is a request at the call that makes the handler, with no variables', () => {
  const c = h.fn('agent/start/index.ts:<module>').call('@acme/gateway.makeGateway().create');
  expect(c.contract).toBe('graphql:Mutation.staff');
  // no data goes there, so no route can come from it
  expect(c.request).toEqual([]);
  expect(c.response).toEqual([]);
});

test('a query operation without variables is a request at its declaration', () => {
  const made = h.fn('agent/me/index.ts:<module>').call('@acme/gateway.makeGateway().create');
  expect(made.contract).toBe('graphql:Query.me');
  expect(made.request).toEqual([]);
  const c = h.fn('start.ts:me').calls.find((x) => x.contract.startsWith('graphql:'));
  expect(c?.contract).toBe('graphql:Query.me');
  expect(c?.request).toEqual([]);
});

test('a handler that the code calls directly sends the same operation', () => {
  const fn = h.fn('start.ts:direct');
  const c = fn.calls.find((x) => x.contract.startsWith('graphql:'));
  expect(c?.contract).toBe('graphql:Mutation.staff');
  const part = c?.request.find((r) => r.endsWith('of graphql:StaffMutations.invite'));
  expect(part).toMatch(/^\d+ in args\.input of /);
  expect(fn.leads(fn.param(0), c!.args[Number(part!.split(' ')[0])]!)).toBe(true);
});

test('a client of another library without a row sends nothing', () => {
  const fn = h.fn('other.ts:other');
  expect(fn.calls.find((x) => x.contract.startsWith('graphql:'))).toBeUndefined();
  const made = h.fn('other/list/index.ts:<module>').calls.find((x) => x.contract.startsWith('graphql:'));
  expect(made).toBeUndefined();
});

test('a function with the name of a handler method, from another module, sends nothing', () => {
  const fn = h.fn('same.ts:same');
  expect(fn.calls.find((x) => x.contract.startsWith('graphql:'))).toBeUndefined();
});

// The package is there with its types. A handler is a function that has its own `call`, which is
// not the `call` of all functions: its first argument is the variables, not `this`. The rows are
// the same as without the types: the object of the method is argument 0, so the document is at
// `Arg(1)` at `create` and the variables at `Arg(1)` at `.call`, `Arg(0)` at the direct call.
const typed = facts(
  {
    ...GATEWAY,
    'node_modules/@acme/gateway/package.json': '{"name": "@acme/gateway", "main": "index.js", "types": "index.d.ts"}',
    'node_modules/@acme/gateway/index.d.ts': `export declare const browser: boolean;
export type Handler<I> = { (variables: I): Promise<unknown>; url: string; call: (variables: I) => Promise<unknown> };
export declare class Gateway {
  static create(init: { name: string; document: unknown; mapper: unknown }): Gateway;
  getHandler(url: string): Handler<{ payload: { email: string } }>;
}
export declare function makeGateway(options: { apiBaseUrl: string }): Pick<typeof Gateway, 'create'>;
`,
    'node_modules/@acme/gateway/index.js': `export const browser = false;
export class Gateway {
  constructor(init) { this.init = init; }
  static create(init) { return new Gateway(init); }
  getHandler(url) {
    const handler = (variables) => this.send(url, variables);
    handler.call = handler;
    return handler;
  }
}
export function makeGateway(options) { return Gateway; }
`,
  },
  {
    rows: {
      client: [
        { ...GATEWAY_ROW, callee: '@acme/gateway.Gateway.create' },
        { callee: '@acme/gateway.Gateway.create', sends: 'Return(0).<object#getHandler()>', document: 'Arg(1).<object#document>', variables: 'Arg(0)' },
        { callee: '@acme/gateway.Gateway.create', document: 'Arg(1).<object#document>' },
      ],
    },
  },
);

test('the same client with the types of its package', () => {
  const fn = typed.fn('start.ts:start');
  const c = fn.calls.find((x) => x.contract.startsWith('graphql:'));
  expect(c?.contract).toBe('graphql:Mutation.staff');
  const part = c?.request.find((r) => r.endsWith('of graphql:StaffMutations.invite'));
  expect(part).toMatch(/^\d+ in args\.input of /);
  expect(fn.leads(fn.param(0), c!.args[Number(part!.split(' ')[0])]!)).toBe(true);
});

test('the declared operation and the direct call, with the types of the package', () => {
  const made = typed.fn('agent/start/index.ts:<module>').call('@acme/gateway.Gateway.create');
  expect(made.contract).toBe('graphql:Mutation.staff');
  expect(made.request).toEqual([]);
  const fn = typed.fn('start.ts:direct');
  const c = fn.calls.find((x) => x.contract.startsWith('graphql:'));
  expect(c?.contract).toBe('graphql:Mutation.staff');
  const part = c?.request.find((r) => r.endsWith('of graphql:StaffMutations.invite'));
  expect(part).toMatch(/^\d+ in args\.input of /);
  expect(fn.leads(fn.param(0), c!.args[Number(part!.split(' ')[0])]!)).toBe(true);
});

// The file imports the class of the gateway itself, so the call of `create` has no object: the
// document is argument 0. A row for each place covers both ways to write it.
const DIRECT = {
  'src/api.ts': API,
  'schema.graphql': `
type Query { me: User client: Client }
type Mutation { staff: StaffMutations pulse: PulseMutations }
type User { id: ID email: String }
type Client { name: String cards(first: Int): [Card!]! limits: Limits }
type Card { id: ID }
type Limits { day: Int }
type StaffMutations { invite(input: In!): Start remove(input: In!): Start }
type PulseMutations { beat(input: In!): Start }
type Start { id: ID }
input In { email: String }
`,
  'src/endpoints/invite.ts': `import gql from 'graphql-tag';
import { Gateway } from '@acme/gateway';

export const $gateway = Gateway.create<'mutation', unknown>({
  name: 'Invite',
  document: import.meta.env.SSR && gql\`mutation Invite($input: In!) {
    staff { invite(input: $input) { id } remove(input: $input) { id } }
    pulse { beat(input: $input) { id } }
  }\`,
});
export const client = $gateway.getHandler('invite');
`,
  'src/endpoints/client.ts': `import gql from 'graphql-tag';
import { Gateway } from '@acme/gateway';

export const $gateway = Gateway.create({
  document: gql\`query Client { me { id email } client { name cards(first: 10) { id } limits { day } } }\`,
});
`,
};
const DECLARED = (callee: string) => [
  { callee, document: 'Arg(1).<object#document>' },
  { callee, document: 'Arg(0).<object#document>' },
];
const CLASS = {
  'node_modules/@acme/gateway/package.json': '{"name": "@acme/gateway", "main": "index.js", "types": "index.d.ts"}',
  'node_modules/@acme/gateway/index.d.ts': `export declare class Gateway<K = string, R = unknown> {
  static create<K, R>(init: { name?: string; document: unknown }): Gateway<K, R>;
  getHandler(url: string): { (variables: unknown): Promise<unknown>; call: (variables: unknown) => Promise<unknown> };
}
`,
};
const contractsIn = (p: ReturnType<typeof facts>, file: string): string[] =>
  p.fn(`${file}:<module>`).calls.map((c) => c.contract).filter((c) => c.startsWith('graphql:')).sort();

test.each([
  ['without the package', DIRECT],
  ['with the types of the package', { ...DIRECT, ...CLASS }],
])('a declared operation names each function that it runs, %s', (_, files) => {
  const p = facts(files, { rows: { client: DECLARED('@acme/gateway.Gateway.create') } });
  expect(contractsIn(p, 'endpoints/invite.ts')).toEqual([
    'graphql:Mutation.pulse', 'graphql:Mutation.staff',
    'graphql:PulseMutations.beat', 'graphql:StaffMutations.invite', 'graphql:StaffMutations.remove',
  ]);
  // `cards` has only a constant argument, `limits` gives an object; `id`, `email` and `name` are plain values
  expect(contractsIn(p, 'endpoints/client.ts')).toEqual([
    'graphql:Client.cards', 'graphql:Client.limits', 'graphql:Query.client', 'graphql:Query.me',
  ]);
  // no data goes to a declared operation
  for (const c of p.fn('endpoints/invite.ts:<module>').calls.filter((x) => x.contract.startsWith('graphql:'))) {
    expect(c.request).toEqual([]);
    expect(c.response).toEqual([]);
  }
});

test('without a schema a declared operation names only its root fields', () => {
  const { 'schema.graphql': _, ...files } = DIRECT;
  const p = facts(files, { rows: { client: DECLARED('@acme/gateway.Gateway.create') } });
  expect(contractsIn(p, 'endpoints/invite.ts')).toEqual(['graphql:Mutation.pulse', 'graphql:Mutation.staff']);
});
