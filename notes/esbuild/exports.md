# Export selection

Bundle the selection together. Adding individual sizes overstates the cost when exports share code.

Verified 2026-12-12 with esbuild 0.27.0, date-fns 4.1.0 and Node 22.18.0. In a fresh directory with those versions installed and `esbuild` on `PATH`, run:

```sh
for names in format parse format,parse; do
  echo "export { $names } from 'date-fns'" | esbuild --bundle --format=esm --minify | wc -c
done
```

The minified ESM outputs were 19,864, 30,627 and 40,366 bytes respectively. Adding `parse` to `format` cost 20,502 bytes, 10,125 fewer than the standalone `parse` bundle. Re-exporting the selected names keeps them observable without calling package code.

## Discovery and subpaths

```sh
for entry in "export * from 'date-fns'" "export {format} from 'date-fns/format'" "export {format} from 'date-fns'"; do
  echo "$entry" | esbuild --bundle --format=esm --minify --metafile=meta.json --outfile=out.js --log-level=error
  jq -c '.outputs["out.js"]|[.bytes,(.exports|length)]' meta.json
done
```

Output pairs are bytes and export count:

```text
[73034,250]
[19863,1]
[19864,1]
```

The star entry exposed 250 names for this ESM package. It cannot establish whether a default export exists: [star re-exports omit `default`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/export#re-exporting_aggregating). The two single-export queries differed by one byte. Preserve the requested import path when measuring. This experiment does not establish discovery coverage for CommonJS or conditional exports.
