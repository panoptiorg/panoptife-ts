# Facts for `panopticode scan`

```text
pc-fe-ts facts <folder> --out <folder> [--leave-out <regex>] [--rows <file>]
```

`facts` reads one project and writes
[Flow IR](https://github.com/panoptiorg/panopticode/blob/main/docs/flow-ir.md):
the steps of the data in each function, in their order, with the calls, the
objects and the checks. This is the input of `panopticode scan`, and `scan`
starts this command by itself. Run it yourself when you want to look at the
facts, or when you build a tool on them.

| | |
|---|---|
| `<folder>` | The project. For a repository with several packages, give its root. |
| `--out <folder>` | Where the facts go: one `.pb` file for each folder with code. |
| `--leave-out <regex>` | Files with a path that matches are not read, and installed packages with a name that matches. The command says which packages these are. |
| `--rows <file>` | What the rules of the engine say to the frontend, see [Rows](#rows). |

```sh
pc-fe-ts facts ./shop --out /tmp/shop-facts
pc-fe-ts flowir-dump /tmp/shop-facts    # the facts as text
```

No code of the project or of its packages runs. The command installs nothing and
does not use the network.

## Files

`facts` reads each `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`
and `.svelte` file below the folder. It leaves out:

- the folders `node_modules`, `bower_components`, `dist`, `build`, `out`,
  `coverage`, `storybook-static` and `vendor`, and each folder with a name that
  starts with a dot;
- tests: the folders `test`, `tests`, `e2e`, `cypress`, `playwright`,
  `__tests__`, `__mocks__` and `__fixtures__`, and files such as `a.test.ts`,
  `a.spec.ts`, `a.stories.tsx`, `a.story.tsx`, `a.cy.ts` and `a.e2e.ts`;
- files with types only (`.d.ts`) and small copies (`.min.js`), and each file with a line of more than 20,000
  characters.

A TypeScript or JavaScript file with a syntax error is read as far as possible. A
Svelte file with a syntax error is not read. The command names both on standard
error: `src/a.ts:4:7: syntax error: …`.

A repository can have several packages. A package that is linked into
`node_modules` from the same git repository is source code too, also when its
folder is not below the folder that you give. The frontend reads the files that
the imports reach, and it reads `src` before `dist`.

## Packages

Install the packages of the project first. `npm ci --ignore-scripts` is enough.
The types of a package give the names of its functions, for example
`pg.Pool.query`, and the rules of the engine use these names. Without the types,
the frontend takes the name from the import. After
`const pool = new Pool()` it still knows what `pool.query` is. It does not know it
when the pool comes out of a function that has no types.

What a call into a package does with the data comes from one of these places:

1. **A rule** of the engine, built in or your own. Your own rule always counts.
2. **A model** in [`models/`](../models): a small program that keeps the data
   and calls the functions like the library does. There are models for React,
   Redux, Zustand, Jotai, Immer, TanStack Query, SWR, RxJS, Vue, `svelte`,
   `svelte/store`, the `sequence` of SvelteKit, cheerio and `async`.
3. **The code of the package**, when no rule and no model describes it. The
   frontend reads the JavaScript of the package like a part of the project. So
   the client or the logger that your company has in a package of its own needs
   no rules.

### Which packages are read

The frontend reads the code of an installed package when all of this is true:

- No built-in rule and no model describes the package.
- A file of the project imports it. An import in a config file, such as
  `vite.config.ts`, does not count.
- Or a package that is read imports it, both have the same scope, such as
  `@acme/`, and the project itself imports a package of this scope. A package
  without a scope never brings another package.

It reads the file that the `package.json` names for the import, and the files
that this one reaches by relative imports. In `exports` it takes the first of the
conditions `svelte`, `import`, `module`, `node`, `default` and `require`. Without
`exports` it takes `svelte`, `module` or `main`.

These limits keep the time and the memory small:

- A package with more than 600,000 characters is not read. The files that the
  entry does not reach do not count.
- All packages together have at most 5,000,000 characters. A package that is too
  large for the rest is not read.
- A file that a build made small is left out. In such a file, more than a quarter
  of the text is in lines with more than 500 characters. Or it has 30 parameters
  or more, and more than 70 % of them have names of one or two letters. When this
  is the entry of the package, the package is not read.

A call into a package that is not read is a call of an unknown function: the
engine follows the data through it and marks the step as a guess.

## Where data comes in

A server library calls the functions that the project gives to it, for example
`app.get('/notes', handler)`. The [rows](#rows) of the engine's rules name these
libraries. Some frameworks find a function by the name of its file. The frontend
knows these itself:

| framework | functions |
|---|---|
| SvelteKit | `GET`, `POST`, the others and `fallback` of `+server`; `load` and `actions` of `+page.server` and `+layout.server`; `load` of `+page` and `+layout`; `handle`, `handleError` and `handleFetch` of the hooks |
| Next.js | the functions of `route` files, the pages and `generateMetadata` in `app/`; `pages/api/`; `getServerSideProps`; `middleware` and `proxy` |
| Remix, React Router | `loader`, `action`, `clientLoader` and `clientAction` in `app/` |
| Astro | `GET`, `POST`, `ALL` and the others in `src/pages/` |
| Nuxt, Nitro, h3 | the default export of the files in `server/api/` and `server/routes/` |
| AWS Lambda | `handler`, when the project has the types of Lambda, a `serverless.yml` or a SAM template |
| workers | `fetch` of the default export |
| React, Next.js | each function with `'use server'` |

The address of a handler is in the facts as `http:GET /notes/{}`, with `{}` for
each parameter and `{*}` for the rest of a path. When the program hangs a router
under a path, as in `app.use('/v1', notes)`, the path is a part of the address.

A function that runs before a handler gets the same objects as the handler:
`app.use(authenticate)`, a hook, or a function in front of the handler in the same
call. So a value that it leaves in `req.user` reaches the handler.

## Requests to other programs

The rows say which library functions send a request. The frontend writes the
method, the host and the path of the address, and where the data is in the
request: the path, the query, the headers or the body. A part of the address that
the code does not say is `{}`. So the engine can join the call with the handler in
another project.

- **Setting:** if the host is the value of a setting, the facts have its name, for
  example `{ORDERS_URL}`. The engine uses it only to guess the service.
- **GraphQL:** the frontend reads the document of the call. The facts have the type
  and the name of each root field, for example `Mutation.createUser`, and the
  variables that each argument uses. A field of a nested type that has arguments,
  for example `staff { start(input: $payload) { … } }`, is there too, as
  `StaffMutations.start`: the schema of the repository (`schema.graphql`,
  or the file that `.graphqlrc.yml` names) says the parent type of each nested
  field. Without the schema, only the root fields are there: the frontend never
  guesses the name of a type.
- **Kafka:** the facts have the topic, for messages that the code sends and for
  functions that get messages.
- **Own functions:** if a function of the project sends the request and gets the
  method or the path from its caller, the request belongs to the call in the caller.

A client that a chain of calls makes needs rows with `sends`. A row is at the
call that has the document, and `sends` says which method of its result sends:

```ts
import { makeGateway } from "@acme/gateway";

// shared/api/core/client.ts
export const Gateway = makeGateway({ apiBaseUrl: "…" });
// shared/api/endpoints/agent/start/index.ts
export const $gateway = Gateway.create({ name: "StaffInvite", document: !browser && gql`…` });
export const client = $gateway.getHandler("agent/start");
// in a store
const response = await client.call({ payload: { email } });
// or direct
const response = await client({ payload: { email } });
```

```toml
[[client]]
callee = "@acme/gateway.makeGateway().create"
sends = "Return(0).<object#getHandler()>.<object#call>"
document = "Arg(1).<object#document>"
variables = "Arg(1)"

[[client]]
callee = "@acme/gateway.makeGateway().create"
sends = "Return(0).<object#getHandler()>"
document = "Arg(1).<object#document>"
variables = "Arg(0)"
```

The document is at the call of `create`, the variables at the call of the
handler. The object of a method is argument 0, so both documents are at
`Arg(1)`; the variables are at `Arg(1)` when the code calls `handler.call(…)`,
and at `Arg(0)` when the code calls the handler itself, `handler(…)`. The
frontend follows the handler back to the call that made it, and matches the
methods in `sends` with the ones the code goes through. A service can call its
handlers in both ways: the two rows can share one `callee`.

One more row without `sends` says that the operation is there before any call
sends it: the facts then hold a request with the contract of the document at the
call of `create` itself. It has no variables and no parts: no data goes there,
so no route can come from it. An operation without variables, for example a
query, needs no sending row at all:

```toml
[[client]]
callee = "@acme/gateway.makeGateway().create"
document = "Arg(1).<object#document>"
```

If a file imports the class itself and calls `Gateway.create({ document })`, the
call has no object, and the document is at `Arg(0)`. Write one more row for it.

One operation can run several functions of other services. The first one is at the
call itself. Each further one is one more call at the same place, with no
arguments and no result: each root field, and each nested field that has arguments
or gives an object. A list of the calls thus names every function that the
operation runs.

A handler of another library, or a function of the project with the same name,
gets nothing: without a row at the call that made it, the frontend follows no
chain.

A maker that the project wraps, `export const Gateway = setup();` where `setup`
returns `{ create: (init) => _Gateway.create({ options, ...init }) }`, is not
covered: the call `Gateway.create(…)` has no name that a row can key on, and the
document behind `...init` needs the values of the call that the code makes
outside. Say the row at the call of the library itself, when the wrapper passes
the document on its own argument.

## Pages

Svelte files and JSX become the same facts:

| in the page | in the facts |
|---|---|
| an element, `<a href={url}>` | a call `jsx.a` with one object, `{ href: url }` |
| `{@html text}`, `dangerouslySetInnerHTML` | a call `jsx.innerHTML(text)` |
| a component of the project | a call of its function with the props. `bind:value` writes back into the variable |
| a component of a library | a call with the name of the component in the library, for example `@acme/ui.Button` |
| `onclick={save}` | a call of `save` with the event, that can happen or not |

Text in a page (`{name}`) is safe, so it is no end of a route.

The frontend connects a page with the functions that load its data:

- **SvelteKit**: `data` is what the `load` functions of the page and of its
  layouts give, `form` is what its actions give, and `event.locals` is what
  `handle` in the hooks put there. `page.data` of `$app/state` and `$page.data`
  of `$app/stores` have the data of all pages.
- **Next.js**: the props of a page in `pages/` come from its `getServerSideProps`
  or `getStaticProps`.
- **Remix, React Router**: `useLoaderData()` and `useActionData()` give what
  `loader` and `action` of the same file give.

## Rows

Some rows of the [rule files](https://github.com/panoptiorg/panopticode/blob/main/docs/rules.md#a-library-calls-my-function)
are for the frontend and not for the engine. `scan` gives them to `facts` as a
JSON file:

| key | what the rows say |
|---|---|
| `entry` | a library calls this function of the project, with data from outside. With `before`, it calls the function before the handlers |
| `message` | the parts of an object of a library that are data from outside |
| `parameter` | the same for a parameter with a decorator |
| `mount` | a call puts a path in front of the addresses of a router |
| `client` | a library function sends a request, or makes an object that sends requests |
| `answer` | the part of an object or of a result that is the answer of a handler |
| `is` | the type of an object when the types of the library are not installed |
| `packages` | the packages with built-in rules: their code is not read |
| `functions` | the functions with rules of your own |

Without `--rows`, only the frameworks of [the table above](#where-data-comes-in)
give starts.

## Limits

- Vue and Angular templates are not read. The script of a Vue project in `.ts`
  and `.js` files is.
- The name of a method is not known when its object has the type `any` and comes
  from outside of the function.
- Code that makes its functions or its fields at run time is not seen: `Proxy`,
  `eval`, `new Function`, a method with a name that the program calculates.
- A decorator of the project that replaces a method is not followed.
- In SvelteKit, a layout group that starts new with `+page@` or `+layout@` still
  gets the data of all layouts above it.
- A change of `url.searchParams` in another function than the one that has `url` is
  not seen in `url.href` and in `url.search`. `url.toString()` has it.
- A function that makes objects with `new` and has its methods in `prototype` is no
  class: the methods of its objects are not known.
- A linked package from another repository is not read. Its functions are unknown
  functions.
