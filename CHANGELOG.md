# Changelog

## [1.1.0](https://github.com/panoptiorg/panoptife-ts/compare/v1.0.0...v1.1.0) (2026-12-30)


### Features

* read nested GraphQL fields, and clients that a chain of calls makes ([#14](https://github.com/panoptiorg/panoptife-ts/issues/14)) ([d8e0959](https://github.com/panoptiorg/panoptife-ts/commit/d8e0959fb2d678ac27f03c43ddac642140201c33))

## [1.0.0](https://github.com/panoptiorg/panoptife-ts/compare/v0.5.0...v1.0.0) (2026-12-27)


### Features

* connect the pages of SvelteKit, Next.js and React Router with the functions that load their data ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* print the facts of a folder with `pc-fe-ts flowir-dump` ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* read small packages without rules like code of the project ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* treat the handlers of Express, Fastify, Koa, NestJS, Hapi and other servers as starts ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* write Flow IR for `panopticode scan` ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* write the address of HTTP requests, GraphQL fields and Kafka topics ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))


### Bug Fixes

* find `x.tsx`, `x.mts` and `x.cts` for an import of `./x.js` ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))
* know the import names that `vite.config` and files next to it set ([958a3db](https://github.com/panoptiorg/panoptife-ts/commit/958a3db2697a358cb940c79b3baf8fde4abc43d9))

## [0.5.0](https://github.com/panoptiorg/panoptife-ts/compare/v0.4.0...v0.5.0) (2026-11-06)


### Features

* gateway endpoint roots, SvelteKit page rule, null-prototype tables ([#10](https://github.com/panoptiorg/panoptife-ts/issues/10)) ([640ed70](https://github.com/panoptiorg/panoptife-ts/commit/640ed704f48179ecc353d0265e242633d67d5448))

## [0.4.0](https://github.com/panoptiorg/panoptife-ts/compare/v0.3.0...v0.4.0) (2026-10-24)


### Features

* MR mode writes manifest.json for impact ([#8](https://github.com/panoptiorg/panoptife-ts/issues/8)) ([c803b15](https://github.com/panoptiorg/panoptife-ts/commit/c803b15192b4a3b55eb024c27389892dc691c6e6))

## [0.3.0](https://github.com/panoptiorg/panoptife-ts/compare/v0.2.0...v0.3.0) (2026-10-14)


### Features

* --adapter accepts a path to a .toml file, so a custom adapter can live in your own repository ([cc5346a](https://github.com/panoptiorg/panoptife-ts/commit/cc5346aad9747b2df39fa20fbaeeec494b6b9148))
* --version ([cc5346a](https://github.com/panoptiorg/panoptife-ts/commit/cc5346aad9747b2df39fa20fbaeeec494b6b9148))


### Bug Fixes

* a missing repo, a file or a repo with no source files is an error instead of an empty CGF ([cc5346a](https://github.com/panoptiorg/panoptife-ts/commit/cc5346aad9747b2df39fa20fbaeeec494b6b9148))
* an unknown adapter lists the shipped adapters; no stack trace for user errors ([cc5346a](https://github.com/panoptiorg/panoptife-ts/commit/cc5346aad9747b2df39fa20fbaeeec494b6b9148))
* name an unknown flag (with a suggestion) or a missing option, exit 2; full usage only for --help ([cc5346a](https://github.com/panoptiorg/panoptife-ts/commit/cc5346aad9747b2df39fa20fbaeeec494b6b9148))

## [0.2.0](https://github.com/panoptiorg/panoptife-ts/compare/v0.1.1...v0.2.0) (2026-10-08)


### Features

* React and Next.js support, HTTP routes and client calls ([#4](https://github.com/panoptiorg/panoptife-ts/issues/4)) ([11379c3](https://github.com/panoptiorg/panoptife-ts/commit/11379c39c894b3466c2bd72c9f9cea12d0e1cf9e))

## [0.1.1](https://github.com/panoptiorg/panoptife-ts/compare/v0.1.0...v0.1.1) (2026-10-07)


### Bug Fixes

* detect SvelteKit endpoints by route file and export ([#2](https://github.com/panoptiorg/panoptife-ts/issues/2)) ([189d6e7](https://github.com/panoptiorg/panoptife-ts/commit/189d6e7b8814278e6ee90ced001e5eb70db3bc03))
* keep #private, quoted and numeric class method names ([189d6e7](https://github.com/panoptiorg/panoptife-ts/commit/189d6e7b8814278e6ee90ced001e5eb70db3bc03))

## 0.1.0 (2026-10-04)


### Features

* initial release ([b9e4a3e](https://github.com/panoptiorg/panoptife-ts/commit/b9e4a3e8b605bcc00afe5168e31bd79be66005d5))
