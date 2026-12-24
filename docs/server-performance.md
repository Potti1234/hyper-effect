# Session admission and server linting

Each program maintains an index of sessions by ID. The visitor index keeps
a single page ID for a visitor with one page and switches to a map when a
second opens. It switches back when just one remains. At
the limit it scans only their entries to select the oldest page. Equal
timestamps retain insertion order. Cleanup drops empty maps, and a delayed
close cannot remove a newer registration from the index. The extra references
consume memory while sessions are live. This trades retained bookkeeping for
less temporary allocation per page open.

## Measure the admission decision

Run `node tools/perf/session-index.mjs` with Node 22.19 or newer. It checks
200 decisions per pass against the old implementation, half for new visitors
and half for visitors with 16 open pages. The table shows median milliseconds
over three passes after warmup on Windows, Node 26.12.1.

| Live pages | Previous full scan | Visitor index |
| ---: | ---: | ---: |
| 160 | 1.891 | 0.055 |
| 1,600 | 15.991 | 0.049 |
| 19,984 | 184.755 | 0.114 |

These are synthetic lookups. The benchmark excludes session creation,
snapshot writes, actual eviction and HTTP. The limits and cleanup schedule
are unchanged. Simultaneous opens can still race while building a session.

## Single-page visitors

Run `node --expose-gc tools/perf/session-memory.mjs` to measure the retained
heap of the indexes alone. Each sample starts with the same page objects
already allocated. Median of five samples after warmup, Windows Node 26.12.1,
20,000 live pages. These are heap deltas after explicit garbage collection,
excluding session contents and the rest of the server.

| Pages per visitor | Always using maps | Single ID for one page |
| ---: | ---: | ---: |
| 1 | 5,388 KiB | 1,796 KiB |
| 2 | 3,145 KiB | 3,149 KiB |
| 16 | 1,587 KiB | 1,587 KiB |

## Matching page aliases

The page server splits patterns at registration and groups them by segment
count. Each request splits its pathname once and returns the first matching
alias in declaration order. A Windows Node 26.12.1 microbenchmark cycling
through nine matching paths and one miss 10,000 times measured 141.5 ms
before and 37.5 ms after, using the median of three passes after warmup.
The comparison covers only matching and parameter decoding.

## Shared ESLint rules

`npm run lint` runs ESLint and the plugin's positive and negative examples.
The server preset reports three errors in source files.

- `hyper/no-discarded-effect` catches expression statements that drop known
  lazy Effect constructors and combinators, including imported aliases and
  explicit `void`. Return, compose or `yield*` the operation.
- `hyper/no-unchecked-json` rejects direct casts of `JSON.parse` results to
  types other than `unknown`. Decode the boundary with a schema or narrow it.
- `hyper/no-ambient-view-io` catches direct reads of the clock, randomness
  and fetch in view modules and named view or render functions. Pass those
  inputs through the model. A date built from a model timestamp is fine.

The checks inspect syntax and scope. They do not follow arbitrary wrappers,
data flow, indirect calls or every Effect-returning expression. Keep type
checking and runtime tests in CI.

## Use the same rules in another app

The plugin lives in `tools/eslint`. Bump its package version before distributing
a changed release. Run `npm pack ./tools/eslint --pack-destination ../hyper-tasks-basic/vendor`
here, then install the resulting archive as a dev dependency in Basic.
Commit the tarball and lockfile together so CI needs no sibling checkout.
Use the preset after configuring a TypeScript parser in ESLint's flat config.

```js
import { serverRules } from '@hyper-effect/eslint-plugin'

export default [
  // Existing TypeScript parser and application rules go here.
  {
    ...serverRules,
    files: ['src/app/**/*.ts', 'src/main.ts'],
    ignores: ['**/*.client.ts', '**/client/**'],
  },
]
```
