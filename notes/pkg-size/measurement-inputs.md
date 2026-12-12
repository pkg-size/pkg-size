# Measurement inputs

Verified 2026-12-12 with `pnpm build` followed by `CI=1 NO_COLOR=1 pnpm test`. The [CLI fixtures](../../tests/specs/cli.ts) ran on Node 22.22.2, 24.15.0 and 26.15.0.

## Markdown comments

Scanning for fences alone misses inline and indented code. The [Markdown command](../../src/cli/commands/markdown.ts) uses comment offsets from `gfm-comments` 1.0.0 so it can replace a value without reformatting the document. The fixture puts an invalid query in all three kinds of code. `markdown README.md guide.md --check` reported `Stale measurements in README.md, guide.md`, and the update preserved all three examples. Recheck these cases if the parser changes.

The tarball and the sum of individually compressed files answer different questions. A plain `publish` marker measures the archive. Explicit `--size gzip` uses the [same file total](../../src/cli/measure-publish.ts) as the CLI. The fixture compares the marker with the sum of `sizeGzip` values from `publish ./pkg --size gzip --json`.

## Package subpaths

Listing manifest keys would offer `./*` and `./private` for a package with `"./*": "./entries/*.js"` and `"./private": null`. With both `sub.js` and `private.js` installed under `entries`, `exports . -p npm --json` returned `"subpaths":["./sub"]` using `pkg-entry-points` 1.1.2.

The [bundle session](../../src/bundle/index.ts) caches those candidates for one installation. Rolldown resolves the selected path for the browser. If the list must guarantee browser compatibility, test conditional entries before treating discovery as validation.

## Browser measurements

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
