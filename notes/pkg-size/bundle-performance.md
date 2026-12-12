# Bundle performance

Computing Brotli only on request is the largest measured opportunity for large bundles. Across 18 successful queries, the median of the per-query medians fell from 346 ms to 203 ms when bypassing Brotli. The two largest bundles accounted for 7.7 seconds of the 9.9 seconds spent in Brotli across the summed medians. For small selections, installation can cost more than compression.

## Method

Measured 2026-12-13 at [the baseline compression loop](https://github.com/pkg-size/pkg-size/blob/2aee97e7486bdcef895448e8ebad6dc754076124/src/bundle/index.ts#L72-L80) with Node 26.15.0, pnpm 12.29.0 and Rolldown 1.5.0 on macOS arm64. Run `pnpm build` first. Time a fresh process through exit for each row, quoting each selector separately:

```sh
node dist/cli/index.mjs bundle 'react-dom@19.2.0/client{createRoot}' 'react@19.2.0{useState}' -p pnpm --json
```

Run the full matrix four times with the existing pnpm cache. The first pass is not a cold install. For the successful queries, run three more rounds with two adjacent invocations per query, reversing their order in the second round. In both invocations use a Node `--import` preload to time `gzipSync` and `brotliCompressSync` with `performance.now()`. In the bypass invocation replace `zlib.brotliCompressSync` with `() => Buffer.alloc(0)` before loading the CLI. Ignore the resulting zero `sizeBrotli`. All other JSON fields matched across all six runs per query.

## Warm-cache results

All columns are medians in milliseconds from the paired rounds. The first two columns include process startup, a fresh consumer install, bundling, compression and cleanup. The last two time compression inside the normal run. With only three pairs, small differences can reflect run-to-run variation. For example, bypassing Brotli appeared slower for Lucide despite removing work.

| Selectors | Normal | Bypass Brotli | gzip | Brotli |
| --- | ---: | ---: | ---: | ---: |
| `react@19.2.0` | 196 | 134 | 0.4 | 6.6 |
| `react-dom@19.2.0/client{createRoot}` `react@19.2.0{useState}` | 339 | 163 | 3.1 | 174.1 |
| `vue@3.5.22` | 308 | 190 | 2.1 | 106.9 |
| `svelte@5.39.6` | 232 | 198 | 0.6 | 22.2 |
| `lodash@4.17.21` | 238 | 174 | 1.3 | 56.3 |
| `lodash-es@4.17.21{debounce}` | 190 | 188 | 0.2 | 1.8 |
| `date-fns@4.1.0{format,parse}` | 352 | 336 | 0.6 | 28.9 |
| `date-fns@4.1.0` | 449 | 320 | 1.0 | 58.8 |
| `zod@4.1.12` | 423 | 177 | 2.6 | 222.8 |
| `axios@1.12.2` | 220 | 208 | 0.6 | 27.4 |
| `three@0.180.0` | 987 | 273 | 8.6 | 751.8 |
| `lucide-react@0.545.0{Search,Menu}` | 374 | 395 | 0.2 | 3.6 |
| `rxjs@7.8.2{map,filter}` | 243 | 244 | 0.3 | 5.4 |
| `typescript@5.9.3` | 4807 | 599 | 59.5 | 4016.2 |
| `prettier@3.6.2` | 216 | 149 | 1.3 | 60.9 |
| `webpack@5.101.3` | 4354 | 598 | 46.3 | 3711.5 |
| `rolldown@1.5.0` | 353 | 156 | 2.7 | 176.2 |
| `.` (local pkg-size) | 695 | 224 | 6.5 | 456.0 |

## Installation cost

For a separate spot check, resolve `node -p process.execPath` before setting `pnpm_config_store_dir` and `pnpm_config_cache_dir` to new directories per query. Invoke that executable directly twice with the normal preload. This excludes provisioning Node itself. Time the pnpm child from `spawn` to `close`.

| Query above | Empty store / repeat (ms) | Of which pnpm (ms) |
| --- | ---: | ---: |
| React | 354 / 133 | 263 / 57 |
| Vue | 783 / 285 | 574 / 74 |
| Lucide | 1268 / 337 | 1018 / 103 |

These are single pairs. Network conditions and transitive versions can change between runs. The Lucide selection emitted only 4,252 minified bytes, so output size alone is a poor predictor of first-run latency.

## Browser build failures

Two queries failed in all four baseline rounds. Neither failure should silently produce a smaller number:

- `vite@7.1.9`: Rolldown reached `require("./fsevents.node")` in `fsevents@2.3.3` on macOS and reported `UNLOADABLE_DEPENDENCY` with `stream did not contain valid UTF-8`. The native binary is not a Node built-in.
- `eslint@9.39.5`: `Cannot bundle for the browser: could not resolve "jiti".` The command `pnpm view eslint@9.39.5 peerDependenciesMeta --json` returned `"jiti": { "optional": true }`. An optional peer can still appear in the bundle graph.

Successful builds measure emitted files, not runtime compatibility. See [browser resolution and independent size checks](./measurement-inputs.md).
