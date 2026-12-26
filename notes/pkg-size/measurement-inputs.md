# Measurement inputs

Verified 2026-12-12 with `pnpm build` followed by `CI=1 NO_COLOR=1 pnpm test`. The [CLI fixtures](../../tests/specs/cli.ts) ran on Node 22.22.2, 24.15.0 and 26.15.0.

## Reproducing an isolated installation

The [consumer](../../src/install/consumer.ts) starts with an empty manifest in a temporary directory. The checkout lockfile governs development installs. It does not become the consumer's lockfile. For example, [npm ignores `package-lock.json` outside the project root](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/). A publishable `npm-shrinkwrap.json` is a different input.

### Pinning a package vs. freezing the graph

Verified 2026-12-13 on macOS arm64, Node 26.15.0, npm 12.2.2. In two empty directories with `{}` in `package.json`, run `npm install --save-exact --ignore-scripts --no-audit --no-fund --before=2020-05-01 chalk@4.0.0`, changing only the [registry cutoff](https://docs.npmjs.com/cli/v11/using-npm/config/#before) to `2023-09-01` in the second. Then run `npm ci --before=2023-09-01 --ignore-scripts --no-audit --no-fund` in each.

Both copies of `chalk` declared `"ansi-styles": "^4.1.0"`. The first install printed `added 7 packages` and installed `ansi-styles@4.2.1`; the second printed `added 6 packages` and installed `ansi-styles@4.3.0`. At the same later cutoff, [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/) retained each consumer's original version. Check `version` in `node_modules/ansi-styles/package.json` after each step.

For a frozen baseline, keep a dedicated consumer manifest and lockfile together, fix the manager version and install settings, and run `pkg-size analyze` after a clean frozen install. For local archives, preserve the artifact and regenerate the consumer lock when its integrity changes. Pinning direct selectors alone still measures fresh resolution. A warm store does not specify which graph to install.

### Selecting optional dependencies vs. running on the target

Verified 2026-12-13 on the same host with pnpm 12.29.0. In two fresh directories outside a workspace with `{}` in `package.json`, run `pnpm install --ignore-scripts --config.virtualStoreType=project --config.enableGlobalVirtualStore=false rollup@4.40.0`. In the second directory add [pnpm's selection flags](https://pnpm.io/cli/install#--cpuname) `--os=linux --cpu=x64 --libc=glibc`. Inspect `node_modules/rollup/../@rollup` after resolving the `rollup` symlink.

- Host defaults linked `rollup-darwin-arm64`.
- The Linux selection linked both `rollup-linux-x64-gnu` and `rollup-linux-x64-musl`. Their installed manifests declared `"libc":["glibc"]` and `"libc":["musl"]` respectively.

The flags changed the installed packages, but did not isolate the requested libc in this fixture. Use a native runner for a platform baseline. Before claiming parity, compare installed package versions, copies and bytes against that runner with the same manager and script policy. The experiment did not run on Linux.

### Directory vs. release artifact

The [local estimate](../../src/local/index.ts) and [consumer archive](../../src/install/consumer.ts) share a [file list](../../src/utils/get-packlist.ts), not a release pipeline. The consumer archives the files as they exist, including the unmodified manifest. Use the directory inside `prepack` only after building. To include release transformations, pass the resulting `.tgz` to `install` after packing finishes. Starting another pack from `prepack` can re-enter the hook. The archive fixes the package contents, not the resolution of unbundled dependency ranges.

## Markdown comments

### What changes a checked value?

Tested ten built packages on 2026-12-13 with the [compiled CLI](https://github.com/pkg-size/pkg-size/commit/b9477ce), Node 26.15.0, pnpm 12.29.0 and macOS arm64. These are observations about local inputs, not reference sizes for registry versions.

- `markdown README.md --check` passed ten times with a pnpm user agent. Without the user agent, [detection](../../src/utils/package-manager.ts) chose npm and two files failed. Compare `install . --json` with `-p npm` and `-p pnpm`. In one case the entire difference (20,391,342 vs 19,931,581 bytes) was an extra physical copy of `magic-string@0.30.21`. Use `install . -p pnpm` in a marker to fix the manager. This does not pin its version or freeze dependency resolution.
- Passing `--os=linux --cpu=x64 --libc=glibc` to the [consumer's pnpm install](../../src/install/consumer.ts) changed three totals by +663,832, +3,381,434 and +3,320,547 bytes. The second installation included both GNU and musl Rollup binaries. Treat these as package selection results, not measurements on a Linux host. Compare package lists on native runners before promising target equivalence.
- Compare `install . -p pnpm --json` with the same command on the absolute path to a `pnpm pack` archive from a disposable copy. For five installations, the differences matched the reduction in manifest size after cleanup (758 to 1,778 bytes). None changed the displayed value. Five `bundle` comparisons matched exactly in gzip bytes. Do not run pack recursively in a prepack hook.
- Passing `--offline` to the consumer's pnpm install preserved all ten checks with a warm store. With empty store and metadata directories, a dependency-free bundle passed but an install requiring `esbuild@~0.28.0` failed. The CLI printed the failed command. Capturing pnpm stdout separately revealed the missing metadata. Preserve the underlying diagnostic when reporting installation failures.
- For three dependency-free local bundles, a temporary pnpm substitute extracted the prepared archive into the disposable consumer's `node_modules` and wrote the dependency mapping. Six alternating pairs per package with `/usr/bin/time -l` on the compiled Markdown check reduced median wall times from 140 to 90, 130 to 80 and 150 to 100 ms. Median peak RSS changed by at most 0.1 MiB (100 to 104 MiB). All checks passed. Separate `bundle . -p pnpm --json` runs matched the entire parsed result for each package, including module records. Keep the consumer isolated so undeclared dependencies cannot resolve from the development checkout.

### Skipping installation for local bundles

The first implementation accepted only numeric releases. All three dependency-free inputs used `0.0.0-semantic-release`, so the manager still ran. The [consumer test](../../tests/specs/consumer.ts) now uses that prerelease and a manager that always fails, so a fallback cannot silently pass.

On 2026-12-13, repeated the comparison above against the [compiled baseline](https://github.com/pkg-size/pkg-size/commit/cab30c12124fc71b7fdd405f22efb27fa72eaa89) with `/usr/bin/time -l node "$cli" markdown README.md --check` and six alternating pairs per input. Median times fell from 155 to 95, 145 to 90 and 140 to 95 ms. Median peak RSS changed by at most 0.8 MiB. A control with dependencies still ran pnpm and took 165 versus 175 ms. All checks passed. For the three eligible inputs, `bundle . -p pnpm --json` matched every baseline field after removing the new `externalImports` field.

### Parsing and formatting

Scanning for fences alone misses inline and indented code. The [Markdown command](../../src/cli/commands/markdown.ts) uses comment offsets from `gfm-comments` 1.0.0 so it can replace a value without reformatting the document. The fixture puts an invalid query in all three kinds of code. `markdown README.md guide.md --check` reported `Stale measurements in README.md, guide.md`, and the update preserved all three examples. Recheck these cases if the parser changes.

The tarball and the sum of individually compressed files answer different questions. A plain `publish` marker measures the archive. Explicit `--size gzip` uses the [same file total](../../src/cli/measure-publish.ts) as the CLI. The fixture compares the marker with the sum of `sizeGzip` values from `publish ./pkg --size gzip --json`.

## Package subpaths

Listing manifest keys would offer `./*` and `./private` for a package with `"./*": "./entries/*.js"` and `"./private": null`. With both `sub.js` and `private.js` installed under `entries`, `exports . -p npm --json` returned `"subpaths":["./sub"]` using `pkg-entry-points` 1.1.2.

The [bundle session](../../src/bundle/index.ts) caches those candidates for one installation. Rolldown resolves the selected path for the browser. If the list must guarantee browser compatibility, test conditional entries before treating discovery as validation.

## Browser measurements

Inspecting the final chunks of six local bundles with Rolldown 1.5.0 showed built-ins in `imports` for four, no `dynamicImports` and no logged warnings. One emitted chunk retained a call equivalent to `createRequire(import.meta.url)('expect')`. Its imports listed `node:module` and six other built-ins but omitted `expect`. Report emitted external imports as such. Neither an empty warning list nor the absence of a package in the module graph proves the bundle is self-contained.

Browser conditions select a package entry. They do not determine whether a runtime supplies Node built-ins. Always mark built-ins external with `external: isBuiltin` so the measurement counts the emitted imports without bundling replacements. Reject `UNRESOLVED_IMPORT` for missing dependencies because Rolldown 1.5.0 would otherwise leave those external too. The [CLI fixture](../../tests/specs/cli.ts) covers `node:fs`, `path` and a missing package.

Verified 2026-12-13 on Node 26.15.0 with `pnpm build` followed by `pnpm cli bundle`. Measuring `pkg-size` itself previously produced `Build failed with 73 errors` with [esbuild](../esbuild/exports.md) 0.28.2. Rolldown 1.5.0 without explicit externals warned about `node:path`. With explicit externals the CLI printed `pkg-size: 464.4 kB minified, 135.1 kB gzip, 108.6 kB Brotli`.

To check the combined query below independently, save its three re-exports in one `consumer.mjs` alongside the pinned dependencies. With Rolldown 1.5.0, `await build({ input: './consumer.mjs', platform: 'browser', write: false, output: { format: 'esm', minify: true, codeSplitting: false } })` produced the same totals as the CLI: 53,684 UTF-8 bytes, 14,167 with `gzipSync` and 12,010 with `brotliCompressSync`. Compare measurements with the same engine and version.

## Bundle selector experiments

The [selector parser](../../src/bundle/selector.ts) reserves braces because a subpath can itself end in `{b}`. On 2026-12-13, with `{"name":"pkg","exports":{"./a{b":"./index.mjs","./a{b}":"./index.mjs"}}` and `export default 42` in `index.mjs`, `node --input-type=module -e 'import a from "pkg/a{b"; import b from "pkg/a{b}"; console.log(a,b)'` printed `42 42` on Node 26.13.0. Piping the same source to `esbuild --bundle --minify` on 0.28.2 produced `(()=>{var o=42;console.log(o,o);})();`. Neither [Node's exact export lookup](https://github.com/nodejs/node/blob/v26.15.0/lib/internal/modules/esm/resolve.js#L563-L572) nor [esbuild's](https://github.com/evanw/esbuild/blob/v0.28.2/internal/resolver/package_json.go#L1008-L1017) reserves braces. Use the structured API for literal keys. Revisit escaping if a package needs those keys in Markdown.

Measure one consumer, not a sum of split chunks. With `date-fns@4.1.0`, `@vue/reactivity@3.5.22` and esbuild 0.28.2, piping `export {format,parse} from 'date-fns';export {enUS,ja} from 'date-fns/locale';export {ref} from '@vue/reactivity';` into `esbuild --bundle --format=esm --minify | wc -c` returned `57120`. Separate entry points with `splitting: true` yielded 56,994 bytes and also changed compression boundaries. The [combined query](../../src/bundle/index.ts) matched the single consumer: `pkg-size bundle 'date-fns@4.1.0{format,parse}' 'date-fns/locale{enUS,ja}' '@vue/reactivity@3.5.22{ref}' --json` returned `"size":57120,"sizeGzip":15524,"sizeBrotli":13287` on Node 26.15.0.

Use one argument per import so the export list stays attached to its source when a query combines packages and subpaths. Braces resemble JavaScript named imports. The [CLI examples](../../README.md#measure-a-browser-bundle) quote the entire argument to prevent shell expansion. Use `//` for an exported subpath of a local directory: `./pkg/sub` can itself be a package directory, and the public entry `./sub` need not correspond to a directory on disk.

Shell expansion can change which packages a bundle query installs. In Bash 3.2.57 and zsh 5.9 on macOS, `printf '%s\n' date-fns{format,parse}` printed `date-fnsformat` and `date-fnsparse` on separate lines. Quoting preserves the selector, but [Markdown markers](../../README.md#update-markdown-measurements) do not run through a shell. Verified 2026-12-13.

The candidate `date-fns:format,parse` survives both shells as one argument. It combines the `module:object` convention from [Python entry points](https://packaging.python.org/en/latest/specifications/entry-points/) with the comma-separated names in [esm.sh's `?exports=foo,bar`](https://esm.sh/). The literal query syntax needs quoting in zsh: `print -r -- date-fns?exports=format,parse` failed with `no matches found` in the test directory.

If repeated selectors for one module combine their exports, brace expansion also gives a shorthand. In both shells, `printf '%s\n' date-fns:{format,parse}` printed `date-fns:format` and `date-fns:parse`. This is shell behavior, not proposed syntax for Markdown.
