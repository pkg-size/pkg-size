# Install measurements

Count physical package paths. The original audit below found two independent ways to lose bytes: skipping nested directories and merging copies that share a name and version.

The [reader](../../src/install/reader.ts) uses installed manifests and physical paths, including pnpm link targets. It attributes each copy to one shortest chain so shared dependencies do not inflate the total. The [install tests](../../tests/specs/api.ts) cover duplicate paths, version conflicts, shared dependencies and cycles.

Verified 2026-12-12 on [develop](https://github.com/pkg-size/pkg-size/tree/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3) with Node 22.18.0, pnpm 10.24.0 and npm 10.9.3. Run `pnpm install --frozen-lockfile` and `pnpm build` first. Use fresh directories for each fixture. The reference totals count regular file lengths, excluding npm's hidden lockfile. They do not measure allocated disk blocks or shared storage.

## Version conflict

```sh
node dist/cli/index.js install is-odd@3.0.1 is-number@7.0.0 -p npm --json
npm install --prefix control --ignore-scripts --no-audit --no-fund is-odd@3.0.1 is-number@7.0.0
node dist/cli/index.js analyze control --json
find control/node_modules -type f ! -name .package-lock.json -exec wc -c {} +
```

`install` reported `totalSize: 16125`. Both `analyze` and `wc` returned 25,085 bytes. The two roots contribute 6,510 and 9,615 bytes. The missing 8,960 bytes belong to `is-number@6.0.0` under `is-odd`.

The [reader](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/src/install/reader.ts#L143-L162) assumes a flat tree when npm is known, but checks for nesting during auto-detection. The [flat scan](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/src/install/utils/scanner.ts#L46-L54) skips nested `node_modules`. A test of `analyze` alone misses [the install regression](https://github.com/pkg-size/pkg-size/issues/40).

## Repeated version

```sh
npm install --prefix dup --install-strategy=nested --ignore-scripts --no-audit --no-fund is-odd@3.0.1 other@npm:is-odd@3.0.1
node dist/cli/index.js analyze dup --json
find dup/node_modules -type f ! -name .package-lock.json -exec wc -c {} +
```

`analyze` reported `totalSize: 21980`; `wc` reported `30940 total`. Both roots contain `is-number@6.0.0`. The [unique-version sum](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/src/install/analyze-node-modules.ts#L13-L27) discards one copy even when traversal reaches both. [The difference](https://github.com/pkg-size/pkg-size/issues/44) matters when comparing install layouts.

## Dependency attribution

```sh
node dist/cli/index.js install is-odd@3.0.1 -p npm --json
node dist/cli/index.js install is-odd@3.0.1 -p npm --json -v
```

Without `-v`, `is-number.level` and `is-odd.dependencyCount` were both zero. With `-v`, both were one. The [flat reader](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/src/install/strategies/flat.ts#L18-L24) only reads the graph in verbose mode. [JSON consumers](https://github.com/pkg-size/pkg-size/issues/41) cannot infer dependency depth from directory nesting alone.

## Local package control

```sh
node dist/cli/index.js install . -p npm --json
npm pack . --ignore-scripts --json
node dist/cli/index.js install "$PWD/pkg-size-0.0.0-semantic-release.tgz" -p npm --json
```

The [relative spec](https://github.com/pkg-size/pkg-size/issues/39) returned `totalSize: 0` and `packages: []`. The [installer](https://github.com/pkg-size/pkg-size/blob/b5c94bc8aaae05769ad64e7d2f81b4945cc18df3/src/install/index.ts#L19-L35) changes the working directory before npm resolves `.`. The absolute tarball produced one package and `totalSize: 833678`, matching npm's `unpackedSize` for 18 files.

Compare against the same tarball rather than a fixed byte count: build outputs and published documentation can change. This trial did not cover workspace dependencies.

On 2026-12-12, adding `"prepare": "exit 1"` to the [local CLI fixture](../../tests/specs/cli.ts) caused `npm pack --ignore-scripts --pack-destination <directory>` with npm 10.9.3 to fail (`Expected: false`, `Received: true` for the CLI error check). The [consumer](../../src/install/consumer.ts) instead archives the publish file list directly. The fixture passes with failing `prepack`, `prepare` and `postinstall` scripts.
