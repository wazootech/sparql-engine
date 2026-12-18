#!/usr/bin/env bash
# Throwaway #164 experiment. Run from the engine root.
set -eu
source_file=test/indexeddb-prototype/browser.ts
temp=$(mktemp -d)
trap 'rm -f "$temp/browser.js" "$temp/tsconfig.json"; rmdir "$temp"' EXIT
export IDB_BUNDLE="$temp/browser.js"
if [ -n "${WORLDS_DIR:-}" ]; then
  printf '{"extends":"%s/tsconfig.json","compilerOptions":{"paths":{"@/*":["%s/src/*"],"@wazootech/worlds-indexeddb/rdfjs-store":["%s/packages/indexeddb/dist/rdfjs-store.js"]}}}\n' "$PWD" "$PWD" "$WORLDS_DIR" > "$temp/tsconfig.json"
  bun build "$source_file" --target=browser --tsconfig-override="$temp/tsconfig.json" --outfile="$IDB_BUNDLE"
else
  bun build "$source_file" --target=browser --outfile="$IDB_BUNDLE"
fi
bun test/indexeddb-prototype/adapter.ts
bun test test/parity/parity-update.test.ts
bun run test:w3c
bun run test:sparql12
