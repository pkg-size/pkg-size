# Distribution size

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

## Entry point decision

Use `.cjs` for both `main` and `bin` in the [manifest](../../package.json). On 2026-12-12, repeating the dry run above with the [bundle engine](../../src/bundle/index.ts) and the same tool versions gave `unpackedSize: 451503` with both `.js` paths and `unpackedSize: 330227` with both `.cjs` paths. The difference is 121,276 bytes. These numbers exclude dependencies such as esbuild. Recheck the file list if pkgroll changes how it shares chunks.

In a disposable source copy with dependencies installed, `npm pack` ran the prepack build and manifest cleanup. In a fresh directory, `npm install --ignore-scripts --no-fund --no-audit ./pkg-size-0.0.0-semantic-release.tgz` installed the tarball. `node_modules/.bin/pkg-size bundle is-odd@3.0.1 -p npm --json` reported `"size":886,"sizeGzip":464,"sizeBrotli":387`. Both `Object.keys(require("pkg-size"))` and `Object.keys(await import("pkg-size"))` exposed `analyzeNodeModules`, `getBundleSize`, `getExports`, `getInstallSize` and `getPackageSize`. `tsc --noEmit --module nodenext --target es2022 node_modules/pkg-size/dist/index.d.{cts,mts}` exited successfully.

## Audit scope

On the same date, `pnpm audit --json` reported 2 critical, 36 high, 16 moderate and 2 low findings. The first reported dependency paths for the critical findings were `.>lintroll>get-conditions>shell-quote` and `.>get-node>execa>cross-spawn`. These are development tool paths. Counts depend on the advisory database and do not establish exposure in the published CLI. The [manifest](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/package.json#L48-L78) lists both tooling and bundled libraries under `devDependencies`, so filtering those out cannot establish the safety of the built files either.
