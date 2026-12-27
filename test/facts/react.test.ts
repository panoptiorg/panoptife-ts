// JSX, and the frameworks that call functions by the name of their file.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const f = facts({
  'package.json': '{"name": "shop", "dependencies": {"react": "19"}}',
  'src/api.ts': API,
  'src/view.tsx': `import { memo, useState, useEffect, useRef, createContext, useContext } from 'react';
import { Menu } from 'menus';
import { log, remote } from './api';
export function Html({ text }) { return <div dangerouslySetInnerHTML={{ __html: text }} />; }
export function Text({ text }) { return <p title={text}>{text}</p>; }
const Card = memo(function Card(props) { log(props.title); return <h1>{props.children}</h1>; });
export function Input(props) { return <input onChange={(e) => props.onPick(e.target.value)} />; }
export function App() { return <><Html text={remote()} /><Card title={remote()}>x</Card><Input onPick={(v) => log(v)} /></>; }
export function State() { const [text, set] = useState(''); useEffect(() => { log(text); }, [text]); return <b onClick={() => set(remote())} />; }
export function Ref() { const last = useRef(''); last.current = remote(); return <i onClick={() => log(last.current)} />; }
const Theme = createContext('');
export function Up() { return <Theme.Provider value={remote()}><Down /></Theme.Provider>; }
export function Down() { log(useContext(Theme)); return null; }
export function Outside() { return <Menu onSelect={(id: string) => log(id)} label="x" />; }
`,
  'src/old.tsx': `import React from 'react';
import { log, remote } from './api';
export class Old extends React.Component { state = { text: '' }; click = () => { this.setState({ text: remote() }); }; render() { log(this.state.text); return <b onClick={this.click}>{this.props.name}</b>; } }
`,
});

test('an element is a call of `jsx.<name>` with its props', () => {
  const c = f.fn('view.tsx:Text').call('jsx.p');
  expect(c.like).toBe('jsx.element');
  expect(f.fn('view.tsx:Text').parts('write')).toEqual(['title', 'children']);
});
test('`dangerouslySetInnerHTML` is a call with the text', () => {
  expect(f.reached('remote', 'innerHTML')).toEqual(['view.tsx:4']);
});
test('a component of the project is a call of its function, also in `memo`', () => {
  expect(f.fn('view.tsx:App').calls.flatMap((c) => c.targets)).toEqual(expect.arrayContaining(['src/view.tsx:Html', 'src/view.tsx:Card', 'src/view.tsx:Input']));
  expect(f.reached()).toContain('view.tsx:6');
});
test('a component of a library has its name and calls the functions that it gets', () => {
  const c = f.fn('view.tsx:Outside').call('menus.Menu');
  expect(c.like).toBe('jsx.component');
  expect(f.fn('view.tsx:Outside').calls).toHaveLength(2);
});
test('useState joins the value and the function that changes it', () => {
  expect(f.reached()).toContain('view.tsx:9');
});
test('useRef keeps the value for the next time', () => {
  expect(f.reached()).toContain('view.tsx:10');
});
test('a context gives its value to the components below', () => {
  expect(f.reached()).toContain('view.tsx:13');
});
test('a class component reads what `setState` puts into its state', () => {
  expect(f.reached()).toContain('old.tsx:3');
});

const next = facts({
  'package.json': '{"name": "shop", "dependencies": {"next": "15", "react": "19"}}',
  'src/api.ts': API,
  'app/orders/[id]/route.ts': `export async function GET(request: Request, { params }) { return new Response(params.id); }
export const POST = async (request: Request) => Response.json(await request.json());
`,
  'app/(shop)/orders/page.tsx': `export default function Page({ searchParams }) { return <p>{searchParams.q}</p>; }
`,
  'app/actions.ts': `'use server';
export async function save(name: string) { return name; }
`,
  'pages/api/users/[id].ts': `export default function handler(req, res) { res.send(req.query.id); }
`,
  'pages/index.tsx': `import { log, remote } from '../src/api';
export async function getServerSideProps({ query }) { return { props: { text: remote() } }; }
export default function Home({ text }) { log(text); return null; }
`,
  'middleware.ts': `export function middleware(request) { return request.url; }
`,
});

test('Next: route files, pages, actions and the middleware are entries', () => {
  expect(next.entries).toEqual([
    'app/(shop)/orders/page.tsx:Page page:/orders',
    'app/actions.ts:save action',
    'app/orders/[id]/route.ts:GET http:GET /orders/{}',
    'app/orders/[id]/route.ts:POST http:POST /orders/{}',
    'middleware.ts:middleware http',
    'pages/api/users/[id].ts:handler http:* /api/users/{}',
  ]);
});
test('Next: a page gets the props of `getServerSideProps`', () => {
  expect(next.reached()).toEqual(['index.tsx:3']);
});

const remix = facts({
  'package.json': '{"name": "shop", "dependencies": {"@remix-run/react": "2", "@remix-run/node": "2"}}',
  'src/api.ts': API,
  'app/routes/users.$id.tsx': `import { useLoaderData } from '@remix-run/react';
import { log, remote } from '../../src/api';
export async function loader({ params }) { return { text: remote() }; }
export async function action({ request }) { return null; }
export default function User() { const data = useLoaderData<typeof loader>(); log(data.text); return null; }
`,
});

test('Remix: the name of the file gives the address', () => {
  expect(remix.entries).toEqual(['app/routes/users.$id.tsx:action http:* /users/{}', 'app/routes/users.$id.tsx:loader http:GET /users/{}']);
});
test('Remix: `useLoaderData` gives what the loader of the file gives', () => {
  expect(remix.reached()).toEqual(['users.$id.tsx:5']);
});
