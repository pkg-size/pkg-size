# Measurement inputs

Verified 2026-12-12 with `pnpm build` followed by `CI=1 NO_COLOR=1 pnpm test`. The [CLI fixtures](../../tests/specs/cli.ts) ran on Node 22.22.2, 24.15.0 and 26.15.0.

## Markdown comments

Scanning for fences alone misses inline and indented code. The [Markdown command](../../src/cli/commands/markdown.ts) uses comment offsets from `gfm-comments` 1.0.0 so it can replace a value without reformatting the document. The fixture puts an invalid query in all three kinds of code. `markdown README.md guide.md --check` reported `Stale measurements in README.md, guide.md`, and the update preserved all three examples. Recheck these cases if the parser changes.

The tarball and the sum of individually compressed files answer different questions. A plain `publish` marker measures the archive. Explicit `--size gzip` uses the [same file total](../../src/cli/measure-publish.ts) as the CLI. The fixture compares the marker with the sum of `sizeGzip` values from `publish ./pkg --size gzip --json`.

## Package subpaths

Listing manifest keys would offer `./*` and `./private` for a package with `"./*": "./entries/*.js"` and `"./private": null`. With both `sub.js` and `private.js` installed under `entries`, `exports . -p npm --json` returned `"subpaths":["./sub"]` using `pkg-entry-points` 1.1.2.

The [bundle session](../../src/bundle/index.ts) caches those candidates for one installation. Only [esbuild resolution](../esbuild/exports.md) determines whether a selected path works in the browser. If the list must guarantee browser compatibility, test conditional entries before treating discovery as validation.
