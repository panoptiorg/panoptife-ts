<img src=".github/logo.svg" alt="panoptife-ts logo" width="126" height="126">

# panoptife-ts

**The TypeScript, JavaScript, Svelte and React frontend for [Panopticode][core]: turns a Node.js service or a web app into facts about its data flow.**

[![CI](https://github.com/panoptiorg/panoptife-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/panoptiorg/panoptife-ts/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

`pc-fe-ts` reads the code of a project and says where data from outside enters it,
how the data moves through its functions, and where it goes: a database, a page,
another service. It knows servers such as Express, Fastify and NestJS, apps of
SvelteKit, Next.js and React Router, and pages in Svelte and JSX. The
[panopticode][core] engine finds the routes in these facts and joins the project
with your other services, also with those in [Go][go]. Vue and Angular templates
are not read.

You need not start `pc-fe-ts` yourself. When it is installed,
`panopticode scan <folder>` uses it for each TypeScript or JavaScript project.
It has two commands that write facts:

| command | writes | for |
|---|---|---|
| [`pc-fe-ts facts`](docs/facts.md) | Flow IR | `panopticode scan` |
| [`pc-fe-ts build`](docs/cli.md#build) | CGF | `panopticode taint`, the older analysis |

Use `pc-fe-ts` 1.0.0 with engine 1.0.0. `taint` of 1.0.0 also reads the CGF that
older frontends wrote.

**Overview, diagrams and live examples: [panopti.org](https://panopti.org)**

## Install

You need Node.js 22 or later. Install the release tarball, after checking it
against `SHA256SUMS` from the same release:

<!-- x-release-please-start-version -->
```bash
base=https://github.com/panoptiorg/panoptife-ts/releases/download/v1.0.0
file=panoptiorg-panoptife-ts-1.0.0.tgz
curl -fLO $base/$file -O $base/SHA256SUMS
shasum -a 256 -c --ignore-missing SHA256SUMS
npm install -g ./$file
```
<!-- x-release-please-end -->

This puts `pc-fe-ts` on your `PATH`.

## Build from source

```bash
npm ci && npm run build
```

## Quickstart

`fixtures/webapp` is a small SvelteKit app with a search page. Its GraphQL
client stands in for an in-house gateway, so the adapter is named explicitly.
From a source checkout:

```bash
./bin/pc-fe-ts build fixtures/webapp --adapter bff-gateway --out out/webapp
```

To get findings, run the [engine][core] over this output together with the Go
services that the app calls. The engine repository has their facts in
`testdata/cgf`. This example needs `panopticode` on your `PATH`, `jq`, and an
engine checkout next to this one:

```console
$ panopticode taint --catalog ../panopticode/catalog.example.toml \
    --cgf out/webapp --cgf ../panopticode/testdata/cgf/federation --cgf ../panopticode/testdata/cgf/backend \
    > chains.json 2> taint.log
$ jq -r '.[] | select(.source_repo == "webapp") | [.sink_class, .source_fn,
    (.route.hops | map(select(.kind == "boundary").callee) | join(" -> "))] | @tsv' chains.json | column -t -s $'\t'
sqli           src/routes/search/+page.server.ts:load                      graphql:Query.searchByToken -> pb.Account/GetAccount
open_redirect  src/routes/search/+page.svelte:$script
sqli           src/routes/search/+page.svelte:$script                      graphql:Query.searchByToken -> pb.Account/GetAccount
xss            src/routes/search/+page.svelte:$script
sqli           src/service/gateway/endpoints/search/index.ts:searchClient  graphql:Query.searchByToken -> pb.Account/GetAccount
```

The `sqli` findings start in the app, cross a GraphQL field into a Go resolver
and then a gRPC call, and end at a SQL query. The `xss` and `open_redirect`
findings stay inside the app.

## Documentation

| | |
|---|---|
| [Facts for `scan`](docs/facts.md) | what `facts` reads, which packages it reads, where data comes in, requests, pages, limits |
| [CLI](docs/cli.md) | the commands and their flags, exit codes |
| [How `build` works](docs/how-it-works.md) | Svelte lowering, JSX and React, call resolution, endpoints and routes, the GraphQL join, HTTP client calls, known gaps |
| [Limits of `build`](docs/limits.md) | what it does not see, and where it reports too much |
| [Merge-request mode of `build`](docs/cli.md#merge-request-mode) | `--mode mr --base <sha> --head <sha>` writes `manifest.json` naming what an MR touches |
| [Adapters](adapters/README.md) | the shipped adapters for `build`, and how to write one for your GraphQL client |
| [fixtures/webapp](https://github.com/panoptiorg/panoptife-ts/tree/main/fixtures/webapp) | the example app used above |
| [fixtures/reactapp](https://github.com/panoptiorg/panoptife-ts/tree/main/fixtures/reactapp), [fixtures/nextapp](https://github.com/panoptiorg/panoptife-ts/tree/main/fixtures/nextapp) | a React single-page app and a Next.js app |

## Contributions
Are welcome; see
[CONTRIBUTING.md](https://github.com/panoptiorg/panoptife-ts/blob/main/CONTRIBUTING.md). Licensed under [Apache-2.0](LICENSE).

## Part of Panopticode

| | |
|---|---|
| [panopticode][core] | the engine: joins CGF from many repositories and finds taint flows |
| [panoptife-go][go] | Go frontend |
| **panoptife-ts** | TypeScript, Svelte and React frontend (this repository) |

[core]: https://github.com/panoptiorg/panopticode
[go]: https://github.com/panoptiorg/panoptife-go
