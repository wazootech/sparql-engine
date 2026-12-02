import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

/** PackedFile is one file of the npm package, as `npm pack` lists it. */
interface PackedFile {
  path: string;
  size: number;
}

/**
 * measureWazooPackage sizes the npm package from `npm pack`'s own file list, so
 * it counts exactly what ships. It needs a current `dist/` (`bun run build`).
 * Build hashes are dropped from the names so the chart is stable.
 */
export function measureWazooPackage() {
  const listing = execSync("npm pack --dry-run --json --ignore-scripts", {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [{ files }] = JSON.parse(listing) as [{ files: PackedFile[] }];
  const children = files
    .map(({ path, size }) => ({
      name: path.replace(/-[\w-]{8}(\.d\.ts|\.js)$/, "$1"),
      bytes: size,
    }))
    .sort((a, b) => b.bytes - a.bytes);
  const contents = Buffer.concat(files.map(({ path }) => readFileSync(path)));
  return {
    artifact: {
      name: "wazoo",
      bytes: children.reduce((sum, child) => sum + child.bytes, 0),
      children,
    },
    gzipBytes: gzipSync(contents).byteLength,
    files: files.length,
  };
}
