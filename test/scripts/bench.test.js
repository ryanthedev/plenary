import { describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBenchmarks, formatMarkdown } from "../../scripts/bench.js";

function assertStats(stats) {
  expect(stats).toBeDefined();
  expect(stats.n).toBeGreaterThan(0);
  for (const k of ["min", "p50", "p95", "p99", "max", "mean"]) {
    expect(typeof stats[k]).toBe("number");
    expect(Number.isFinite(stats[k])).toBe(true);
    expect(stats[k]).toBeGreaterThanOrEqual(0);
  }
  expect(stats.min).toBeLessThanOrEqual(stats.p50);
  expect(stats.p50).toBeLessThanOrEqual(stats.p95);
  expect(stats.p95).toBeLessThanOrEqual(stats.p99);
  expect(stats.p99).toBeLessThanOrEqual(stats.max);
}

// Above the 10 s that a quick run may take (asserted below), so that on a busy machine that limit decides, not the 5 s default.
const RUN_TIMEOUT_MS = 20_000;
const UI_AST_OPERATIONS = ["validateUiAst", "resolveUiAst", "mergeUiAst", "emitHtmlCss", "emitReactTailwind", "buildChildrenMap"];

function assertReportShape(report) {
  expect(report.meta).toBeDefined();
  expect(typeof report.meta.platform).toBe("string");
  expect(typeof report.meta.arch).toBe("string");
  expect(typeof report.meta.bunVersion).toBe("string");
  expect(Number.isFinite(report.meta.loadAverage)).toBe(true);
  expect(typeof report.meta.timestamp).toBe("string");
  expect(Number.isFinite(report.meta.totalDurationMs)).toBe(true);
  expect(Number.isFinite(report.meta.memory.rssDeltaBytes)).toBe(true);

  // Section 1: Core Render & Spatial Index
  expect(report.renderSpatial.map(r => r.elements)).toEqual([1_000, 10_000, 25_000]);
  for (const r of report.renderSpatial) {
    assertStats(r.coldPaint);
    assertStats(r.warmPanZoom);
    assertStats(r.editRepaint);
    assertStats(r.hitTest.spatial);
    assertStats(r.hitTest.linear);
    expect(Number.isFinite(r.hitTest.speedupP50)).toBe(true);
    expect(r.hitTest.speedupP50).toBeGreaterThan(0);
    expect(typeof r.budgets.warmPan60Hz).toBe("boolean");
    expect(typeof r.budgets.warmPan120Hz).toBe("boolean");
  }

  // Section 2: Protocol & F9 Snapshot
  const ps = report.protocolSnapshot;
  expect(ps.roomThroughput.opsPerSec).toBeGreaterThan(0);
  expect(ps.roomThroughput.acks).toBeGreaterThan(0);
  expect(ps.roomThroughput.refused).toBe(0);
  assertStats(ps.roomThroughput.latencyMs);
  expect(ps.recordsIncremental.comments).toBeGreaterThanOrEqual(1_000);
  assertStats(ps.recordsIncremental.coldFullRebuildMs);
  assertStats(ps.recordsIncremental.warmIncrementalMs);
  expect(ps.recordsIncremental.speedupP50).toBeGreaterThan(1);

  expect(ps.f9Snapshots.map(s => s.elements)).toEqual([1_000, 10_000]);
  for (const s of ps.f9Snapshots) {
    expect(s.rawBytes).toBeGreaterThan(s.gzipBytes);
    expect(s.compressionRatio).toBeGreaterThan(1);
    assertStats(s.jsonEncode);
    assertStats(s.gzip);
    assertStats(s.gunzip);
    assertStats(s.jsonDecode);
  }

  // Section 3: Presence Interpolation
  expect(report.presence.map(p => p.peers)).toEqual([50, 200]);
  for (const p of report.presence) {
    expect(p.sinkCount).toBeGreaterThan(0);
    assertStats(p.stepMs);
    expect(Number.isFinite(p.pctOf120HzBudgetP95)).toBe(true);
    expect(typeof p.pass120Hz).toBe("boolean");
  }

  // Section 4: Critical Hotspots & Memory
  expect(report.hotspots).toBeDefined();
  assertStats(report.hotspots.bindingSnap.latencyMs);
  assertStats(report.hotspots.labelLookup.latencyMs);
  assertStats(report.hotspots.elementClone.latencyMs);
  assertStats(report.hotspots.presenceCoalescer.latencyMs);
  expect(report.hotspots.bindingSnap.hits).toBeGreaterThan(0);
  expect(report.hotspots.labelLookup.found).toBeGreaterThan(0);
  expect(report.hotspots.elementClone.clonesPerSec).toBeGreaterThan(0);
  expect(Number.isFinite(report.hotspots.memory.spatialIndex10kBytes)).toBe(true);
  expect(Number.isFinite(report.hotspots.memory.editRepaint25kHeapBytesPerOp)).toBe(true);
  expect(report.hotspots.memory.spatialIndex10kCells).toBeGreaterThan(1_000);

  // Section 5: Styled Paint, UI-AST & Layout Pipelines
  const ui = report.uiPipelines;
  expect(ui.styledPaint.styledElements).toBe(600);
  expect(ui.styledPaint.clippingFrames).toBe(200);
  expect(ui.styledPaint.displayItems).toBeGreaterThan(600);
  for (const op of ["coldPaint", "warmPan"]) {
    assertStats(ui.styledPaint[op]);
    expect(ui.styledPaint.budgets[op]).toEqual({ hz60: ui.styledPaint[op].p95 < 16.67, hz120: ui.styledPaint[op].p95 < 8.33 });
  }
  expect(ui.uiAst.map(r => r.nodes)).toEqual([50, 200, 500]);
  for (const r of ui.uiAst) {
    expect(Object.keys(r.operations)).toEqual(UI_AST_OPERATIONS);
    for (const stats of Object.values(r.operations)) assertStats(stats);
  }
  expect(ui.layoutChanges.map(r => r.frames)).toEqual([50, 200]);
  for (const r of ui.layoutChanges) {
    expect(r.changed).toBeGreaterThan(0);
    assertStats(r.latencyMs);
  }
  expect(ui.layoutCheck.elements).toBe(200);
  expect(ui.layoutCheck.mode).toBe("ui-mock");
  expect(ui.layoutCheck.clashes).toBeGreaterThan(0);
  assertStats(ui.layoutCheck.latencyMs);
}

/** Each added workload has a row with its sample count, p50 and p95. */
function assertPipelineMarkdown(md, report) {
  const ms = v => `${v >= 10 ? v.toFixed(2) : v.toFixed(3)} ms`;
  const row = (start, s) => expect(md).toContain(`${start} | ${s.n} | ${ms(s.p50)} | ${ms(s.p95)} |`);
  const ui = report.uiPipelines;
  expect(md).toContain("## 5. Styled Paint, UI-AST & Layout Pipelines");
  row("| Cold paint (fresh Doc)", ui.styledPaint.coldPaint);
  row("| Warm pan", ui.styledPaint.warmPan);
  for (const r of ui.uiAst) for (const [name, s] of Object.entries(r.operations)) row(`| ${r.nodes} | \`${name}\``, s);
  for (const r of ui.layoutChanges) row(`| \`layoutChanges\` | ${r.frames} nested frames (${r.elements} els)`, r.latencyMs);
  row("| `checkBoardLayout` (`ui-mock`) | 200 els", ui.layoutCheck.latencyMs);
  expect(md).toContain("60 Hz (16.67 ms) | 120 Hz (8.33 ms)");
  expect(md).toContain("### Missed Targets");
}

describe("scripts/bench.js", () => {
  test("programmatic runBenchmarks({ quick: true }) produces complete valid report and markdown", () => {
    const t0 = performance.now();
    const report = runBenchmarks({ quick: true });
    const elapsedMs = performance.now() - t0;

    expect(report.meta.mode).toBe("quick");
    expect(elapsedMs).toBeLessThan(10_000);
    assertReportShape(report);

    const md = formatMarkdown(report);
    expect(md).toContain("# Plenary Performance Benchmark Report");
    expect(md).toContain("## 1. Core Render & Spatial Index");
    expect(md).toContain("## 2. Protocol & F9 Snapshot");
    expect(md).toContain("## 3. Presence Interpolation");
    expect(md).toContain("## 4. Critical Hotspots & Memory");
    expect(md).toContain("MemoryLog");
    expect(md).toContain("bun scripts/bench.js --out docs/benchmarks/report.md");
    assertPipelineMarkdown(md, report);

    // Before & after: only between runs that can be compared, and a missed goal is said to be missed.
    const baseline = { ...structuredClone(report), revision: "abc1234", note: "" };
    const same = formatMarkdown(report, baseline);
    expect(same).toContain("Baseline: revision `abc1234`");
    expect(same).toContain("| **1.0×** | 5× | MISSED |");
    expect(same).toContain("- `mergeUiAst`, 500 nodes: 1.0× faster, goal 10×");
    for (const stats of Object.values(baseline.uiPipelines.uiAst[2].operations)) stats.p50 = 1e6;
    expect(formatMarkdown(report, baseline)).toContain("| 10× | MET |");
    baseline.meta.cpuModel = "another";
    expect(formatMarkdown(report, baseline)).toContain("Not compared with the baseline of `abc1234`: this run differs in cpuModel.");
    expect(formatMarkdown(report, null)).toContain("No baseline run to compare with.");

    // A run over budget says so.
    const slow = structuredClone(report);
    slow.uiPipelines.styledPaint.coldPaint.p95 = 9;
    slow.uiPipelines.uiAst[2].operations.emitHtmlCss.p50 = 6;
    slow.uiPipelines.uiAst[2].operations.mergeUiAst.p95 = 8.33;      // a budget must be beaten, not met
    slow.renderSpatial[2].editRepaint.p95 = 9.5;
    slow.renderSpatial[2].budgets.editRepaint120Hz = false;
    const slowMd = formatMarkdown(slow, null);
    expect(slowMd).toContain("- Styled cold paint: p95 9.000 ms, not under 8.33 ms");
    expect(slowMd).toContain("- `emitHtmlCss`, 500 nodes: p50 6.000 ms, not under 5 ms");
    expect(slowMd).toContain("- `mergeUiAst`, 500 nodes: p95 8.330 ms, not under 8.33 ms");
    expect(slowMd).toContain("In this run its p95 was 9.500 ms: **over** the 120 Hz budget.");
  }, RUN_TIMEOUT_MS);

  test("CLI --quick --json --out exits 0 with valid JSON and markdown file", () => {
    const dir = mkdtempSync(join(tmpdir(), "plenary-bench-"));
    const outPath = join(dir, "report.md");
    try {
      const res = spawnSync(process.execPath, ["scripts/bench.js", "--quick", "--json", "--out", outPath], {
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      const parsed = JSON.parse(res.stdout);
      assertReportShape(parsed);

      const md = readFileSync(outPath, "utf8");
      expect(md).toContain("# Plenary Performance Benchmark Report");
      expect(md).toContain("| 25,000 |");
      expect(md).toContain("| 200 |");
      assertPipelineMarkdown(md, parsed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, RUN_TIMEOUT_MS);

  test("CLI exits 2 on usage errors without raw stack trace", () => {
    const badFlag = spawnSync(process.execPath, ["scripts/bench.js", "--bogus"], { encoding: "utf8" });
    expect(badFlag.status).toBe(2);
    expect(badFlag.stderr).toContain("Unknown flag: --bogus");
    expect(badFlag.stderr).not.toContain("at parseArgs");

    const badOut = spawnSync(process.execPath, ["scripts/bench.js", "--out", "--json"], { encoding: "utf8" });
    expect(badOut.status).toBe(2);
    expect(badOut.stderr).toContain("--out requires a file path");
    expect(badOut.stderr).not.toContain("at parseArgs");
  });
});
