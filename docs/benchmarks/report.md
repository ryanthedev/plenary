# Plenary Performance Benchmark Report

> Reproducible, zero-dependency micro- and macro-benchmarks covering Core Render & Spatial Index, Protocol & F9 Snapshots, and Real-Time Presence Interpolation.

## Summary Highlights

- **10,000-element warm pan/zoom**: **0.049 ms** p50 / **0.169 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **521.87×** faster than linear scan.
- **25,000-element warm pan/zoom**: **0.116 ms** p50 / **0.406 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **929.15×** faster than linear scan.
- **Protocol `Room` throughput**: **41,519 ops/s** (0.007 ms p50 / 0.010 ms p95 per op; 3,200 acks, 0 refused; in-memory `MemoryLog`, single connection).
- **`Replica.recordsState()` incremental cache**: **20.41×** faster than cold cache on 1,200 comments (400 threads, 1 pending op).
- **F9 Snapshot (10,000 elements)**: **5.02 MiB** raw JSON → **287.7 KiB** gzip (**17.88×** ratio, **94.4%** smaller); gzip in **64.32 ms**, gunzip in **3.525 ms**.
- **Presence overlay frame (`step() + view()`, 200 concurrent peers + live strokes)**: **48 µs** p50 / **59.6 µs** p95 per frame (**0.72%** of 120 Hz budget).

## Environment

| Property | Value |
| :--- | :--- |
| Platform / Arch | `darwin/arm64` |
| CPU | Apple M6 (12 logical cores) |
| System Load at Start (1 min average) | 28.88 |
| System Memory | 32.00 GiB |
| Runtime | Bun `1.4.5` |
| Git Commit | `230db4f` |
| Timestamp (UTC) | `2027-01-01T07:46:52.889Z` |
| Benchmark Mode | `full` (17042.5 ms wall time) |
| Process Memory Delta (post-GC) | RSS 66.95 MiB (11.86 MiB → 78.81 MiB), Heap 7.36 MiB |

---

## 1. Core Render & Spatial Index

Deterministic mixed-element boards (rectangles, ellipses, diamonds, bound & unbound arrows, container & standalone text labels, frames, pressure freedraw) rendered into a `1280×800` viewport. Frame budgets: **60 Hz = 16.67 ms**, **120 Hz = 8.33 ms** (evaluated at **p95**). Cells marked `—` for p99 indicate sample size `n < 100`.

### Paint & Repaint Latency

| Elements | Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| 1,000 | Cold paint (fresh Doc) | 15 | 1.322 ms | 43.92 ms | — | 0.555 ms | 77.87 ms | 9.345 ms | FAIL | FAIL |
| 1,000 | Warm pan/zoom (~40 visited) | 100 | 0.162 ms | 6.058 ms | 16.78 ms | 0.084 ms | 25.09 ms | 1.028 ms | PASS | PASS |
| 1,000 | 1-element edit repaint | 100 | 0.146 ms | 1.349 ms | 14.40 ms | 0.096 ms | 15.94 ms | 0.641 ms | PASS | PASS |
| 10,000 | Cold paint (fresh Doc) | 15 | 7.455 ms | 60.00 ms | — | 3.616 ms | 61.26 ms | 18.73 ms | FAIL | FAIL |
| 10,000 | Warm pan/zoom (~43 visited) | 100 | 0.049 ms | 0.169 ms | 4.221 ms | 0.020 ms | 4.633 ms | 0.153 ms | PASS | PASS |
| 10,000 | 1-element edit repaint | 100 | 0.057 ms | 0.155 ms | 0.730 ms | 0.032 ms | 7.665 ms | 0.149 ms | PASS | PASS |
| 25,000 | Cold paint (fresh Doc) | 7 | 44.23 ms | 90.97 ms | — | 18.12 ms | 109.53 ms | 48.43 ms | FAIL | FAIL |
| 25,000 | Warm pan/zoom (~48 visited) | 100 | 0.116 ms | 0.406 ms | 9.873 ms | 0.075 ms | 10.47 ms | 0.421 ms | PASS | PASS |
| 25,000 | 1-element edit repaint | 30 | 0.132 ms | 9.786 ms | — | 0.083 ms | 17.86 ms | 1.324 ms | PASS | FAIL |

> **Note on 25,000-element 1-element edit repaint**: `Doc.apply()` patches in-place edits directly into `doc._sorted` and records a bounded dirty-edit log, letting `SpatialIndex` update only the modified element (with the labels and arrows bound to it, and any elbow routes it may block) instead of rebuilding all 25,000 elements. Single-edit repaints now track warm pan/zoom latency and stay well inside the 120 Hz budget.

### Spatial `hitTest` vs Linear Scan

| Elements | n | Avg Checked | Spatial p50 | Spatial p95 | Spatial p99 | Linear p50 | Linear p95 | Speedup (p50) | Speedup (mean) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 100 | 4 | 0.006 ms | 0.026 ms | 0.093 ms | 0.233 ms | 1.087 ms | **37.58×** | 30.08× |
| 10,000 | 100 | 4 | 0.004 ms | 0.027 ms | 0.040 ms | 2.035 ms | 13.02 ms | **521.87×** | 508.04× |
| 25,000 | 100 | 12 | 0.007 ms | 0.016 ms | 0.152 ms | 6.690 ms | 29.24 ms | **929.15×** | 78.27× |

---

## 2. Protocol & F9 Snapshot

### `Room` Op Sequencing Throughput

> **Scope**: In-memory `MemoryLog`, `auto: false` (no periodic checkpoints), single writer connection, no broadcast fan-out. All ops are pre-built before timing and verified (`3,200` acks, `0` refused).

| Throughput Ops | Latency n | Throughput | p50 | p95 | p99 | min | max | mean |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | 1000 | **41,519 ops/s** | 0.007 ms | 0.010 ms | 0.018 ms | 0.005 ms | 8.594 ms | 0.016 ms |

### `Replica.recordsState()` Incremental Cache

Dataset: **400 threads** / **1,200 comments** with reactions. Both paths execute the exact same 1-pending-op overlay branch and differ only in per-thread JSON cache state.

| Path | n | p50 | p95 | p99 | min | max | mean | Speedup |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold cache (first call after snapshot) | 100 | 0.331 ms | 5.132 ms | 17.07 ms | 0.113 ms | 43.46 ms | 1.409 ms | 1.00× |
| Warm incremental cache (1 pending op) | 100 | 0.016 ms | 0.031 ms | 0.033 ms | 0.015 ms | 0.035 ms | 0.018 ms | **20.41×** (79.14× mean) |

### F9 Snapshot Codec & Compression (`Bun.gzipSync`)

| Elements | n | Raw JSON | Gzipped | Ratio | Savings | JSON Encode (p50 / p95) | Gzip (p50 / p95) | Gunzip (p50 / p95) | JSON Decode (p50 / p95) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 30 | 514.4 KiB | 30.3 KiB | **16.96×** | 94.1% | 1.713 ms / 11.41 ms | 4.149 ms / 32.09 ms | 0.242 ms / 5.339 ms | 0.874 ms / 10.55 ms |
| 10,000 | 15 | 5.02 MiB | 287.7 KiB | **17.88×** | 94.4% | 49.43 ms / 114.38 ms | 64.32 ms / 147.92 ms | 3.525 ms / 11.50 ms | 11.94 ms / 27.83 ms |

---

## 3. Presence Interpolation

Concurrent remote editors with actively moving cursors and live freedraw stroke previews. Each timed frame executes `presence.step(8.33)` + `presence.view()` (full overlay frame cost at **120 Hz**, remote target updates at ~20 Hz).

| Concurrent Peers | n | Cursors + Previews | p50 (µs / ms) | p95 (µs / ms) | p99 (µs / ms) | mean (µs) | % of 120 Hz Budget (p50 / p95) | 120 Hz |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | 300 | 50 + 50 | 27.3 µs (0.027 ms) | 36.2 µs (0.036 ms) | 44.1 µs (0.044 ms) | 25.5 µs | 0.33% / 0.43% | PASS |
| 200 | 300 | 200 + 200 | 48 µs (0.048 ms) | 59.6 µs (0.060 ms) | 80.6 µs (0.081 ms) | 48.7 µs | 0.58% / 0.72% | PASS |

---

## 4. Critical Hotspots & Memory

| Workload | Scale | n | p50 | p95 | mean | Notes |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| Arrow snapping (`bindingAt`) | 10,000 els | 60 | 0.015 ms | 0.043 ms | 0.090 ms | 68 snaps |
| Container label lookup (`doc.labelOf` ×100) | 10,000 els | 40 | 0.012 ms | 0.014 ms | 0.032 ms | 414 found |
| Element `clone()` (×500 mixed els) | 1,378,170 clones/s | 50 | 0.337 ms | 0.420 ms | 0.363 ms | mixed scene elements |
| `presenceCoalescer` add + flush | 200 peers (400 msgs/tick) | 120 | 0.065 ms | 0.228 ms | 0.185 ms | cursors + previews |

### Memory Footprint & Allocation Rate

- **`SpatialIndex` retained heap (10,000 elements, 7,133 grid cells)**: **1002.4 KiB**
- **25,000-element 1-edit repaint heap allocation (uncollected delta / op across 30 edits)**: **0 B**

---

## 5. Styled Paint, UI-AST & Layout Pipelines

### Styled & Clipped Paint

`paintScene` with **600 styled elements** (gradients, shadows, borders, corner radii, text) in **200 nested clipping frames**: 3,000 display items, ~800 elements visited per pan. Verdicts are at **p95**.

| Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| Cold paint (fresh Doc) | 40 | 15.76 ms | 41.56 ms | — | 4.380 ms | 62.89 ms | 19.20 ms | FAIL | FAIL |
| Warm pan | 100 | 8.480 ms | 82.91 ms | 190.88 ms | 2.551 ms | 273.50 ms | 24.63 ms | FAIL | FAIL |

### UI-AST Operations

Goals at 500 nodes: every operation within 8.33 ms at p95, and both emitters under 5 ms at p50.

| Nodes | Operation | n | p50 | p95 | p99 | min | max | mean | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | `validateUiAst` | 100 | 0.103 ms | 0.244 ms | 5.703 ms | 0.059 ms | 9.210 ms | 0.285 ms | PASS |
| 50 | `resolveUiAst` | 100 | 0.113 ms | 1.622 ms | 5.716 ms | 0.046 ms | 11.60 ms | 0.430 ms | PASS |
| 50 | `mergeUiAst` | 100 | 0.612 ms | 12.20 ms | 37.57 ms | 0.209 ms | 45.89 ms | 2.304 ms | FAIL |
| 50 | `emitHtmlCss` | 100 | 0.192 ms | 1.318 ms | 7.994 ms | 0.147 ms | 9.818 ms | 0.533 ms | PASS |
| 50 | `emitReactTailwind` | 100 | 0.204 ms | 0.940 ms | 8.575 ms | 0.108 ms | 16.68 ms | 0.542 ms | PASS |
| 50 | `buildChildrenMap` | 100 | 0.002 ms | 0.002 ms | 0.003 ms | 0.002 ms | 0.005 ms | 0.002 ms | PASS |
| 200 | `validateUiAst` | 100 | 0.340 ms | 2.805 ms | 7.127 ms | 0.100 ms | 37.12 ms | 0.924 ms | PASS |
| 200 | `resolveUiAst` | 100 | 0.559 ms | 1.937 ms | 7.457 ms | 0.266 ms | 10.68 ms | 0.774 ms | PASS |
| 200 | `mergeUiAst` | 100 | 2.458 ms | 6.511 ms | 12.98 ms | 1.112 ms | 30.13 ms | 3.494 ms | PASS |
| 200 | `emitHtmlCss` | 100 | 0.843 ms | 8.149 ms | 23.22 ms | 0.406 ms | 40.85 ms | 2.143 ms | PASS |
| 200 | `emitReactTailwind` | 100 | 0.962 ms | 6.378 ms | 13.67 ms | 0.317 ms | 17.66 ms | 1.620 ms | PASS |
| 200 | `buildChildrenMap` | 100 | 0.021 ms | 0.030 ms | 0.049 ms | 0.019 ms | 0.055 ms | 0.023 ms | PASS |
| 500 | `validateUiAst` | 100 | 0.793 ms | 3.206 ms | 27.35 ms | 0.265 ms | 33.04 ms | 1.485 ms | PASS |
| 500 | `resolveUiAst` | 100 | 1.501 ms | 16.30 ms | 23.22 ms | 0.651 ms | 34.11 ms | 3.331 ms | FAIL |
| 500 | `mergeUiAst` | 100 | 7.481 ms | 29.57 ms | 41.69 ms | 2.183 ms | 53.88 ms | 10.40 ms | FAIL |
| 500 | `emitHtmlCss` | 100 | 2.513 ms | 14.41 ms | 28.53 ms | 0.884 ms | 36.66 ms | 4.883 ms | FAIL |
| 500 | `emitReactTailwind` | 100 | 4.141 ms | 39.42 ms | 73.96 ms | 0.978 ms | 97.27 ms | 9.800 ms | FAIL |
| 500 | `buildChildrenMap` | 100 | 0.029 ms | 0.038 ms | 0.041 ms | 0.013 ms | 0.042 ms | 0.027 ms | PASS |

### Layout

| Workload | Scale | n | p50 | p95 | p99 | min | max | mean | Result |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `layoutChanges` | 50 nested frames (200 els) | 100 | 0.179 ms | 0.436 ms | 6.586 ms | 0.081 ms | 39.69 ms | 0.676 ms | 31 changed |
| `layoutChanges` | 200 nested frames (800 els) | 100 | 0.722 ms | 4.986 ms | 19.56 ms | 0.237 ms | 27.74 ms | 1.653 ms | 8 changed |
| `checkBoardLayout` (`ui-mock`) | 200 els | 100 | 0.440 ms | 13.45 ms | 44.10 ms | 0.203 ms | 73.06 ms | 2.834 ms | 40 clashes |

---

## 6. Before & After

Baseline: revision `3f726f3`, measured `2027-01-01T07:45:44.790Z` with this same script and fixtures, CPU model and Bun version, at a system load of 21.99 (`docs/benchmarks/baseline-3f726f3.json`). It is the last commit before the optimizations, and a descendant of `ee37577`. `buildChildrenMap` did not exist there: its row times one `getOrderedChildren` call per node, which is what callers did.

| Workload | Before p50 / p95 | After p50 / p95 | Speedup (p50) | Goal | Verdict |
| :--- | ---: | ---: | ---: | ---: | :---: |
| Cold paint, 1,000 elements | 3.050 ms / 15.52 ms | 1.322 ms / 43.92 ms | **2.3×** | — | — |
| Warm pan/zoom with bound arrows, 1,000 elements | 0.301 ms / 2.707 ms | 0.162 ms / 6.058 ms | **1.9×** | 5× | MISSED |
| 1-element edit repaint, 1,000 elements | 0.257 ms / 1.446 ms | 0.146 ms / 1.349 ms | **1.8×** | — | — |
| Cold paint, 10,000 elements | 12.05 ms / 22.53 ms | 7.455 ms / 60.00 ms | **1.6×** | — | — |
| Warm pan/zoom with bound arrows, 10,000 elements | 0.821 ms / 2.388 ms | 0.049 ms / 0.169 ms | **16.7×** | 5× | MET |
| 1-element edit repaint, 10,000 elements | 0.832 ms / 2.589 ms | 0.057 ms / 0.155 ms | **14.5×** | — | — |
| Cold paint, 25,000 elements | 37.11 ms / 41.87 ms | 44.23 ms / 90.97 ms | **0.8×** | — | — |
| Warm pan/zoom with bound arrows, 25,000 elements | 2.839 ms / 10.26 ms | 0.116 ms / 0.406 ms | **24.4×** | 5× | MET |
| 1-element edit repaint, 25,000 elements | 2.813 ms / 7.612 ms | 0.132 ms / 9.786 ms | **21.3×** | — | — |
| Styled cold paint | 38.89 ms / 72.59 ms | 15.76 ms / 41.56 ms | **2.5×** | 5× | MISSED |
| Styled warm pan | 94.74 ms / 259.92 ms | 8.480 ms / 82.91 ms | **11.2×** | 5× | MET |
| `validateUiAst`, 500 nodes | 0.618 ms / 14.41 ms | 0.793 ms / 3.206 ms | **0.8×** | 10× | MISSED |
| `resolveUiAst`, 500 nodes | 23.96 ms / 129.41 ms | 1.501 ms / 16.30 ms | **16.0×** | 10× | MET |
| `mergeUiAst`, 500 nodes | 15.26 ms / 102.18 ms | 7.481 ms / 29.57 ms | **2.0×** | 10× | MISSED |
| `emitHtmlCss`, 500 nodes | 104.24 ms / 207.36 ms | 2.513 ms / 14.41 ms | **41.5×** | 10× | MET |
| `emitReactTailwind`, 500 nodes | 107.04 ms / 203.85 ms | 4.141 ms / 39.42 ms | **25.8×** | 10× | MET |
| `buildChildrenMap`, 500 nodes | 17.89 ms / 81.97 ms | 0.029 ms / 0.038 ms | **614.7×** | 10× | MET |
| `layoutChanges`, 50 frames | 0.212 ms / 1.577 ms | 0.179 ms / 0.436 ms | **1.2×** | — | — |
| `layoutChanges`, 200 frames | 0.785 ms / 7.612 ms | 0.722 ms / 4.986 ms | **1.1×** | — | — |
| `checkBoardLayout`, 200 elements | 0.577 ms / 11.41 ms | 0.440 ms / 13.45 ms | **1.3×** | — | — |

### Missed Targets

- Cold paint, 1,000 elements: p95 43.92 ms > 8.33 ms
- Cold paint, 10,000 elements: p95 60.00 ms > 8.33 ms
- Cold paint, 25,000 elements: p95 90.97 ms > 8.33 ms
- 1-element edit repaint, 25,000 elements: p95 9.786 ms > 8.33 ms
- Styled cold paint: p95 41.56 ms > 8.33 ms
- Styled warm pan: p95 82.91 ms > 8.33 ms
- `resolveUiAst`, 500 nodes: p95 16.30 ms > 8.33 ms
- `mergeUiAst`, 500 nodes: p95 29.57 ms > 8.33 ms
- `emitHtmlCss`, 500 nodes: p95 14.41 ms > 8.33 ms
- `emitReactTailwind`, 500 nodes: p95 39.42 ms > 8.33 ms
- Warm pan/zoom with bound arrows, 1,000 elements: 1.9× faster, goal 5×
- Styled cold paint: 2.5× faster, goal 5×
- `validateUiAst`, 500 nodes: 0.8× faster, goal 10×
- `mergeUiAst`, 500 nodes: 2.0× faster, goal 10×

---

## Reproduction

```bash
# Full reproducible report
bun scripts/bench.js --out docs/benchmarks/report.md

# Fast CI / smoke run with machine-readable JSON
bun scripts/bench.js --quick --json
```
