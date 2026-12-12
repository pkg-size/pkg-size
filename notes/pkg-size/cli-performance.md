# CLI performance

The biggest savings came from sharing publication work across Markdown markers and skipping dependency attribution when only the total matters. A tree with no dependency links showed no comparable improvement.

## Paired measurements

On 2026-12-13, compare the [previous build](https://github.com/pkg-size/pkg-size/commit/7ac094d634f18824c89012dadceacfeb19a9c325) with the changes below on macOS arm64, Apple M4, Node 26.15.0 and pnpm 12.29.0. Each cell shows the median wall time in milliseconds and median peak RSS in MiB. Run each compiled CLI in a fresh process five times, alternating which build goes first. Use the same working directory and inputs for both builds.

| Input | Before (ms / MiB) | After (ms / MiB) |
| --- | ---: | ---: |
| Markdown: tarball, raw and gzip for `many` | 695 / 174 | 341 / 170 |
| `publish ./many --json` | 259 / 91 | 247 / 91 |
| `publish ./many --size gzip --json` | 338 / 154 | 300 / 140 |
| `publish ./many --size brotli --json` | 414 / 155 | 388 / 144 |
| Markdown: analyze this checkout | 296 / 126 | 208 / 106 |
| `analyze . --json` on this checkout | 285 / 111 | 251 / 107 |
| Markdown: analyze `tree` | 138 / 97 | 143 / 96 |
| `analyze ./tree --json` | 101 / 83 | 101 / 81 |

Build with `pnpm build`. Time `/usr/bin/time -l node dist/cli/index.mjs <arguments>` from process launch to exit, capturing stdout. Divide `maximum resident set size` by 1,048,576 on macOS. For Markdown, run `markdown sizes.md` with one `<!-- pkg-size QUERY -->?<!-- /pkg-size -->` per line and restore the placeholders before each run. Compare the resulting text or parsed JSON, sorting package file arrays by path. Paired outputs matched.

- `many`: write `{"name":"test","version":"1.0.0"}` without a newline to `package.json`. Write files `0.js` through `1999.js`, each containing `export default N;` with the file number substituted for `N`, padded with spaces to 1,024 bytes. Use `publish ./many` with no flag, `--size raw` and `--size gzip` in one file.
- `tree`: create `node_modules/p0` through `node_modules/p99`, each with the same manifest and 100 numbered files padded to 256 bytes each. The expected total is 2,563,300 bytes.

## Why the results differ

Counting `fs.createReadStream` calls for the three publish markers gave 8,004 before and 4,002 after. [Markdown](../../src/cli/commands/markdown.ts) now requests one tarball and one pass over the individual files. Explicit file totals alone skip the tarball. [Native compression](../../src/local/index.ts) saved 11 to 14 MiB in the paired compression runs. The [API tests](../../tests/specs/api.ts) compare multi-chunk output with gzip level 9 and Brotli. Smaller read buffers had mixed results: 4 KiB instead of 64 KiB took 289 versus 319 ms for `many` but 148 versus 135 ms for a 4 MiB random file. Keep the default unless the workload changes.

The checkout required 1,464 `realpath` calls. [Full analysis](../../src/install/reader.ts) resolves links concurrently across packages, then processes the results in input order so timing cannot decide which root gets a shared dependency. Markdown uses the [same file filter and sizes](../../src/install/utils/scanner.ts) without building the graph. The [CLI tests](../../tests/specs/cli.ts) cover scoped, nested and pnpm paths and separate tarball and file totals.

## Install and export limits

With warm caches, `install is-odd@3.0.1 is-number@7.0.0 --json` measured 25,085 bytes with either manager. Baseline medians were 123 ms with `-p pnpm` and 460 ms with `-p npm`. The child processes alone took about 65 and 375 ms respectively. Switching cleanup from asynchronous to synchronous increased median removal time from 133 to 255 ms for date-fns and from 93 to 159 ms for Lucide.

For `exports <spec> -p pnpm --json`, disabling Rolldown minification preserved output but gave inconsistent timings. With and without minification respectively, `react@19.2.0` took 131 and 128 ms, `date-fns@4.1.0` took 370 and 397 ms, and `lucide-react@0.545.0` took 434 and 409 ms. Keep the shared build settings. Revisit if export discovery becomes a significant part of repeated queries within one installation.

## Reusing pnpm installations across runs

The [temporary consumer](../../src/install/consumer.ts) lets pnpm own both the package contents and the linked dependency graphs. Each invocation still resolves its specs. Use the [global virtual store](https://pnpm.io/settings/node-modules#virtualstoretype) for registry-only bundle and export queries. Keep local inputs and installs in the project layout. A global layout puts the package files outside the scanner's tree: before the change, `pnpm_config_virtual_store_type=global node dist/cli/index.mjs install is-odd@3.0.1 -p pnpm --json` returned `"packages":[],"totalSize":0`. The [CLI comparison with npm](../../tests/specs/cli.ts) exercises that configuration.

On 2026-12-13 with pnpm 12.29.0, run the [previous CLI](https://github.com/pkg-size/pkg-size/commit/415b330) with `-p pnpm --json`, alternating `pnpm_config_enable_global_virtual_store=false` and `true`. Discard the first pair, then compare median wall time over five pairs. Parsed JSON matched for each pair.

| Query | Project | Global |
| --- | ---: | ---: |
| `bundle 'react@19.2.0{useState}'` | 132 ms | 120 ms |
| `bundle 'date-fns@4.1.0{format,parse}'` | 309 ms | 142 ms |
| `exports lucide-react@0.545.0` | 352 ms | 188 ms |
| `bundle webpack@5.101.3` | 557 ms | 404 ms |

The first Lucide run took 455 ms with project links and 696 ms with global links. A one-off CI job with an empty store may pay more to populate it than it saves. With a fresh `pnpm_config_store_dir`, running the date-fns bundle, `exports date-fns@4.1.0`, then the same bundle left one linked date-fns package in the store. Both bundles measured 39,270 minified bytes and discovery returned 250 exports.
