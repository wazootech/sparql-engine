// Figure SVG generator for the README's size & memory comparison.
//
// Reads bench/size-data.json (from bench/measure-libs.ts),
// bench/memory-data.json (from bench/memory-probe.ts), and
// bench/closures-data.json (from bench/measure-closures.ts) and writes:
//
//   docs/assets/chart-library-size.svg
//   docs/assets/treemap-memory.svg
//   docs/assets/chart-closures.svg
//   docs/assets/treemap-submodules.svg
//
// Run: bun bench/treemap.ts

import process from "node:process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
interface Sized {
  name: string;
  bytes: number;
  children?: Sized[];
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* ------------------------------------------------------------------ */
/* Squarified treemap layout (Bruls, Huizing, van Wijk 2000)          */
/* ------------------------------------------------------------------ */

interface Placed {
  name: string;
  rect: Rect;
  color: string;
  valueText: string;
  children?: Placed[];
  /** panel renders a titled container (no fill rect) around its children. */
  panel?: string;
}

/** Engine identity → color. Colors are keyed by engine name, never by sort
 * position: wazoo is always green (the wazoo brand), oxigraph blue,
 * comunica orange — so in the size chart the biggest bundle (comunica) is
 * orange and wazoo's tiny footprint reads as the small green bar. */
const ENGINE_COLORS: Record<string, string> = {
  wazoo: "#2f9e44",
  oxigraph: "#1971c2",
  comunica: "#f08c00",
};

function worst(row: { bytes: number }[], rect: Rect): number {
  const total = row.reduce((s, i) => s + i.bytes, 0);
  const rowW = total / rect.h; // strip width (vertical slice)
  let worst = -Infinity;
  for (const item of row) {
    const w = item.bytes / rect.h;
    const ratio = Math.max(w / rowW, rowW / w);
    worst = Math.max(worst, ratio);
  }
  return worst;
}

function squarifyRow(
  row: { bytes: number }[],
  rect: Rect,
): { placed: Rect[]; remainder: Rect } {
  const total = row.reduce((s, i) => s + i.bytes, 0);
  if (rect.w >= rect.h) {
    const rowW = total / rect.h;
    const placed: Rect[] = [];
    let y = rect.y;
    for (const item of row) {
      const h = item.bytes / rowW;
      placed.push({ x: rect.x, y, w: rowW, h });
      y += h;
    }
    return {
      placed,
      remainder: { x: rect.x + rowW, y: rect.y, w: rect.w - rowW, h: rect.h },
    };
  }
  const rowH = total / rect.w;
  const placed: Rect[] = [];
  let x = rect.x;
  for (const item of row) {
    const w = item.bytes / rowH;
    placed.push({ x, y: rect.y, w, h: rowH });
    x += w;
  }
  return {
    placed,
    remainder: { x: rect.x, y: rect.y + rowH, w: rect.w, h: rect.h - rowH },
  };
}

function squarify(
  items: { name: string; bytes: number }[],
  rect: Rect,
): { name: string; rect: Rect }[] {
  // Normalize the item weights to the rect's pixel area so the squarified
  // rows tile it exactly.
  const total = items.reduce((s, i) => s + i.bytes, 0);
  const scale = total === 0 ? 1 : (rect.w * rect.h) / total;
  const scaled = items.map((item) => ({
    name: item.name,
    bytes: item.bytes * scale,
  }));
  const sorted = [...scaled].sort((a, b) => b.bytes - a.bytes);
  const result: { name: string; rect: Rect }[] = [];
  let remaining = { ...rect };
  let index = 0;
  while (index < sorted.length) {
    const row: { name: string; bytes: number }[] = [];
    row.push(sorted[index++]);
    while (index < sorted.length) {
      const current = worst(row, remaining);
      const extended = worst([...row, sorted[index]], remaining);
      if (extended <= current) {
        row.push(sorted[index++]);
      } else {
        break;
      }
    }
    const { placed, remainder } = squarifyRow(row, remaining);
    for (let i = 0; i < row.length; i++) {
      result.push({ name: row[i].name, rect: placed[i] });
    }
    remaining = remainder;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* SVG rendering                                                      */
/* ------------------------------------------------------------------ */

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1048576).toFixed(2)} MiB`;
  }
  return `${(bytes / 1024).toFixed(0)} KiB`;
}

function esc(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderNode(node: Placed, depth: number, parts: string[]): void {
  const { x, y, w, h } = node.rect;
  if (node.panel !== undefined) {
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" ` +
        `height="${h.toFixed(
          1,
        )}" fill="#f1f3f5" stroke="#dee2e6" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${(x + 6).toFixed(1)}" y="${(y + 16).toFixed(1)}" ` +
        `font-family="sans-serif" font-size="10" font-weight="bold" fill="#495057">` +
        `${esc(node.panel)}</text>`,
    );
    for (const child of node.children ?? []) {
      renderNode(child, depth + 1, parts);
    }
    return;
  }
  parts.push(
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" ` +
      `height="${h.toFixed(
        1,
      )}" fill="${node.color}" stroke="#ffffff" stroke-width="1"/>`,
  );
  const label = `${node.name} (${node.valueText})`;
  const fits = w > label.length * 5.5 && h > 12;
  if (fits) {
    parts.push(
      `<text x="${(x + w / 2).toFixed(1)}" y="${(y + h / 2 + 3).toFixed(1)}" ` +
        `text-anchor="middle" font-family="sans-serif" font-size="10" fill="#fff">` +
        `${esc(node.name)}<tspan x="${(x + w / 2).toFixed(1)}" dy="12" ` +
        `font-size="8" fill="#ffffffcc">${esc(node.valueText)}</tspan></text>`,
    );
  } else if (w > 2 && h > 2) {
    parts.push(
      `<text x="${(x + w / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" ` +
        `text-anchor="middle" font-family="sans-serif" font-size="8" fill="#495057">` +
        `${esc(label)}</text>`,
    );
  }
  for (const child of node.children ?? []) {
    renderNode(child, depth + 1, parts);
  }
}

function treemapSvg(
  title: string,
  subtitle: string,
  roots: Placed[],
  width = 720,
  height = 320,
): string {
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
      `font-family="sans-serif"><rect width="${width}" height="${height}" fill="#f8f9fa"/>`,
  );
  parts.push(
    `<text x="12" y="20" font-size="13" font-weight="bold" fill="#212529">` +
      `${esc(title)}</text>`,
  );
  parts.push(
    `<text x="12" y="34" font-size="9" fill="#868e96">${esc(subtitle)}</text>`,
  );
  for (const root of roots) {
    renderNode(root, 0, parts);
  }
  parts.push("</svg>");
  return parts.join("\n");
}

/* ------------------------------------------------------------------ */
/* Data -> placed trees                                               */
/* ------------------------------------------------------------------ */

/** sizeChart renders a horizontal bar chart of each engine's total installed
 * footprint — bar length ∝ total bytes, sorted ascending so wazoo's tiny
 * green bar reads first. Colors are engine identity (wazoo green, oxigraph
 * blue, comunica orange), never sort position. */
function sizeChart(): void {
  const data = JSON.parse(
    readFileSync(join(process.cwd(), "bench", "size-data.json"), "utf8"),
  ) as { engines: Sized[] };
  const total = data.engines.reduce((s, e) => s + e.bytes, 0);
  const entries = [...data.engines]
    .map((e) => ({ ...e, label: e.name }))
    .sort((a, b) => a.bytes - b.bytes);
  const max = Math.max(...entries.map((e) => e.bytes), 1);
  const width = 720;
  const height = 40 + entries.length * 34 + 14;
  const padL = 16;
  const padR = 250; // label column
  const barW = width - padL - padR;
  const barH = 18;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
      `font-family="sans-serif"><rect width="${width}" height="${height}" fill="#f8f9fa"/>`,
  );
  parts.push(
    `<text x="12" y="20" font-size="13" font-weight="bold" fill="#212529">` +
      `Library size on disk</text>`,
  );
  parts.push(
    `<text x="12" y="34" font-size="9" fill="#868e96">` +
      `Engine package footprint, excluding the shared JavaScript runtime — bar length ∝ ` +
      `total installed size (binary MiB)</text>`,
  );
  entries.forEach((entry, i) => {
    const y = 46 + i * 34;
    const len = Math.max((entry.bytes / max) * barW, 1);
    const share = ((entry.bytes / total) * 100).toFixed(1);
    const color = ENGINE_COLORS[entry.name] ?? "#1971c2";
    parts.push(
      `<rect x="${padL}" y="${y}" width="${len.toFixed(1)}" height="${barH}" ` +
        `fill="${color}" rx="2"/>`,
    );
    parts.push(
      `<text x="${padL + barW}" y="${(y + barH / 2 + 3).toFixed(1)}" ` +
        `text-anchor="end" font-family="sans-serif" font-size="10" fill="#212529">` +
        `${esc(entry.label)} — ${fmtBytes(
          entry.bytes,
        )} (${share}% of total)</text>`,
    );
  });
  parts.push("</svg>");
  writeFileSync(
    join(process.cwd(), "docs", "assets", "chart-library-size.svg"),
    parts.join("\n"),
  );
  console.log("wrote docs/assets/chart-library-size.svg");
}

function memoryTree(): Placed[] {
  const data = JSON.parse(
    readFileSync(join(process.cwd(), "bench", "memory-data.json"), "utf8"),
  ) as {
    engines: Record<
      string,
      { scan: { peakRss: number }; exists: { peakRss: number } }
    >;
  };
  const names = ["wazoo", "comunica", "oxigraph"];
  const workloads = ["scan", "exists"] as const;
  const labels: Record<string, string> = {
    scan: "full scan (55k rows materialized)",
    exists: "nested EXISTS",
  };
  const panelW = 348;
  const roots: Placed[] = [];
  for (let wi = 0; wi < workloads.length; wi++) {
    const wl = workloads[wi];
    const items = names.map((name) => ({
      name,
      bytes: data.engines[name][wl].peakRss,
      color: ENGINE_COLORS[name] ?? "#1971c2",
    }));
    const outer: Rect = { x: 12 + wi * panelW, y: 44, w: panelW - 6, h: 244 };
    const inner: Rect = {
      x: outer.x + 2,
      y: outer.y + 24,
      w: outer.w - 4,
      h: outer.h - 26,
    };
    const layout = squarify(items, inner);
    const children = layout.map((l) => ({
      name: l.name,
      rect: l.rect,
      color: items.find((i) => i.name === l.name)!.color,
      valueText: fmtBytes(data.engines[l.name][wl].peakRss),
    }));
    roots.push({
      name: labels[wl],
      rect: outer,
      color: "#f1f3f5",
      valueText: "",
      panel: labels[wl],
      children,
    });
  }
  return roots;
}

/* ------------------------------------------------------------------ */
/* Full-engine closure treemap (tree-shaken submodules)             */
/* ------------------------------------------------------------------ */

/** submoduleTree renders a treemap of the full-engine value-import closure
 * broken down by top-level module — the sizes of the tree-shaken submodules
 * that make up `@wazootech/sparql-engine` (the "." entrypoint of
 * bench/closures-data.json). Each tile is what a partial consumer avoids by
 * importing a subpath instead of the full engine. */
function submoduleTree(): Placed[] {
  const dataPath = join(process.cwd(), "bench", "closures-data.json");
  try {
    statSync(dataPath);
  } catch {
    return [];
  }
  const data = JSON.parse(readFileSync(dataPath, "utf8")) as {
    entries: { name: string; bytes: number; files: string[] }[];
  };
  const full = data.entries.find((e) => e.name === ".");
  if (full === undefined) return [];

  const MODULE_LABEL: Record<string, string> = {
    evaluator: "evaluator",
    parser: "parser",
    serialize: "serialize",
    store: "store",
    term: "term",
  };
  const byTop = new Map<string, { bytes: number; files: number }>();
  for (const file of full.files) {
    const norm = file.replaceAll("\\", "/");
    const parts = norm.split("/");
    // src/<module>/... is a module dir; src/<file>.ts is an entrypoint file.
    const top = parts.length > 2 ? parts[1] : "entrypoints";
    const cur = byTop.get(top) ?? { bytes: 0, files: 0 };
    cur.bytes += statSync(file).size;
    cur.files += 1;
    byTop.set(top, cur);
  }
  const ramp = [
    "#2f9e44",
    "#40c057",
    "#69db7c",
    "#8ce99a",
    "#b2f2bb",
    "#d3f9d8",
  ];
  const items = [...byTop.entries()]
    .map(([name, v]) => ({
      name: MODULE_LABEL[name] ?? name,
      bytes: v.bytes,
      files: v.files,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .map((item, i) => ({ ...item, color: ramp[i % ramp.length] }));

  const outer: Rect = { x: 12, y: 44, w: 696, h: 236 };
  const inner: Rect = {
    x: outer.x + 2,
    y: outer.y + 24,
    w: outer.w - 4,
    h: outer.h - 26,
  };
  const layout = squarify(items, inner);
  const children = layout.map((l) => {
    const item = items.find((i) => i.name === l.name)!;
    return {
      name: `${item.name} · ${item.files} file${item.files === 1 ? "" : "s"}`,
      rect: l.rect,
      color: item.color,
      valueText: fmtBytes(item.bytes),
    };
  });
  return [
    {
      name: `Full engine — ${fmtBytes(full.bytes)}`,
      rect: outer,
      color: "#f1f3f5",
      valueText: "",
      panel: `@wazootech/sparql-engine (full) — ${fmtBytes(full.bytes)}`,
      children,
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Per-entrypoint consumer closure bar chart                         */
/* ------------------------------------------------------------------ */

/** closuresChart renders a horizontal bar chart of the per-entrypoint
 * value-import closures from bench/closures-data.json (measure-closures.ts).
 * Returns true when the data file exists and the SVG was written. */
function closuresChart(): boolean {
  const dataPath = join(process.cwd(), "bench", "closures-data.json");
  try {
    statSync(dataPath);
  } catch {
    return false;
  }
  const data = JSON.parse(readFileSync(dataPath, "utf8")) as {
    entries: { name: string; bytes: number; files: string[] }[];
  };
  const SUBPATH_LABEL: Record<string, string> = {
    ".": "@wazootech/sparql-engine (full)",
    "./term": "@wazootech/sparql-engine/term",
    "./store": "@wazootech/sparql-engine/store",
    "./parser": "@wazootech/sparql-engine/parser",
    "./serialize": "@wazootech/sparql-engine/serialize",
  };
  const entries = [...data.entries]
    .map((e) => ({ ...e, label: SUBPATH_LABEL[e.name] ?? e.name }))
    .sort((a, b) => a.bytes - b.bytes);
  const max = Math.max(...entries.map((e) => e.bytes), 1);
  const width = 720;
  const height = 40 + entries.length * 34 + 14;
  const padL = 16;
  const padR = 250; // label column
  const barW = width - padL - padR;
  const barH = 18;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
      `font-family="sans-serif"><rect width="${width}" height="${height}" fill="#f8f9fa"/>`,
  );
  parts.push(
    `<text x="12" y="20" font-size="13" font-weight="bold" fill="#212529">` +
      `Per-entrypoint consumer closure</text>`,
  );
  parts.push(
    `<text x="12" y="34" font-size="9" fill="#868e96">` +
      `Value-import graph of what each subpath loads from the published package ` +
      `(type-only imports erased)</text>`,
  );
  entries.forEach((entry, i) => {
    const y = 46 + i * 34;
    const len = Math.max((entry.bytes / max) * barW, 1);
    parts.push(
      `<rect x="${padL}" y="${y}" width="${len.toFixed(1)}" height="${barH}" ` +
        `fill="#1971c2" rx="2"/>`,
    );
    parts.push(
      `<text x="${padL + barW}" y="${(y + barH / 2 + 3).toFixed(1)}" ` +
        `text-anchor="end" font-family="sans-serif" font-size="10" fill="#212529">` +
        `${esc(entry.label)} — ${fmtBytes(
          entry.bytes,
        )} (${entry.files.length} files)</text>`,
    );
  });
  parts.push("</svg>");
  writeFileSync(
    join(process.cwd(), "docs", "assets", "chart-closures.svg"),
    parts.join("\n"),
  );
  console.log("wrote docs/assets/chart-closures.svg");
  return true;
}

/* ------------------------------------------------------------------ */

sizeChart();

const memSvg = treemapSvg(
  "Peak resident memory during execution (10k-person graph)",
  "Isolated Bun subprocess per engine; peak process.memoryUsage().rss over 5 runs; every tile includes the shared ~51 MiB runtime and dataset baseline",
  memoryTree(),
  720,
  300,
);
writeFileSync(
  join(process.cwd(), "docs", "assets", "treemap-memory.svg"),
  memSvg,
);

closuresChart();

const submoduleSvg = treemapSvg(
  "Inside the full engine: the tree-shaken submodules",
  "Full-engine value-import closure from bench/closures-data.json, broken down by top-level module (area ∝ bytes) — each tile is what a subpath consumer avoids importing",
  submoduleTree(),
  720,
  300,
);
writeFileSync(
  join(process.cwd(), "docs", "assets", "treemap-submodules.svg"),
  submoduleSvg,
);

console.log(
  "wrote docs/assets/chart-library-size.svg, treemap-memory.svg, chart-closures.svg, treemap-submodules.svg",
);
