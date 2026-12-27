// Svelte components and the pages of SvelteKit.
import { expect, test } from 'vitest';
import { API, facts } from './project.js';

const PAGES = '{"name": "shop", "devDependencies": {"@sveltejs/kit": "2", "svelte": "5"}}';
const IMPORT = "import { log, remote } from '$lib/api';";

const f = facts({
  'package.json': PAGES,
  'src/lib/api.ts': API,
  'src/lib/Card.svelte': `<script lang="ts">
  ${IMPORT}
  let { title, onpick }: { title: string; onpick: (text: string) => void } = $props();
  let text = $state('');
  let loud = $derived(text + '!');
  $effect(() => { log(loud); });
</script>
<h1>{title}</h1>
{@html title}
<input bind:value={text} />
<button onclick={() => onpick(text)}>ok</button>
`,
  'src/lib/Old.svelte': `<script lang="ts">
  ${IMPORT}
  export let name = '';
  let big = '';
  $: big = name + '!';
</script>
<p on:click={() => log(big)}>{name}</p>
`,
  'src/lib/Use.svelte': `<script lang="ts">
  import Card from './Card.svelte';
  import Old from './Old.svelte';
  ${IMPORT}
  async function load() { return remote(); }
</script>
<Card title={remote()} onpick={(text) => log(text)} />
<Old name={remote()} />
{#each [remote()] as one, i (i)}
  {@const two = one}
  {@html two}
{/each}
{#await load() then text}
  {@html text}
{/await}
`,
  'src/lib/Quiet.svelte': `<script lang="ts">
  let { text } = $props();
</script>
<p>{text}</p>
`,
  'src/lib/state.svelte.ts': `import { log, remote } from './api';
class Box { text = $state(''); loud = $derived(this.text + '!'); }
export const box = new Box();
export function fill() { box.text = remote(); }
export function show() { log(box.loud); }
`,
  'src/lib/stores.ts': `import { writable } from 'svelte/store';
export const name = writable('');
`,
  'src/lib/Store.svelte': `<script lang="ts">
  import { name } from './stores';
  ${IMPORT}
  function fill() { $name = remote(); }
</script>
<button onclick={fill}>{$name}</button>
<i onclick={() => log($name)}></i>
`,
  'src/routes/+layout.server.ts': `import { remote } from '$lib/api';
export const load = async () => ({ plan: remote() });
`,
  'src/routes/users/[id]/+page.server.ts': `import { log, remote } from '$lib/api';
export const load = async ({ params, parent }) => { log((await parent()).plan); return { user: remote(), id: params.id }; };
export const actions = { save: async ({ request }) => ({ done: remote() }) };
`,
  'src/routes/users/[id]/+page.svelte': `<script lang="ts">
  import { page } from '$app/stores';
  ${IMPORT}
  let { data, form } = $props();
  const user = data.user;
  log(user);
  log(data.plan);
  log(form.done);
  log($page.data.user);
</script>
`,
  'src/routes/api/[...rest]/+server.ts': `export const GET = async ({ url }) => new Response(url.search);
export const fallback = async () => new Response('');
`,
  'src/hooks.server.ts': `import { remote } from '$lib/api';
export const handle = async ({ event, resolve }) => { event.locals.token = remote(); return resolve(event); };
`,
});

test('a component is a function of its file', () => {
  expect(f.names).toEqual(expect.arrayContaining(['src/lib/Card.svelte:Card', 'src/lib/Old.svelte:Old']));
});
test('a place in a component is a place in the `.svelte` file', () => {
  expect(f.fn('Card.svelte:Card').calls.find((c) => c.name === 'jsx.innerHTML')!.line).toBe(9);
});
test('`{@html}` is a call with the text', () => {
  expect(f.reached('remote', 'innerHTML')).toEqual(['Card.svelte:9', 'Use.svelte:11', 'Use.svelte:14']);
});
test('`{text}` is no call: Svelte makes it safe', () => {
  expect(f.fn('Quiet.svelte:Quiet').callees).not.toContain('jsx.innerHTML');
});
test('the props of a component come from the place that shows it', () => {
  const show = f.fn('Use.svelte:Use').calls.find((c) => c.targets.includes('src/lib/Card.svelte:Card'));
  expect(show).toBeDefined();
});
test('`export let` is a prop, and `$:` runs again', () => {
  expect(f.reached()).toContain('Old.svelte:7');
});
test('$state and $derived in a class are fields', () => {
  expect(f.reached()).toContain('state.svelte.ts:5');
});
test('`$name` reads and writes the store', () => {
  expect(f.reached()).toContain('Store.svelte:7');
});
test('an element calls the functions of its events', () => {
  expect(f.fn('Card.svelte:Card').calls.map((c) => c.like)).toContain('jsx.element');
});
test('`bind:value` puts the text of the element into the variable', () => {
  const card = f.fn('Card.svelte:Card');
  expect(card.parts('read')).toContain('value');
});
test('a page gets what `load` gives, also of the layout above', () => {
  expect(f.reached()).toEqual(expect.arrayContaining(['+page.svelte:6', '+page.svelte:7']));
});
test('`form` is what the actions give', () => {
  expect(f.reached()).toContain('+page.svelte:8');
});
test('`$page.data` is the data of the page', () => {
  expect(f.reached()).toContain('+page.svelte:9');
});
test('`parent()` gives the data of the layout', () => {
  expect(f.reached()).toContain('+page.server.ts:2');
});
test('the names of the folders give the addresses', () => {
  expect(f.entries.filter((e) => e.includes('http:'))).toEqual([
    'src/routes/+layout.server.ts:load http:GET /users/{}/__data.json',
    'src/routes/api/[...rest]/+server.ts:GET http:GET /api/{*}',
    'src/routes/api/[...rest]/+server.ts:fallback http:* /api/{*}',
    'src/routes/users/[id]/+page.server.ts:actions.save http:POST /users/{}',
    'src/routes/users/[id]/+page.server.ts:load http:GET /users/{}/__data.json',
  ]);
});
