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

## Audit scope

On the same date, `pnpm audit --json` reported 2 critical, 36 high, 16 moderate and 2 low findings. The first reported dependency paths for the critical findings were `.>lintroll>get-conditions>shell-quote` and `.>get-node>execa>cross-spawn`. These are development tool paths. Counts depend on the advisory database and do not establish exposure in the published CLI. The [manifest](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/package.json#L48-L78) lists both tooling and bundled libraries under `devDependencies`, so filtering those out cannot establish the safety of the built files either.
