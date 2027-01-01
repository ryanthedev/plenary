# Plenary Performance Benchmark Report

> Reproducible, zero-dependency micro- and macro-benchmarks covering Core Render & Spatial Index, Protocol & F9 Snapshots, and Real-Time Presence Interpolation.

## Summary Highlights

- **10,000-element warm pan/zoom**: **0.042 ms** p50 / **0.087 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **478.23×** faster than linear scan.
- **25,000-element warm pan/zoom**: **0.066 ms** p50 / **0.132 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **637.69×** faster than linear scan.
- **Protocol `Room` throughput**: **193,245 ops/s** (0.004 ms p50 / 0.005 ms p95 per op; 3,200 acks, 0 refused; in-memory `MemoryLog`, single connection).
- **`Replica.recordsState()` incremental cache**: **12.2×** faster than cold cache on 1,200 comments (400 threads, 1 pending op).
- **F9 Snapshot (10,000 elements)**: **5.02 MiB** raw JSON → **287.7 KiB** gzip (**17.88×** ratio, **94.4%** smaller); gzip in **14.90 ms**, gunzip in **2.001 ms**.
- **Presence overlay frame (`step() + view()`, 200 concurrent peers + live strokes)**: **29.3 µs** p50 / **46.8 µs** p95 per frame (**0.56%** of 120 Hz budget).

## Environment

| Property | Value |
| :--- | :--- |
| Platform / Arch | `darwin/arm64` |
| CPU | Apple M2 Max (12 logical cores) |
| System Load at Start (1 min average) | 5.84 |
| System Memory | 64.00 GiB |
| Runtime | Bun `1.4.5` |
| Git Commit | `2a915e9` |
| Timestamp (UTC) | `2027-01-01T14:05:06.400Z` |
| Benchmark Mode | `full` (4088.6 ms wall time) |
| Process Memory Delta (post-GC) | RSS 76.38 MiB (13.02 MiB → 89.39 MiB), Heap 7.56 MiB |

---

## 1. Core Render & Spatial Index

Deterministic mixed-element boards (rectangles, ellipses, diamonds, bound & unbound arrows, container & standalone text labels, frames, pressure freedraw) rendered into a `1280×800` viewport. Frame budgets: **60 Hz = 16.67 ms**, **120 Hz = 8.33 ms** (**p95** must be under it). Cells marked `—` for p99 indicate sample size `n < 100`.

### Paint & Repaint Latency

| Elements | Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| 1,000 | Cold paint (fresh Doc) | 15 | 0.653 ms | 0.974 ms | — | 0.467 ms | 1.070 ms | 0.661 ms | PASS | PASS |
| 1,000 | Warm pan/zoom (~40 visited) | 100 | 0.094 ms | 0.205 ms | 0.818 ms | 0.054 ms | 1.817 ms | 0.124 ms | PASS | PASS |
| 1,000 | 1-element edit repaint | 100 | 0.104 ms | 0.195 ms | 0.818 ms | 0.088 ms | 2.010 ms | 0.147 ms | PASS | PASS |
| 10,000 | Cold paint (fresh Doc) | 15 | 3.028 ms | 4.715 ms | — | 2.536 ms | 5.231 ms | 3.329 ms | PASS | PASS |
| 10,000 | Warm pan/zoom (~43 visited) | 100 | 0.042 ms | 0.087 ms | 0.522 ms | 0.022 ms | 1.002 ms | 0.061 ms | PASS | PASS |
| 10,000 | 1-element edit repaint | 100 | 0.044 ms | 0.057 ms | 0.060 ms | 0.037 ms | 0.064 ms | 0.045 ms | PASS | PASS |
| 25,000 | Cold paint (fresh Doc) | 7 | 7.231 ms | 9.609 ms | — | 6.939 ms | 10.07 ms | 7.759 ms | PASS | FAIL |
| 25,000 | Warm pan/zoom (~48 visited) | 100 | 0.066 ms | 0.132 ms | 0.608 ms | 0.037 ms | 1.332 ms | 0.087 ms | PASS | PASS |
| 25,000 | 1-element edit repaint | 30 | 0.073 ms | 0.087 ms | — | 0.063 ms | 0.115 ms | 0.075 ms | PASS | PASS |

> **Note on 25,000-element 1-element edit repaint**: `Doc.apply()` patches in-place edits directly into `doc._sorted` and records a bounded dirty-edit log, letting `SpatialIndex` update only the modified element (with the labels and arrows bound to it, and any elbow routes it may block) instead of rebuilding all 25,000 elements. In this run its p95 was 0.087 ms: inside the 120 Hz budget.

### Spatial `hitTest` vs Linear Scan

| Elements | n | Avg Checked | Spatial p50 | Spatial p95 | Spatial p99 | Linear p50 | Linear p95 | Speedup (p50) | Speedup (mean) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 100 | 4 | 0.005 ms | 0.020 ms | 0.061 ms | 0.160 ms | 0.360 ms | **34.76×** | 22.66× |
| 10,000 | 100 | 4 | 0.003 ms | 0.011 ms | 0.013 ms | 1.243 ms | 1.592 ms | **478.23×** | 316.73× |
| 25,000 | 100 | 12 | 0.005 ms | 0.009 ms | 0.014 ms | 3.507 ms | 4.270 ms | **637.69×** | 573.47× |

---

## 2. Protocol & F9 Snapshot

### `Room` Op Sequencing Throughput

> **Scope**: In-memory `MemoryLog`, `auto: false` (no periodic checkpoints), single writer connection, no broadcast fan-out. All ops are pre-built before timing and verified (`3,200` acks, `0` refused).

| Throughput Ops | Latency n | Throughput | p50 | p95 | p99 | min | max | mean |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | 1000 | **193,245 ops/s** | 0.004 ms | 0.005 ms | 0.009 ms | 0.003 ms | 0.021 ms | 0.004 ms |

### `Replica.recordsState()` Incremental Cache

Dataset: **400 threads** / **1,200 comments** with reactions. Both paths execute the exact same 1-pending-op overlay branch and differ only in per-thread JSON cache state.

| Path | n | p50 | p95 | p99 | min | max | mean | Speedup |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold cache (first call after snapshot) | 100 | 0.200 ms | 0.287 ms | 0.850 ms | 0.174 ms | 0.891 ms | 0.221 ms | 1.00× |
| Warm incremental cache (1 pending op) | 100 | 0.016 ms | 0.021 ms | 0.024 ms | 0.015 ms | 0.031 ms | 0.017 ms | **12.2×** (12.87× mean) |

### F9 Snapshot Codec & Compression (`Bun.gzipSync`)

| Elements | n | Raw JSON | Gzipped | Ratio | Savings | JSON Encode (p50 / p95) | Gzip (p50 / p95) | Gunzip (p50 / p95) | JSON Decode (p50 / p95) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 30 | 514.4 KiB | 30.3 KiB | **16.96×** | 94.1% | 1.649 ms / 1.741 ms | 1.465 ms / 1.646 ms | 0.218 ms / 0.258 ms | 0.754 ms / 0.866 ms |
| 10,000 | 15 | 5.02 MiB | 287.7 KiB | **17.88×** | 94.4% | 16.51 ms / 17.52 ms | 14.90 ms / 15.30 ms | 2.001 ms / 2.363 ms | 7.296 ms / 8.445 ms |

---

## 3. Presence Interpolation

Concurrent remote editors with actively moving cursors and live freedraw stroke previews. Each timed frame executes `presence.step(8.33)` + `presence.view()` (full overlay frame cost at **120 Hz**, remote target updates at ~20 Hz).

| Concurrent Peers | n | Cursors + Previews | p50 (µs / ms) | p95 (µs / ms) | p99 (µs / ms) | mean (µs) | % of 120 Hz Budget (p50 / p95) | 120 Hz |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | 300 | 50 + 50 | 14.9 µs (0.015 ms) | 24.6 µs (0.025 ms) | 31.3 µs (0.031 ms) | 14.1 µs | 0.18% / 0.3% | PASS |
| 200 | 300 | 200 + 200 | 29.3 µs (0.029 ms) | 46.8 µs (0.047 ms) | 52.4 µs (0.052 ms) | 31.8 µs | 0.35% / 0.56% | PASS |

---

## 4. Critical Hotspots & Memory

| Workload | Scale | n | p50 | p95 | mean | Notes |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| Arrow snapping (`bindingAt`) | 10,000 els | 60 | 0.011 ms | 0.030 ms | 0.014 ms | 68 snaps |
| Container label lookup (`doc.labelOf` ×100) | 10,000 els | 40 | 0.007 ms | 0.024 ms | 0.009 ms | 414 found |
| Element `clone()` (×500 mixed els) | 2,597,403 clones/s | 50 | 0.192 ms | 0.204 ms | 0.193 ms | mixed scene elements |
| `presenceCoalescer` add + flush | 200 peers (400 msgs/tick) | 120 | 0.045 ms | 0.058 ms | 0.047 ms | cursors + previews |

### Memory Footprint & Allocation Rate

- **`SpatialIndex` retained heap (10,000 elements, 7,133 grid cells)**: **1.07 MiB**
- **25,000-element 1-edit repaint heap allocation (uncollected delta / op across 30 edits)**: **0 B**

---

## 5. Styled Paint, UI-AST & Layout Pipelines

### Styled & Clipped Paint

`paintScene` with **600 styled elements** (gradients, shadows, borders, corner radii, text) in **200 nested clipping frames**: 3,000 display items, ~800 elements visited per pan. Verdicts are at **p95**.

| Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| Cold paint (fresh Doc) | 40 | 5.171 ms | 7.643 ms | — | 4.242 ms | 10.63 ms | 5.614 ms | PASS | PASS |
| Warm pan | 100 | 3.492 ms | 5.051 ms | 5.658 ms | 2.799 ms | 5.755 ms | 3.649 ms | PASS | PASS |

### UI-AST Operations

Goals at 500 nodes: every operation within 8.33 ms at p95, and both emitters under 5 ms at p50.

| Nodes | Operation | n | p50 | p95 | p99 | min | max | mean | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | `validateUiAst` | 100 | 0.064 ms | 0.097 ms | 0.116 ms | 0.049 ms | 0.126 ms | 0.070 ms | PASS |
| 50 | `resolveUiAst` | 100 | 0.084 ms | 0.120 ms | 0.152 ms | 0.071 ms | 0.156 ms | 0.089 ms | PASS |
| 50 | `mergeUiAst` | 100 | 0.336 ms | 0.452 ms | 0.630 ms | 0.276 ms | 2.462 ms | 0.371 ms | PASS |
| 50 | `emitHtmlCss` | 100 | 0.126 ms | 0.211 ms | 0.324 ms | 0.101 ms | 0.791 ms | 0.142 ms | PASS |
| 50 | `emitReactTailwind` | 100 | 0.124 ms | 0.215 ms | 0.289 ms | 0.104 ms | 0.731 ms | 0.143 ms | PASS |
| 50 | `buildChildrenMap` | 100 | 0.002 ms | 0.003 ms | 0.006 ms | 0.002 ms | 0.017 ms | 0.002 ms | PASS |
| 200 | `validateUiAst` | 100 | 0.183 ms | 0.219 ms | 0.352 ms | 0.157 ms | 0.765 ms | 0.192 ms | PASS |
| 200 | `resolveUiAst` | 100 | 0.294 ms | 0.378 ms | 1.000 ms | 0.272 ms | 1.965 ms | 0.325 ms | PASS |
| 200 | `mergeUiAst` | 100 | 1.136 ms | 1.740 ms | 2.343 ms | 1.038 ms | 2.717 ms | 1.217 ms | PASS |
| 200 | `emitHtmlCss` | 100 | 0.488 ms | 0.716 ms | 1.262 ms | 0.438 ms | 1.780 ms | 0.535 ms | PASS |
| 200 | `emitReactTailwind` | 100 | 0.521 ms | 0.818 ms | 1.351 ms | 0.449 ms | 1.690 ms | 0.567 ms | PASS |
| 200 | `buildChildrenMap` | 100 | 0.010 ms | 0.019 ms | 0.020 ms | 0.008 ms | 0.021 ms | 0.011 ms | PASS |
| 500 | `validateUiAst` | 100 | 0.430 ms | 0.496 ms | 0.917 ms | 0.381 ms | 1.110 ms | 0.447 ms | PASS |
| 500 | `resolveUiAst` | 100 | 0.739 ms | 0.927 ms | 1.413 ms | 0.653 ms | 1.431 ms | 0.775 ms | PASS |
| 500 | `mergeUiAst` | 100 | 3.059 ms | 3.784 ms | 3.889 ms | 2.666 ms | 3.902 ms | 3.147 ms | PASS |
| 500 | `emitHtmlCss` | 100 | 1.175 ms | 1.990 ms | 2.185 ms | 1.040 ms | 2.358 ms | 1.306 ms | PASS |
| 500 | `emitReactTailwind` | 100 | 1.330 ms | 2.078 ms | 2.371 ms | 1.102 ms | 3.992 ms | 1.397 ms | PASS |
| 500 | `buildChildrenMap` | 100 | 0.025 ms | 0.037 ms | 0.046 ms | 0.022 ms | 0.157 ms | 0.029 ms | PASS |

### Layout

| Workload | Scale | n | p50 | p95 | p99 | min | max | mean | Result |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `layoutChanges` | 50 nested frames (200 els) | 100 | 0.126 ms | 0.161 ms | 0.801 ms | 0.111 ms | 0.921 ms | 0.149 ms | 31 changed |
| `layoutChanges` | 200 nested frames (800 els) | 100 | 0.411 ms | 0.727 ms | 0.937 ms | 0.334 ms | 0.980 ms | 0.439 ms | 8 changed |
| `checkBoardLayout` (`ui-mock`) | 200 els | 100 | 0.275 ms | 0.432 ms | 0.952 ms | 0.232 ms | 2.542 ms | 0.335 ms | 40 clashes |

---

## 6. Before & After

Not compared with the baseline of `3f726f3`: this run differs in cpuModel.

### Missed Targets

- Cold paint, 25,000 elements: p95 9.609 ms, not under 8.33 ms

---

## Reproduction

```bash
# Full reproducible report
bun scripts/bench.js --out docs/benchmarks/report.md

# Fast CI / smoke run with machine-readable JSON
bun scripts/bench.js --quick --json
```
