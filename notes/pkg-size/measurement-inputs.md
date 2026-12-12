# Measurement inputs

Verified 2026-12-12 with `pnpm build` followed by `CI=1 NO_COLOR=1 pnpm test`. The [CLI fixtures](../../tests/specs/cli.ts) ran on Node 22.22.2, 24.15.0 and 26.15.0.

## Markdown comments

Scanning for fences alone misses inline and indented code. The [Markdown command](../../src/cli/commands/markdown.ts) uses comment offsets from `gfm-comments` 1.0.0 so it can replace a value without reformatting the document. The fixture puts an invalid query in all three kinds of code. `markdown README.md guide.md --check` reported `Stale measurements in README.md, guide.md`, and the update preserved all three examples. Recheck these cases if the parser changes.

The tarball and the sum of individually compressed files answer different questions. A plain `publish` marker measures the archive. Explicit `--size gzip` uses the [same file total](../../src/cli/measure-publish.ts) as the CLI. The fixture compares the marker with the sum of `sizeGzip` values from `publish ./pkg --size gzip --json`.

## Package subpaths

Listing manifest keys would offer `./*` and `./private` for a package with `"./*": "./entries/*.js"` and `"./private": null`. With both `sub.js` and `private.js` installed under `entries`, `exports . -p npm --json` returned `"subpaths":["./sub"]` using `pkg-entry-points` 1.1.2.

The [bundle session](../../src/bundle/index.ts) caches those candidates for one installation. Only [esbuild resolution](../esbuild/exports.md) determines whether a selected path works in the browser. If the list must guarantee browser compatibility, test conditional entries before treating discovery as validation.

## Bundle selector experiments

Shell expansion can change which packages a bundle query installs. In Bash 3.2.57 and zsh 5.9 on macOS, `printf '%s\n' date-fns{format,parse}` printed `date-fnsformat` and `date-fnsparse` on separate lines. Quoting preserves the selector, but [Markdown markers](../../README.md#update-markdown-measurements) do not run through a shell. Verified 2026-12-13.

The candidate `date-fns:format,parse` survives both shells as one argument. It combines the `module:object` convention from [Python entry points](https://packaging.python.org/en/latest/specifications/entry-points/) with the comma-separated names in [esm.sh's `?exports=foo,bar`](https://esm.sh/). The literal query syntax needs quoting in zsh: `print -r -- date-fns?exports=format,parse` failed with `no matches found` in the test directory.

If repeated selectors for one module combine their exports, brace expansion also gives a shorthand. In both shells, `printf '%s\n' date-fns:{format,parse}` printed `date-fns:format` and `date-fns:parse`. This is shell behavior, not proposed syntax for Markdown.
