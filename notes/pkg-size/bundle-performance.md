# Bundle performance

Computing Brotli only on request is the largest measured opportunity for large bundles. Across 18 successful queries, the median of the per-query medians fell from 346 ms to 203 ms when bypassing Brotli. The two largest bundles accounted for 7.7 seconds of the 9.9 seconds spent in Brotli across the summed medians. For small selections, installation can cost more than compression.

## Module diagnostics

`bundle --json` and `getBundleSize()` collect module data from the measured build. [The collector](../../src/bundle/modules.ts) reads file metadata for retained package modules only, with at most 32 concurrent requests. Text, picker and Markdown measurements skip it.

On 2026-12-13 with Rolldown 1.5.0, a virtual `consumer.mjs` re-exporting `a` from `foo` (`export const a = "あ"; export const b = 2;`) produced `// foo\nconst a = "あ";\n` for `foo` with both `minify: true` and `false`. `renderedLength` was 22, but the string occupied 24 UTF-8 bytes. The [API test](../../tests/specs/api.ts) checks the 17 bytes after removing the path heading. Revisit attribution if Rolldown exposes final per-module output bytes.

Compared [the previous build](https://github.com/pkg-size/pkg-size/commit/a9426dcd701c90c2b9365f2ba043aabdc09152a3) with diagnostics on macOS arm64, Node 26.15.0 and pnpm 12.29.0. Run `/usr/bin/time -l node dist/cli/index.mjs bundle '<selector>' -p pnpm --json` in a fresh process. After one warm-up pair, alternate order for nine pairs. Values are medians before and after, including serialization and stdout capture. Parsed results matched after removing `modules`.

| Selector | Modules | Wall time (ms) | Peak RSS (MiB) | JSON bytes |
| --- | ---: | ---: | ---: | ---: |
| `react@19.2.0` | 2 | 142 → 145 | 87.2 → 87.5 | 68 → 1,555 |
| `date-fns@4.1.0{format,parse}` | 81 | 159 → 176 | 111.3 → 113.0 | 79 → 10,796 |
| `date-fns@4.1.0/locale` | 539 | 169 → 174 | 136.6 → 141.6 | 612 → 65,764 |
| `lucide-react@0.545.0` | 1,645 | 213 → 226 | 182.4 → 190.6 | 92,544 → 428,451 |

The largest consistent cost was output volume. Timing was noisy: paired differences for `format,parse` ranged from -132 to +147 ms. A separate seven-pair run without `-p pnpm` measured 830 → 940 ms for Lucide. In four isolated builds of Lucide's ESM entry with React external, enumerating 1,643 modules, reading code and export names, sorting names, getting file sizes and serializing the diagnostic tuples took about 12 to 22 ms. The full 110 ms difference cannot be attributed to those operations alone.

## Interactive export discovery

Load only the requested entry at startup. On 2026-12-13 (macOS arm64, Node 26.15.0, Rolldown 1.5.0), `node dist/cli/index.mjs bundle date-fns@4.1.0 -i` showed `741 entry points` and `250 exports` at the root. Discovering every section up front would require another 740 entry queries. The [picker](../../src/cli/ui/bundle-picker/index.ts) loads each section on demand, so a filter can match unopened subpaths by name but cannot search inside them yet.

In a terminal, select `add`, expand `./locale`, filter with `/ja`, and select `ja`. Resizing from 125 to 36 columns kept `ja` focused. The summary showed `7.6 kB minified, 2.7 kB gzip`, consistent with `"size":7639,"sizeGzip":2724` from `node dist/cli/index.mjs bundle 'date-fns@4.1.0{add}' 'date-fns/locale{ja}' --json`. The [picker tests](../../tests/specs/bundle-picker.ts) also cover rapid toggles: clearing the last selection completes synchronously, so a second toggle in the same input chunk must be able to start a new build immediately.

Minification changes the consumer build, so the picker reuses the installation and discovered exports. In the same terminal command, selecting `add` and pressing `m` twice changed the total from `760 B` to `9.5 kB` and back. The [driver test](../../tests/specs/bundle-picker.ts) changes mode during an active build and immediately quits to verify that the final summary uses the new mode.

The picker keeps the last completed total visible while rebuilding. A change next to `minified` looked like the effect of minification, even though it compared two selections. Rapid input can also skip intermediate builds, so the difference between completed builds need not represent the last export toggled.

Compare both sides of a heading with the same [consumer build](../../src/bundle/index.ts). On 2026-12-13 (same environment), `node dist/cli/index.mjs bundle react@19.2.0 --json` reported `"exports":["default"],"size":7822`, but `node dist/cli/index.mjs bundle 'react@19.2.0{default}' --json` reported `"exports":["default"],"size":8346`. Reusing the discovery build would make selecting every export look larger than the full selection. The [picker](../../src/cli/ui/bundle-picker/index.ts) measures visible, loaded headings without compression and reuses the combined result when only one subpath is selected.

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

## Gzip default

On 2026-12-13, three more rounds with the compiled CLI and the timing preload (no bypass) gave a median of 193 ms across the same 18 successful queries. TypeScript took 567 ms and webpack took 570 ms. The [bundle implementation](../../src/bundle/index.ts) skipped Brotli in every default run. All 17 successful registry queries matched the baseline JSON after removing `sizeBrotli`. The local package changed because the build itself changed. These rounds ran separately from the baseline, so use the paired experiment above to isolate the effect of Brotli.

With `react@19.2.0`, tracing `gzipSync` and `brotliCompressSync` around `getBundleSize` showed no calls for `sizes: []`, only Brotli for `['brotli']`, and both for `['gzip', 'brotli']` (7,822 minified, 3,039 gzip and 2,690 Brotli bytes). See the [CLI and Markdown tests](../../tests/specs/cli.ts) for the output contract.

## Installation cost

For a separate spot check, resolve `node -p process.execPath` before setting `pnpm_config_store_dir` and `pnpm_config_cache_dir` to new directories per query. Invoke that executable directly twice with the normal preload. This excludes provisioning Node itself. Time the pnpm child from `spawn` to `close`.

| Query above | Empty store / repeat (ms) | Of which pnpm (ms) |
| --- | ---: | ---: |
| React | 354 / 133 | 263 / 57 |
| Vue | 783 / 285 | 574 / 74 |
| Lucide | 1268 / 337 | 1018 / 103 |

These are single pairs. Network conditions and transitive versions can change between runs. The Lucide selection emitted only 4,252 minified bytes, so output size alone is a poor predictor of first-run latency.

In the gzip-default runs, `lucide-react@0.545.0{Search,Menu}` took 356 ms at the median, including 112 ms in pnpm and less than 1 ms in gzip. To isolate repeated builds, call `prepareBundleQuery` with that selector and time six sequential `query.measure(directory, [])` calls inside one `withConsumer(query.specs, { packageManager: 'pnpm' }, ...)` callback using `node --import tsx`. The calls took 160, 37, 34, 35, 34 and 35 ms. This excludes installation and cleanup. It does not distinguish Rolldown startup from filesystem caching.

The [Markdown command](../../src/cli/commands/markdown.ts) groups by package manager and ordered install specs so unrelated queries cannot supply each other's missing dependencies. To check reuse, log pnpm arguments through a `PATH` wrapper and run `pkg-size markdown a.md b.md` with `-p pnpm` on each marker. Put `install react@19.2.0` and `bundle react@19.2.0` in the first file, then `bundle react@19.2.0 --size gzip`, `bundle react@19.2.0{default}` and `bundle react@18.3.1` in the second. The only calls were `install --ignore-scripts react@19.2.0` and `install --ignore-scripts react@18.3.1`.

## Browser build failures

Two queries failed in all four baseline rounds. Neither failure should silently produce a smaller number:

- `vite@7.1.9`: Rolldown reached `require("./fsevents.node")` in `fsevents@2.3.3` on macOS and reported `UNLOADABLE_DEPENDENCY` with `stream did not contain valid UTF-8`. The native binary is not a Node built-in.
- `eslint@9.39.5`: `Cannot bundle for the browser: could not resolve "jiti".` The command `pnpm view eslint@9.39.5 peerDependenciesMeta --json` returned `"jiti": { "optional": true }`. An optional peer can still appear in the bundle graph.

Successful builds measure emitted files, not runtime compatibility. See [browser resolution and independent size checks](./measurement-inputs.md).
