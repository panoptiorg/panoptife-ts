# Limits of `pc-fe-ts build`

This page tells what `build` does not see for `panopticode taint`, and where it
reports more than is true. Most of these limits do not exist for
`panopticode scan`: see [facts.md](facts.md#limits). The engine has limits of its
own. See its
[limitations](https://github.com/panoptiorg/panopticode/blob/main/docs/limitations.md).

## What is not read

- The frontend reads `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs` and `.svelte`
  files only. It does not read `.mts`, `.cts`, Vue or Angular templates.
- It does not read test files, `.d.ts` files, `node_modules`, build output or
  dot-directories
  ([loading the repository](how-it-works.md#loading-the-repository)). If the
  repository has a `src/` directory, only `src/` is read (in a Next.js
  repository, also `app/` and `pages/`).

## Server frameworks and modules

- The frontend makes HTTP routes only for SvelteKit and Next.js files, and for
  adapter `route` templates. It does not see routes that code registers, for
  example `app.get('/u/:id', handler)` in Express. The parameters of such a
  handler are not marked untrusted.
- A module that code loads with `require` does not give its name to calls.
  After `const { exec } = require('child_process')`, the call is named `exec`,
  not `child_process.exec`. A catalog rule that names the module does not match
  it.

## GraphQL, flow, libraries and components

- A GraphQL field below the root that takes no arguments produces no call
  site, so nothing links it to its resolver. Root fields are always joined.
- The join needs the repository's `schema.graphql` snapshot to use the same
  type names as the server. A stale snapshot loses the link without an error:
  a renamed type gives a key the server never computes, and a nested field
  missing from the snapshot is skipped with a `graphql-warn` that shows only in
  the `warnings=` count and in `--json-stats`. With no schema, only root fields
  are joined.
- React: the props object is one value, so one tainted prop taints every prop
  a component reads. A setter passed down as a prop (`<Input onChange={setQ}/>`)
  or as a callback (`.then(setUser)`) is not followed (the same gap as
  `onChange?.(v)` below). Context (`createContext`/`useContext`) and stores
  (Redux, Zustand) are not modelled, so taint does not cross them. Class
  components are not resolved (`<Legacy/>` stays an opaque call), nor are a
  wrapper of a wrapper (`memo(forwardRef(…))`) and a component declared inside
  another one. `lazy(() => import('./X'))` also leaves a call into `X` in the
  file's top-level code. React Router and other client-side route tables are
  not endpoints.
- Next.js: `layout.*`, `generateMetadata`, `getServerSideProps`,
  `middleware.ts`/`proxy.ts` and an inline action
  (`action={async () => { 'use server'; … }}`) are not modelled. A verb
  exported as a wrapper call (`export const GET = withAuth(handler)`) gets no
  route, and a renamed export of a `'use server'` module is no action. An
  optional catch-all (`[[...slug]]`) gives one route, `{*}`.
- HTTP clients: only `fetch`, axios, ky and ofetch are recognised (not
  superagent, SWR keys or RTK Query endpoints), a URL built by a helper in
  another file is `{}`, and a SvelteKit `load({ fetch })` parameter is not the
  global `fetch`.
- Flow inside a function is flow-insensitive and not field-sensitive: taint on
  any part of an object taints all of it, and a variable anywhere in a nested
  GraphQL input object taints the whole argument
  ([flow extraction](how-it-works.md#flow-extraction)).
- A callback reached through a function parameter (`onChange?.(v)`) is not
  resolved; the call stays opaque.
- `import(expr)` with a computed specifier stays opaque (`<dynamic>`).
- Without the target's `node_modules`, calls that need a library's types to
  resolve, such as calls through a generic factory, stay unresolved, and type
  anchors see only aliases declared in the repository
  ([call resolution](how-it-works.md#the-typescript-program-and-call-resolution)).
- Only methods and constructors with a body in a named top-level class
  declaration become functions. Arrow-function properties, accessors and other property
  initialisers produce no code, and calls to them stay opaque.
- A `kit.alias` entry whose value is not a string literal is not seen; imports
  through it stay opaque unless `tsconfig.json` declares the same alias.
- In components, props passed to children, `{#each}` bindings and slots are not
  modelled, `bind:` is lowered only for a dotted path, and a file that fails to
  parse contributes no code ([Svelte lowering](how-it-works.md#svelte-lowering)).
- A universal `load` in `+page.ts` or `+layout.ts` is not an endpoint, so its
  parameter is not marked untrusted ([endpoints](how-it-works.md#endpoints-and-routes)).
