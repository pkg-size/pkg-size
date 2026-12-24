<p align="center">
	<br>
	<br>
	<img width="65%" src=".github/screenshot.png">
	<br>
	<br>
	<a href="https://npm.im/pkg-size"><img src="https://badgen.net/npm/v/pkg-size"></a>
	<a href="https://npm.im/pkg-size"><img src="https://badgen.net/npm/dm/pkg-size"></a>
	<a href="https://packagephobia.now.sh/result?p=pkg-size"><img src="https://packagephobia.now.sh/badge?p=pkg-size"></a>
	<br>
	<br>
	<i>Calculate the size of your npm package distribution</i>
</p>

Command-line tool to:
- Analyze the publish size of your npm package (what gets uploaded to npm)
- Measure the install size of any npm packages (including all dependencies)
- Compare browser bundle sizes for combinations of exports
- Update measurements in Markdown and check them in CI
- Analyze your existing `node_modules` directory

<sub>Support this project by ⭐️ starring and sharing it. [Follow me](https://github.com/privatenumber) to see what other cool projects I'm working on! ❤️</sub>

## 🚦 Quick Usage

Requires Node.js 22.22.2+ on 22.x, 24.15.0+ on 24.x, or 26 and newer.

### Analyze publish size

Curious how big your package is when published?

Analyze what will be published to npm:

```sh
pkg-size publish               # current directory
pkg-size publish ./package/path # specific path
```

**Order files by name:**
```sh
pkg-size publish --sort-by=name
```

**Show compressed sizes:**
```sh
pkg-size publish --size=gzip   # gzip compression
pkg-size publish --size=brotli # brotli compression
```

### Measure install size

Measure the combined size of one or more packages and their dependencies in a temporary project. Each installed copy counts once. A shared dependency is attributed to the first shortest dependency chain. `--verbose` changes the display only.

**Local directory:** Build first. `pkg-size install .` archives the files selected by `pkg-size publish` with the `package.json` on disk. It skips `prepack` and `prepare` and installs with lifecycle scripts disabled.

**Release tarball:** If your release process generates files or rewrites `workspace:` dependencies, run `pkg-size install ./package-1.0.0.tgz` on the archive it produced. Use the archive for bundled dependencies too. Directory measurements reject `bundleDependencies` or `bundledDependencies` set to `true` or a nonempty list because the file list alone would omit the bundled packages. Run this after packing. Calling `pack` from `prepack` can trigger the same hook again.

With `-p yarn`, `pkg-size` uses the Yarn executable on your path. It disables install scripts with `--ignore-scripts` on Yarn Classic. On Yarn 4 it skips the build step and uses the `node_modules` linker in the temporary project, without changing your checkout.

`pkg-size` uses your package manager's configured cache. With pnpm, registry-only `bundle` and `exports` queries can reuse linked dependencies across runs through [pnpm's global virtual store](https://pnpm.io/settings/node-modules#virtualstoretype). Queries that measure installed bytes use a project-local layout so the scanner can count the files. This includes Markdown queries that share an installation with an `install` marker.

**Measure install size:**
```sh
pkg-size install lodash                        # single package
pkg-size install . --json                      # current package
pkg-size install lodash @babel/core typescript # multiple packages
```

**Sort by:**
```sh
pkg-size install lodash --sort-by=name               # by name ascending
pkg-size install lodash --sort-by=size:desc,name:asc # by size desc, then name asc
```

**Group by:**
```sh
pkg-size install @babel/core --group-by=scope   # by npm scope (@babel, @types, etc.)
pkg-size install lodash react --group-by=license # by license type
pkg-size install lodash react --group-by=author  # by package author
pkg-size install lodash react --group-by=level   # by dependency depth (0=direct, 1=transitive, etc.)
```

### Measure a browser bundle

```sh
pkg-size exports date-fns@4.1.0 --json
pkg-size bundle 'date-fns@4.1.0{format,parse}' --json
pkg-size bundle 'date-fns@4.1.0{format,parse}' 'date-fns/locale{enUS,ja}'
pkg-size bundle 'react{useState}' 'react-dom/client{createRoot}'
pkg-size bundle . -i
```

Each argument describes one import. Use braces to select exports, including `{default}`, or omit them to measure the whole entry. `bundle` combines all imports into one bundle so shared code counts once. Repeated selections merge, and a whole entry includes all its exports. A version on one import applies to all imports from that package. Conflicting versions are an error.

**Quote arguments with braces in the shell.** Bash and zsh expand `date-fns{format,parse}` into two different package names before `pkg-size` runs.

For local packages, use `//` between the directory and its exported subpath. For example, `pkg-size bundle '.{format}' './/locale{ja}'` imports from the current package and its `./locale` entry. `./locale` alone refers to a package directory.

`bundle` and `exports` default to the current package. Both use Rolldown's browser import conditions and always leave Node.js built-ins like `fs` and `node:path` external. The size includes the emitted imports, but no polyfills. A successful measurement doesn't guarantee the package runs in a browser. Other unresolved imports fail the measurement.

`exports` lists the names Rolldown can discover statically, including `default`. CommonJS packages may expose only `default`. When you select named CommonJS exports, `bundle` warns and lists them in `unverifiedExports` on the affected entry. Rolldown can bundle a misspelled name without proving it exists at runtime. The subpath list expands wildcard patterns against installed files. It can include entries for other environments, so a listed subpath may not bundle for the browser.

`bundle` reports minified and gzip sizes by default. Use `--size brotli` for Brotli instead of gzip, or `--size raw` to skip compression. These options also apply in interactive mode.

JSON always includes `size` (minified bytes). It includes `sizeGzip` or `sizeBrotli` only when calculated. A single entry has `entry` and `exports` fields. Multiple entries put those fields in an `entries` array with one set of totals for the bundle.

`bundle --json` and `getBundleSize()` list external imports in `externalImports`. This sorted list includes static and dynamic imports from the emitted chunks. It can miss dependencies loaded at runtime, such as `createRequire(import.meta.url)('expect')`.

Each record in `modules` describes a package file that Rolldown retained:

- `path`: package name and file path, such as `date-fns/format.js`. Different installed versions can have the same path.
- `originalSize`: installed file size in bytes.
- `renderedSize`: UTF-8 bytes after tree shaking, before final minification, excluding Rolldown's file heading.
- `renderedExports`: export names Rolldown reports for that module.

To estimate a module's share of the rendered package code, divide its `renderedSize` by the sum of all `renderedSize` values. The sum excludes generated runtime code and can differ from `size`. Transforms and formatting also change byte counts, so subtracting `renderedSize` from `originalSize` does not measure dead code. To measure savings, compare `size` or `sizeGzip` for two import selections.

The Node API exposes `getExports(spec, { subpath })` and `getBundleSize(spec, { subpath, exports: ['format', 'parse'] })`. For literal braces in a subpath, use `getBundleSize('pkg', { subpath: './a{b}' })`. The CLI and Markdown reserve braces for export lists.

Pass `sizes: ['gzip', 'brotli']` to `getBundleSize` to measure both formats in one build, or `sizes: []` for minified bytes only.

#### Compare two imports

If you already import `format`, how much does adding `parse` cost?

```bash
# Compare the same release with and without parse
pkg-size compare 'date-fns@4.1.0{format}' 'date-fns@4.1.0{format,parse}' --json

# Compare two selections from an unpublished build
pkg-size compare '.{format}' '.{format,parse}' --size brotli
```

Pass one bundle selector per side. `compare` builds each selection as a consumer import and subtracts the baseline from the candidate. This counts shared code once. Matching package specs share one installation. Different specs install separately, so you can also compare releases.

Read `delta.size` for the change in minified bytes and `delta.sizeGzip` for gzip. Negative values mean savings. `--size brotli` replaces `sizeGzip` with `sizeBrotli`; `--size raw` skips compression.

`baseline` and `candidate` each include the resolved `version`, `entry`, `exports` (`"*"` for the whole entry), totals, `externalImports` and `warnings`. `contributors` lists up to five modules by `renderedSize`, with the remaining count in `omittedModules`. These are pre-minification sizes, not shares of the compressed change. The Node API returns the same result from `compareBundles(baseline, candidate, options)` and accepts `packageManager` and `sizes`.

#### Explore exports interactively

Run `pkg-size bundle date-fns -i` to explore one package. Each heading shows the import path, how many exports you selected, and their bundle size compared with all exports from that subpath. For example, `date-fns  1 of 250 exports selected  760 B / 71.8 kB`.

The footer measures all selected exports together, with the compressed size underneath. Subpaths can share code, so their individual sizes may not add up to the combined size. While `…` appears beside the total, the previous measurement stays visible.

- Use the arrow keys to move and Space to select or deselect an export.
- Press `m` to switch between minified (default) and unminified output. The picker rebuilds your selection and recalculates the compressed size.
- Press Tab or Shift+Tab to jump between subpath headings. Press Enter to expand or collapse a section without changing its selection.
- Press Space on a heading to select every export in that subpath, including any hidden by a filter. If all are selected, Space clears that subpath.
- Press `/` to filter subpaths and already loaded exports. Press Esc to clear the filter.
- Press `q` to print the selected imports and their combined size.

With piped input or output, use space-separated export numbers to toggle selections, `/text` to filter, `/` to clear, `paths` to list subpaths, `cd ./format` or `cd .` to switch entries, and `q` to finish.

### Update Markdown measurements

Put measurements between HTML comments in Markdown. Examples in code spans and code blocks stay unchanged.

```md
Install: <!-- pkg-size install react react-dom -->?<!-- /pkg-size -->
Bundle: <!-- pkg-size bundle date-fns@4.1.0{format,parse} date-fns/locale{ja} --size gzip -->?<!-- /pkg-size -->
```

Pass one or more files to `markdown`. Only the plain command writes files.

```bash
# Preview each changed marker, with its line number and old and new values
pkg-size markdown ./README.md ./docs/sizes.md --preview

# Apply the changes
pkg-size markdown ./README.md ./docs/sizes.md

# Fail CI on stale measurements and print a read-only JSON report
pkg-size markdown ./README.md ./docs/sizes.md --check --json
```

`--json` reports `stale` and every marker's `file`, `line`, `query`, `previous`, `replacement`, `bytes` and `warnings`. `--check` works alone or with either preview format. Stale values cause a nonzero exit only with `--check`.

File paths and package paths are relative to the working directory. Marker arguments are whitespace-separated and do not use a shell. Identical queries run once across all files. `install` and `bundle` markers share an installation when they use the same package manager and package specs in the same order. Markers with the same bundle selectors share one build across compression formats.

Use `install` for installed bytes, `analyze` for an existing project's dependencies, or `bundle` for minified output (`--size gzip` or `--size brotli` for compression). A `publish` marker measures the local tarball. Add `--size raw`, `--size gzip`, or `--size brotli` to sum individual file sizes instead. `publish` markers for the same directory share one file list across all Markdown files. Only a plain `publish` marker requires a tarball.

Pin registry versions to keep the direct packages fixed. The temporary project resolves transitive dependencies independently of your checkout's lockfile. For comparisons, use the same package manager version and platform.

`publish` normalizes archive timestamps, so checking out the same files at a different time won't change the estimate. The release tarball can still differ. If a local `publish` or `install` measurement includes the Markdown file itself, `markdown` warns because updating the text can change the next measurement. Put those markers in a file outside the published file list for a stable check.

### Analyze existing node_modules

Analyze an existing `node_modules` directory. A missing project path, an uninstalled project with declared dependencies, or an installation containing only links to external packages produces an error instead of a misleading zero.

```sh
pkg-size analyze                  # current directory
pkg-size analyze ./path/to/project # specific path
```

Supports the same `--sort-by` and `--group-by` options as the `install` command.

## ⚙️ CLI Options

### Global options

#### -h, --help
Display help message

#### --version
Display version number

### JSON output

Put `--json` after `publish`, `install`, `analyze`, `bundle`, `compare`, `exports` or `markdown`. For example, `pkg-size publish --json` measures the current package. Sizes are in bytes.

For `publish`, compare `tarballSize` for the archive or sum the selected field in `files`: `size` by default, `sizeGzip` for `--size gzip`, or `sizeBrotli` for `--size brotli`. Unrequested fields contain `0`. For `install` and `analyze`, compare `totalSize`. Adding each package's `dependencySize` would count shared dependencies more than once.

<details>
<summary><h3><code>publish</code> options</h3></summary>

#### --size \<type\>
Size type to display. Options: `raw`, `gzip`, or `brotli`. (default: `raw`)

#### -s, --sort-by \<property\>
Sort list by `name` or `size` (default: `size`)

#### -i, --ignore-files \<glob\>
Exclude matching files from the file list, file size total, and tarball estimate.

<hr>
</details>

<details>
<summary><h3><code>analyze</code> options</h3></summary>

#### -s, --sort-by \<criteria\>
Sort by one or more properties with optional direction. Format: `property:direction` (comma-separated).

Properties: `name`, `version`, `size`, `license`, `author`, `dependencySize`, `dependencyCount`

Directions: `asc` (ascending), `desc` (descending). Default direction is `asc` when omitted.

Default: `size:desc,name:asc`

Examples:
- `--sort-by=name` - sort by name ascending
- `--sort-by=size:desc` - sort by size descending
- `--sort-by=size:desc,name:asc` - sort by size desc, then name asc for ties

#### --group-by \<type\>
Group packages by `scope`, `license`, `author`, or `level`. Scoped packages (e.g., `@babel/core`) are grouped under their organization. License and author information is extracted from package.json. Level groups by dependency depth (0 = direct dependency, 1 = transitive, etc.).

**How `--group-by` and `--sort-by` interact:**
- If `--sort-by` starts with `size`, groups are sorted by their total size
- Otherwise, groups are sorted alphabetically by group name
- Packages within each group are always sorted by the full `--sort-by` criteria

```sh
--group-by=author --sort-by=size:desc  # Groups by total size, packages by size
--group-by=license --sort-by=name      # Groups alphabetically, packages by name
```

<hr>
</details>

<details>
<summary><h3><code>install</code> options</h3></summary>

Supports the same options as `analyze`, plus:

#### -p, --package-manager \<manager\>
Use `-p` or the Node API's `packageManager` option to choose `npm`, `pnpm`, or `yarn`.

By default, `pkg-size` searches from the working directory up to the Git repository root or filesystem root. In each directory, a supported `packageManager` declaration takes precedence over lockfiles. If lockfiles identify different managers or the search finds no match, `pkg-size` uses the invoking manager (`npm_config_user_agent`) or falls back to npm.

`install --json` and `getInstallSize()` report the host platform, architecture and Node.js version. They include `packageManagerVersion` when pnpm records it in the installation metadata. The project's declared version can differ from the executable that ran.

<hr>
</details>


## 👷‍♂️ Node.js API

### getPackageSize

Analyze the publish size of a local package:

```js
import { getPackageSize } from 'pkg-size'

// Get the package size of the current working directory
const result = await getPackageSize(process.cwd())

// With options
const resultWithOptions = await getPackageSize('/path/to/package', {
    sizes: ['size', 'gzip', 'brotli'],
    ignoreFiles: '*.map'
})
```

#### Types
```ts
type FileEntry = {
    path: string
    size: number
    sizeGzip: number
    sizeBrotli: number
}

type PackageSizeResult = {
    packagePath: string
    tarballSize: number
    files: FileEntry[]
    privatePackage: boolean
}

type PackageSizeOptions = {
    // default: ['size', 'gzip']
    sizes?: ('size' | 'gzip' | 'brotli')[]
    ignoreFiles?: string
}

function getPackageSize(
    packagePath: string,
    options?: PackageSizeOptions
): Promise<PackageSizeResult>
```

### getInstallSize

Measure the install size of npm packages (including all dependencies):

```js
import { getInstallSize } from 'pkg-size'

// Single package
const result = await getInstallSize(['lodash'])

// Multiple packages
const multiResult = await getInstallSize(['lodash', 'react', '@babel/core'])

// Also accepts space-delimited string
const stringResult = await getInstallSize('lodash react')
```

#### Types
```ts
type PackageFile = {
    path: string
    size: number
}

type InstalledPackage = {
    name: string
    version: string
    size: number
    files: PackageFile[]
    license?: string
    author?: {
        name?: string
        email?: string
        url?: string
    }
    installedBy: {
        name: string
        version: string
    }[]
    level: number // 0 = direct dependency, 1+ = transitive
    path: string
    dependencySize: number
    dependencyCount: number
}

type InstallSizeResult = {
    packages: InstalledPackage[]
    totalSize: number
    installTime: number
    packageManager: string
    environment: {
        platform: string
        architecture: string
        nodeVersion: string
        packageManagerVersion?: string
    }
}

type InstallSizeOptions = {
    // auto-detected by default
    packageManager?: 'npm' | 'pnpm' | 'yarn'
    // defaults to os.tmpdir()
    tempDirectory?: string
}

function getInstallSize(
    packages: string | string[],
    options?: InstallSizeOptions
): Promise<InstallSizeResult>
```

### analyzeNodeModules

Analyze an existing `node_modules` directory:

```js
import { analyzeNodeModules } from 'pkg-size'

// Analyze current directory's node_modules
const result = await analyzeNodeModules(process.cwd())

// Analyze specific project path
const otherResult = await analyzeNodeModules('/path/to/project')
```

#### Types
```ts
type PackageFile = {
    path: string
    size: number
}

type InstalledPackage = {
    name: string
    version: string
    size: number
    files: PackageFile[]
    license?: string
    author?: {
        name?: string
        email?: string
        url?: string
    }
    installedBy: {
        name: string
        version: string
    }[]
    level: number // 0 = direct dependency, 1+ = transitive
    path: string
    dependencySize: number
    dependencyCount: number
}

type NodeModulesAnalysis = {
    packages: InstalledPackage[]
    totalSize: number
}

function analyzeNodeModules(
    projectPath: string
): Promise<NodeModulesAnalysis>
```
