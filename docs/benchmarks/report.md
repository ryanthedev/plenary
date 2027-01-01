# Plenary Performance Benchmark Report

> Reproducible, zero-dependency micro- and macro-benchmarks covering Core Render & Spatial Index, Protocol & F9 Snapshots, and Real-Time Presence Interpolation.

## Summary Highlights

- **10,000-element warm pan/zoom**: **0.059 ms** p50 / **0.165 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **756×** faster than linear scan.
- **25,000-element warm pan/zoom**: **0.100 ms** p50 / **0.367 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **853.91×** faster than linear scan.
- **Protocol `Room` throughput**: **140,189 ops/s** (0.005 ms p50 / 0.010 ms p95 per op; 3,200 acks, 0 refused; in-memory `MemoryLog`, single connection).
- **`Replica.recordsState()` incremental cache**: **10.33×** faster than cold cache on 1,200 comments (400 threads, 1 pending op).
- **F9 Snapshot (10,000 elements)**: **5.02 MiB** raw JSON → **287.7 KiB** gzip (**17.88×** ratio, **94.4%** smaller); gzip in **24.83 ms**, gunzip in **2.974 ms**.
- **Presence overlay frame (`step() + view()`, 200 concurrent peers + live strokes)**: **25.5 µs** p50 / **94.4 µs** p95 per frame (**1.13%** of 120 Hz budget).

## Environment

| Property | Value |
| :--- | :--- |
| Platform / Arch | `darwin/arm64` |
| CPU | Apple M6 (12 logical cores) |
| System Load at Start (1 min average) | 12.96 |
| System Memory | 32.00 GiB |
| Runtime | Bun `1.4.5` |
| Git Commit | `2161f67` |
| Timestamp (UTC) | `2027-01-01T08:42:34.385Z` |
| Benchmark Mode | `full` (8619.5 ms wall time) |
| Process Memory Delta (post-GC) | RSS 71.72 MiB (13.09 MiB → 84.81 MiB), Heap 7.53 MiB |

---

## 1. Core Render & Spatial Index

Deterministic mixed-element boards (rectangles, ellipses, diamonds, bound & unbound arrows, container & standalone text labels, frames, pressure freedraw) rendered into a `1280×800` viewport. Frame budgets: **60 Hz = 16.67 ms**, **120 Hz = 8.33 ms** (**p95** must be under it). Cells marked `—` for p99 indicate sample size `n < 100`.

### Paint & Repaint Latency

| Elements | Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| 1,000 | Cold paint (fresh Doc) | 15 | 1.600 ms | 5.886 ms | — | 0.877 ms | 8.434 ms | 2.356 ms | PASS | PASS |
| 1,000 | Warm pan/zoom (~40 visited) | 100 | 0.104 ms | 0.325 ms | 1.657 ms | 0.042 ms | 2.505 ms | 0.174 ms | PASS | PASS |
| 1,000 | 1-element edit repaint | 100 | 0.126 ms | 0.230 ms | 0.989 ms | 0.059 ms | 1.147 ms | 0.155 ms | PASS | PASS |
| 10,000 | Cold paint (fresh Doc) | 15 | 4.205 ms | 6.491 ms | — | 1.721 ms | 7.318 ms | 4.050 ms | PASS | PASS |
| 10,000 | Warm pan/zoom (~43 visited) | 100 | 0.059 ms | 0.165 ms | 2.271 ms | 0.034 ms | 2.457 ms | 0.141 ms | PASS | PASS |
| 10,000 | 1-element edit repaint | 100 | 0.057 ms | 0.083 ms | 0.115 ms | 0.050 ms | 0.493 ms | 0.064 ms | PASS | PASS |
| 25,000 | Cold paint (fresh Doc) | 7 | 10.83 ms | 19.02 ms | — | 8.299 ms | 20.73 ms | 12.30 ms | FAIL | FAIL |
| 25,000 | Warm pan/zoom (~48 visited) | 100 | 0.100 ms | 0.367 ms | 1.594 ms | 0.053 ms | 5.971 ms | 0.205 ms | PASS | PASS |
| 25,000 | 1-element edit repaint | 30 | 0.077 ms | 0.142 ms | — | 0.067 ms | 0.153 ms | 0.083 ms | PASS | PASS |

> **Note on 25,000-element 1-element edit repaint**: `Doc.apply()` patches in-place edits directly into `doc._sorted` and records a bounded dirty-edit log, letting `SpatialIndex` update only the modified element (with the labels and arrows bound to it, and any elbow routes it may block) instead of rebuilding all 25,000 elements. In this run its p95 was 0.142 ms: inside the 120 Hz budget.

### Spatial `hitTest` vs Linear Scan

| Elements | n | Avg Checked | Spatial p50 | Spatial p95 | Spatial p99 | Linear p50 | Linear p95 | Speedup (p50) | Speedup (mean) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 100 | 4 | 0.008 ms | 0.027 ms | 0.110 ms | 0.245 ms | 1.240 ms | **30.64×** | 44.63× |
| 10,000 | 100 | 4 | 0.003 ms | 0.009 ms | 0.016 ms | 2.041 ms | 3.948 ms | **756×** | 554.64× |
| 25,000 | 100 | 12 | 0.006 ms | 0.013 ms | 0.028 ms | 5.550 ms | 10.19 ms | **853.91×** | 835.64× |

---

## 2. Protocol & F9 Snapshot

### `Room` Op Sequencing Throughput

> **Scope**: In-memory `MemoryLog`, `auto: false` (no periodic checkpoints), single writer connection, no broadcast fan-out. All ops are pre-built before timing and verified (`3,200` acks, `0` refused).

| Throughput Ops | Latency n | Throughput | p50 | p95 | p99 | min | max | mean |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | 1000 | **140,189 ops/s** | 0.005 ms | 0.010 ms | 0.075 ms | 0.003 ms | 0.463 ms | 0.009 ms |

### `Replica.recordsState()` Incremental Cache

Dataset: **400 threads** / **1,200 comments** with reactions. Both paths execute the exact same 1-pending-op overlay branch and differ only in per-thread JSON cache state.

| Path | n | p50 | p95 | p99 | min | max | mean | Speedup |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold cache (first call after snapshot) | 100 | 0.296 ms | 0.533 ms | 2.036 ms | 0.117 ms | 2.264 ms | 0.342 ms | 1.00× |
| Warm incremental cache (1 pending op) | 100 | 0.029 ms | 0.072 ms | 0.107 ms | 0.025 ms | 0.197 ms | 0.035 ms | **10.33×** (9.7× mean) |

### F9 Snapshot Codec & Compression (`Bun.gzipSync`)

| Elements | n | Raw JSON | Gzipped | Ratio | Savings | JSON Encode (p50 / p95) | Gzip (p50 / p95) | Gunzip (p50 / p95) | JSON Decode (p50 / p95) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 30 | 514.4 KiB | 30.3 KiB | **16.96×** | 94.1% | 2.180 ms / 4.619 ms | 2.011 ms / 3.891 ms | 0.317 ms / 0.427 ms | 1.093 ms / 13.62 ms |
| 10,000 | 15 | 5.02 MiB | 287.7 KiB | **17.88×** | 94.4% | 24.69 ms / 105.93 ms | 24.83 ms / 64.53 ms | 2.974 ms / 11.76 ms | 10.52 ms / 55.71 ms |

---

## 3. Presence Interpolation

Concurrent remote editors with actively moving cursors and live freedraw stroke previews. Each timed frame executes `presence.step(8.33)` + `presence.view()` (full overlay frame cost at **120 Hz**, remote target updates at ~20 Hz).

| Concurrent Peers | n | Cursors + Previews | p50 (µs / ms) | p95 (µs / ms) | p99 (µs / ms) | mean (µs) | % of 120 Hz Budget (p50 / p95) | 120 Hz |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | 300 | 50 + 50 | 13.4 µs (0.013 ms) | 41.2 µs (0.041 ms) | 358.5 µs (0.358 ms) | 35.1 µs | 0.16% / 0.49% | PASS |
| 200 | 300 | 200 + 200 | 25.5 µs (0.025 ms) | 94.4 µs (0.094 ms) | 789.2 µs (0.789 ms) | 56 µs | 0.31% / 1.13% | PASS |

---

## 4. Critical Hotspots & Memory

| Workload | Scale | n | p50 | p95 | mean | Notes |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| Arrow snapping (`bindingAt`) | 10,000 els | 60 | 0.021 ms | 0.228 ms | 0.049 ms | 68 snaps |
| Container label lookup (`doc.labelOf` ×100) | 10,000 els | 40 | 0.001 ms | 0.005 ms | 0.005 ms | 414 found |
| Element `clone()` (×500 mixed els) | 400,545 clones/s | 50 | 0.291 ms | 2.363 ms | 1.248 ms | mixed scene elements |
| `presenceCoalescer` add + flush | 200 peers (400 msgs/tick) | 120 | 0.067 ms | 0.114 ms | 0.095 ms | cursors + previews |

### Memory Footprint & Allocation Rate

- **`SpatialIndex` retained heap (10,000 elements, 7,133 grid cells)**: **1.06 MiB**
- **25,000-element 1-edit repaint heap allocation (uncollected delta / op across 30 edits)**: **0 B**

---

## 5. Styled Paint, UI-AST & Layout Pipelines

### Styled & Clipped Paint

`paintScene` with **600 styled elements** (gradients, shadows, borders, corner radii, text) in **200 nested clipping frames**: 3,000 display items, ~800 elements visited per pan. Verdicts are at **p95**.

| Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| Cold paint (fresh Doc) | 40 | 9.354 ms | 28.50 ms | — | 4.256 ms | 63.30 ms | 13.42 ms | FAIL | FAIL |
| Warm pan | 100 | 5.626 ms | 12.22 ms | 17.68 ms | 2.562 ms | 20.19 ms | 6.142 ms | PASS | FAIL |

### UI-AST Operations

Goals at 500 nodes: every operation within 8.33 ms at p95, and both emitters under 5 ms at p50.

| Nodes | Operation | n | p50 | p95 | p99 | min | max | mean | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | `validateUiAst` | 100 | 0.079 ms | 0.254 ms | 1.687 ms | 0.043 ms | 2.048 ms | 0.136 ms | PASS |
| 50 | `resolveUiAst` | 100 | 0.118 ms | 0.336 ms | 3.344 ms | 0.109 ms | 3.914 ms | 0.225 ms | PASS |
| 50 | `mergeUiAst` | 100 | 0.404 ms | 1.440 ms | 3.386 ms | 0.264 ms | 3.494 ms | 0.593 ms | PASS |
| 50 | `emitHtmlCss` | 100 | 0.239 ms | 2.671 ms | 8.208 ms | 0.111 ms | 12.84 ms | 0.728 ms | PASS |
| 50 | `emitReactTailwind` | 100 | 0.212 ms | 1.129 ms | 7.840 ms | 0.111 ms | 9.219 ms | 0.496 ms | PASS |
| 50 | `buildChildrenMap` | 100 | 0.003 ms | 0.010 ms | 0.411 ms | 0.003 ms | 0.640 ms | 0.014 ms | PASS |
| 200 | `validateUiAst` | 100 | 0.265 ms | 0.850 ms | 1.929 ms | 0.109 ms | 2.631 ms | 0.337 ms | PASS |
| 200 | `resolveUiAst` | 100 | 0.394 ms | 0.841 ms | 1.958 ms | 0.260 ms | 2.979 ms | 0.454 ms | PASS |
| 200 | `mergeUiAst` | 100 | 1.931 ms | 10.67 ms | 19.33 ms | 1.122 ms | 65.01 ms | 3.625 ms | FAIL |
| 200 | `emitHtmlCss` | 100 | 0.836 ms | 3.756 ms | 18.30 ms | 0.367 ms | 23.13 ms | 1.506 ms | PASS |
| 200 | `emitReactTailwind` | 100 | 0.619 ms | 2.285 ms | 5.679 ms | 0.344 ms | 30.61 ms | 1.194 ms | PASS |
| 200 | `buildChildrenMap` | 100 | 0.011 ms | 0.022 ms | 0.026 ms | 0.008 ms | 0.031 ms | 0.013 ms | PASS |
| 500 | `validateUiAst` | 100 | 0.415 ms | 4.331 ms | 10.82 ms | 0.258 ms | 24.62 ms | 1.224 ms | PASS |
| 500 | `resolveUiAst` | 100 | 1.167 ms | 4.797 ms | 6.301 ms | 0.449 ms | 7.391 ms | 1.432 ms | PASS |
| 500 | `mergeUiAst` | 100 | 4.927 ms | 15.47 ms | 26.66 ms | 1.845 ms | 31.41 ms | 6.363 ms | FAIL |
| 500 | `emitHtmlCss` | 100 | 1.857 ms | 4.211 ms | 7.774 ms | 0.738 ms | 8.363 ms | 2.071 ms | PASS |
| 500 | `emitReactTailwind` | 100 | 2.047 ms | 4.227 ms | 7.519 ms | 0.854 ms | 15.40 ms | 2.391 ms | PASS |
| 500 | `buildChildrenMap` | 100 | 0.046 ms | 0.051 ms | 0.056 ms | 0.027 ms | 0.057 ms | 0.043 ms | PASS |

### Layout

| Workload | Scale | n | p50 | p95 | p99 | min | max | mean | Result |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `layoutChanges` | 50 nested frames (200 els) | 100 | 0.174 ms | 0.302 ms | 1.100 ms | 0.109 ms | 3.095 ms | 0.230 ms | 31 changed |
| `layoutChanges` | 200 nested frames (800 els) | 100 | 0.596 ms | 1.101 ms | 1.423 ms | 0.230 ms | 1.491 ms | 0.632 ms | 8 changed |
| `checkBoardLayout` (`ui-mock`) | 200 els | 100 | 0.404 ms | 2.729 ms | 5.051 ms | 0.213 ms | 5.432 ms | 0.710 ms | 40 clashes |

---

## 6. Before & After

Baseline: revision `3f726f3`, measured `2027-01-01T08:42:21.890Z` with this same script and fixtures, CPU model and Bun version, at a system load of 14.03 (`docs/benchmarks/baseline-3f726f3.json`). It is the last commit before the optimizations, and a descendant of `ee37577`. `buildChildrenMap` did not exist there: its row times one `getOrderedChildren` call per node, which is what callers did.

| Workload | Before p50 / p95 | After p50 / p95 | Speedup (p50) | Goal | Verdict |
| :--- | ---: | ---: | ---: | ---: | :---: |
| Cold paint, 1,000 elements | 0.896 ms / 1.833 ms | 1.600 ms / 5.886 ms | **0.6×** | — | — |
| Warm pan/zoom with bound arrows, 1,000 elements | 0.143 ms / 0.228 ms | 0.104 ms / 0.325 ms | **1.4×** | 5× | MISSED |
| 1-element edit repaint, 1,000 elements | 0.142 ms / 0.264 ms | 0.126 ms / 0.230 ms | **1.1×** | — | — |
| Cold paint, 10,000 elements | 4.244 ms / 4.869 ms | 4.205 ms / 6.491 ms | **1.0×** | — | — |
| Warm pan/zoom with bound arrows, 10,000 elements | 0.344 ms / 0.678 ms | 0.059 ms / 0.165 ms | **5.9×** | 5× | MET |
| 1-element edit repaint, 10,000 elements | 0.315 ms / 0.813 ms | 0.057 ms / 0.083 ms | **5.6×** | — | — |
| Cold paint, 25,000 elements | 11.14 ms / 12.73 ms | 10.83 ms / 19.02 ms | **1.0×** | — | — |
| Warm pan/zoom with bound arrows, 25,000 elements | 0.849 ms / 1.256 ms | 0.100 ms / 0.367 ms | **8.5×** | 5× | MET |
| 1-element edit repaint, 25,000 elements | 0.936 ms / 1.568 ms | 0.077 ms / 0.142 ms | **12.1×** | — | — |
| Styled cold paint | 24.50 ms / 30.82 ms | 9.354 ms / 28.50 ms | **2.6×** | 5× | MISSED |
| Styled warm pan | 18.20 ms / 23.30 ms | 5.626 ms / 12.22 ms | **3.2×** | 5× | MISSED |
| `validateUiAst`, 500 nodes | 0.664 ms / 0.844 ms | 0.415 ms / 4.331 ms | **1.6×** | 10× | MISSED |
| `resolveUiAst`, 500 nodes | 5.840 ms / 7.109 ms | 1.167 ms / 4.797 ms | **5.0×** | 10× | MISSED |
| `mergeUiAst`, 500 nodes | 4.763 ms / 6.851 ms | 4.927 ms / 15.47 ms | **1.0×** | 10× | MISSED |
| `emitHtmlCss`, 500 nodes | 13.43 ms / 19.02 ms | 1.857 ms / 4.211 ms | **7.2×** | 10× | MISSED |
| `emitReactTailwind`, 500 nodes | 14.91 ms / 18.41 ms | 2.047 ms / 4.227 ms | **7.3×** | 10× | MISSED |
| `buildChildrenMap`, 500 nodes | 5.376 ms / 7.767 ms | 0.046 ms / 0.051 ms | **117.6×** | 10× | MET |
| `layoutChanges`, 50 frames | 0.177 ms / 0.253 ms | 0.174 ms / 0.302 ms | **1.0×** | — | — |
| `layoutChanges`, 200 frames | 0.427 ms / 0.825 ms | 0.596 ms / 1.101 ms | **0.7×** | — | — |
| `checkBoardLayout`, 200 elements | 0.464 ms / 0.646 ms | 0.404 ms / 2.729 ms | **1.1×** | — | — |

### Missed Targets

- Cold paint, 25,000 elements: p95 19.02 ms, not under 8.33 ms
- Styled cold paint: p95 28.50 ms, not under 8.33 ms
- Styled warm pan: p95 12.22 ms, not under 8.33 ms
- `mergeUiAst`, 500 nodes: p95 15.47 ms, not under 8.33 ms
- Warm pan/zoom with bound arrows, 1,000 elements: 1.4× faster, goal 5×
- Styled cold paint: 2.6× faster, goal 5×
- Styled warm pan: 3.2× faster, goal 5×
- `validateUiAst`, 500 nodes: 1.6× faster, goal 10×
- `resolveUiAst`, 500 nodes: 5.0× faster, goal 10×
- `mergeUiAst`, 500 nodes: 1.0× faster, goal 10×
- `emitHtmlCss`, 500 nodes: 7.2× faster, goal 10×
- `emitReactTailwind`, 500 nodes: 7.3× faster, goal 10×

---

## Reproduction

```bash
# Full reproducible report
bun scripts/bench.js --out docs/benchmarks/report.md

# Fast CI / smoke run with machine-readable JSON
bun scripts/bench.js --quick --json
```
