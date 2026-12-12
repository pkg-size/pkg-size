# Distribution size

The [v3 manifest](../../package.json) uses `.mjs` for both the API and CLI so they can share chunks without shipping a second build. Run `pnpm cli` to use [the TypeScript source](../../src/cli/index.ts) directly. Run `pnpm build` before `pnpm test` because the [CLI tests](../../tests/utils/pkg-size.ts) exercise the compiled executable.

## Earlier dual-format builds

Changing `main` alone saved only 429 bytes. Changing both CommonJS entry points to `.cjs` removed a third large implementation chunk, saving 250,739 unpacked bytes.

Verified 2026-12-12 against the [development manifest](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/package.json#L20-L43) with Node 22.18.0, pnpm 10.24.0, pkgroll 2.21.4 and npm 10.9.3. After `pnpm install --frozen-lockfile`, repeat for each pair of manifest fields, keeping `exports` unchanged:

```sh
pnpm build
npm pack . --ignore-scripts --dry-run --json
```

| `main` | `bin` | `unpackedSize` | `entryCount` |
| --- | --- | ---: | ---: |
| `dist/index.js` | `dist/cli/index.js` | 833678 | 18 |
| `dist/index.cjs` | `dist/cli/index.js` | 833249 | 17 |
| `dist/index.cjs` | `dist/cli/index.cjs` | 582939 | 14 |

The middle build still included `.js`, `.cjs` and `.mjs` chunks of 245,675, 245,678 and 245,108 bytes. Only the latter two remained in the last build. `node dist/cli/index.cjs analyze control --json` returned `totalSize: 25085` on the [version conflict fixture](./install.md#version-conflict). This checks one CLI path, not the [full release contract](https://github.com/pkg-size/pkg-size/issues/45). The measurement excludes prepack transformations.

### CommonJS entry point experiment

On 2026-12-12, repeating the dry run above with the [bundle engine](../../src/bundle/index.ts) and the same tool versions gave `unpackedSize: 451503` with both `.js` paths and `unpackedSize: 330227` with both `.cjs` paths. The difference is 121,276 bytes. These numbers exclude dependencies such as esbuild. Recheck the file list if pkgroll changes how it shares chunks.

In a disposable source copy with dependencies installed, `npm pack` ran the prepack build and manifest cleanup. In a fresh directory, `npm install --ignore-scripts --no-fund --no-audit ./pkg-size-0.0.0-semantic-release.tgz` installed the tarball. `node_modules/.bin/pkg-size bundle is-odd@3.0.1 -p npm --json` reported `"size":886,"sizeGzip":464,"sizeBrotli":387`. Both `Object.keys(require("pkg-size"))` and `Object.keys(await import("pkg-size"))` exposed `analyzeNodeModules`, `getBundleSize`, `getExports`, `getInstallSize` and `getPackageSize`. `tsc --noEmit --module nodenext --target es2022 node_modules/pkg-size/dist/index.d.{cts,mts}` exited successfully.

## Lazy CLI commands

The [CLI entry point](../../src/cli/index.ts) uses cleye's callback mode because synchronous parsing printed help and exited with status 1 for both `pkg-size` and `pkg-size invalid-command`. The callback preserves the [existing help behavior](../../tests/specs/cli.ts) and lets cleye dispatch the matched command. Each module exports a function that returns its command promise so the CLI entry point can catch failures.

On 2026-12-12 with Node 22.18.0 and pkgroll 2.21.4, after `pnpm build`, `NODE_DEBUG=module node dist/cli/index.cjs --help` loaded only `cli/index.cjs`, `index-cqwZ6xTd.cjs` and `_commonjsHelpers-DQu_i7hi.cjs` from `dist`. Adding `analyze` before `--help` loaded the analyze command and its dependencies. Chunk hashes vary between builds.

The [published cleye manifest](https://registry.npmjs.org/cleye/3.0.0-beta.2) declares `"node": ">=22.22.2"`. We pin and bundle this beta. The current runtime range follows the stricter [npm-packlist 11.3.2 engine requirement](https://registry.npmjs.org/npm-packlist/11.3.2).

## Build compatibility

Keep the [build target](../../package.json) at the oldest supported Node version. On 2026-12-12, building with Node 26.15.0 and pkgroll 2.29.1 without `--target=node22.22.2` preserved `await using` in the [consumer](../../src/install/consumer.ts). On Node 22.22.2, `node --check dist/consumer-*.cjs` reported `SyntaxError: Unexpected identifier 'o'`. Adding the target and rebuilding changed `CI=1 NO_COLOR=1 pnpm test` from `20 failed` to `585 passed` under the previous test harness.

The old harness changed only the CLI executable, so it repeated API tests on the same host runtime. The [CI matrix](../../.github/workflows/test.yml) now selects Node before starting the [test suite](../../tests/index.ts). The [CLI helper](../../tests/utils/pkg-size.ts) uses the same executable as the API tests. On 2026-12-12, `CI=1 NO_COLOR=1 pnpm test` printed `196 passed` separately on Node 22.22.2, 24.15.0 and 26.15.0 with pnpm 12.29.0.

With pnpm 12.29.0, installing TypeScript 7.0.2 as `typescript` made `pnpm lint` report `typescript-eslint does not support TS 7.0.` The `typescript7` alias supplies `tsc` (`pnpm exec tsc -v` printed `Version 7.0.2`). The `typescript` alias supplies the TypeScript 6.0.2 compiler API to lintroll and pkgroll. Remove the split when both `pnpm lint` and `pnpm build` work with TypeScript 7 alone.

## Release ancestry

The [v2.4.0 release workflow](https://github.com/pkg-size/pkg-size/blob/v2.4.0/.github/workflows/release.yml#L1-L29) used Node 14. Keep its deletion when integrating v3: the [CI workflow](../../.github/workflows/test.yml) already owns releases. On 2026-12-13, `git merge-tree --write-tree v2.4.0 a790763fb1af0794e6791e61ed43bcfce4fe00aa` reported `CONFLICT (modify/delete)` for `.github/workflows/release.yml`. That file was the only difference between the tentative merge tree and the development tree.

The v2.4.0 tag was on `master` outside the development branch's ancestry. In a disposable local repository, we tested a merge with v2.4.0 as the first parent, the development commit above as the second parent and the development tree as the result. With Node 26.15.0 and semantic-release 26.0.2, `semantic-release --no-ci --dry-run --repository-url <local-repository-url> --plugins @semantic-release/commit-analyzer` reported `Analysis of 81 commits complete: major release`. With the merge on `beta` and `master` at v2.4.0, it selected `3.0.0-beta.1`. With the merge on `master`, it selected `3.0.0`. This checks version selection only. A squash must carry its own `BREAKING CHANGE:` footer.

## PR size reports

[pkg-size/action v1.1.1](https://github.com/pkg-size/action/blob/v1.1.1/src/lib/build-ref.js#L62-L75) installs `pkg-size` globally without a version and parses the output of `pkg-size --json`. Once npm's `latest` tag points to v3, pinning the action alone cannot preserve that command. On 2026-12-12 with Node 26.15.0, `node dist/cli/index.cjs --json` exited 1 with `Error: Unknown flag: --json.` The [publish command](../../src/cli/commands/publish.ts) accepts `pkg-size publish --json`.

## Audit scope

After the upgrades on 2026-12-12, `pnpm audit` reported `1 low` through `lintroll > @eslint/markdown > micromark-extension-math > katex`. The [KaTeX fix](https://github.com/advisories/GHSA-238p-pmpm-9mq7) requires 0.18.2 or newer, outside the math extension's `^0.16.0` range.

### Before the upgrades

On the same date, `pnpm audit --json` reported 2 critical, 36 high, 16 moderate and 2 low findings. The first reported dependency paths for the critical findings were `.>lintroll>get-conditions>shell-quote` and `.>get-node>execa>cross-spawn`. These are development tool paths. Counts depend on the advisory database and do not establish exposure in the published CLI. The [manifest](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/package.json#L48-L78) lists both tooling and bundled libraries under `devDependencies`, so filtering those out cannot establish the safety of the built files either.
