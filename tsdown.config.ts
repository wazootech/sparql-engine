import { defineConfig } from "tsdown";

// One entry per distinct source file. `./term` and `./data-model` export the
// same file, so they share `dist/term.*`: building it twice under two names
// drops the types of one of them.
export default defineConfig({
  entry: {
    index: "src/mod.ts",
    term: "src/term/public.ts",
    store: "src/store/memory-store.ts",
    parser: "src/parser/mod.ts",
    serialize: "src/serialize/mod.ts",
  },
  format: "esm",
  platform: "neutral",
  target: "es2022",
  dts: true,
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
});
