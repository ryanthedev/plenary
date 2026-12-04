# Plenary Performance Benchmark Report

> Reproducible, zero-dependency micro- and macro-benchmarks covering Core Render & Spatial Index, Protocol & F9 Snapshots, and Real-Time Presence Interpolation.

## Summary Highlights

- **10,000-element warm pan/zoom**: **0.368 ms** p50 / **0.849 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **10.33×** faster than linear scan.
- **25,000-element warm pan/zoom**: **0.840 ms** p50 / **1.092 ms** p95 (60 Hz: **PASS**, 120 Hz: **PASS**), spatial `hitTest` **11.79×** faster than linear scan.
- **Protocol `Room` throughput**: **182,239 ops/s** (0.004 ms p50 / 0.005 ms p95 per op; 3,200 acks, 0 refused; in-memory `MemoryLog`, single connection).
- **`Replica.recordsState()` incremental cache**: **12.71×** faster than cold cache on 1,200 comments (400 threads, 1 pending op).
- **F9 Snapshot (10,000 elements)**: **5.02 MiB** raw JSON → **287.7 KiB** gzip (**17.86×** ratio, **94.4%** smaller); gzip in **14.61 ms**, gunzip in **2.102 ms**.
- **Presence overlay frame (`step() + view()`, 200 concurrent peers + live strokes)**: **27.1 µs** p50 / **45.9 µs** p95 per frame (**0.55%** of 120 Hz budget).

## Environment

| Property | Value |
| :--- | :--- |
| Platform / Arch | `darwin/arm64` |
| CPU | Apple M2 Max (12 logical cores) |
| System Memory | 64.00 GiB |
| Runtime | Bun `1.4.5` |
| Git Commit | `395f2b3` |
| Timestamp (UTC) | `2026-11-25T14:22:46.543Z` |
| Benchmark Mode | `full` (2152.3 ms wall time) |
| Process Memory Delta (post-GC) | RSS 129.70 MiB (13.03 MiB → 142.74 MiB), Heap 28.64 MiB |

---

## 1. Core Render & Spatial Index

Deterministic mixed-element boards (rectangles, ellipses, diamonds, bound & unbound arrows, container & standalone text labels, frames, pressure freedraw) rendered into a `1280×800` viewport. Frame budgets: **60 Hz = 16.67 ms**, **120 Hz = 8.33 ms** (evaluated at **p95**). Cells marked `—` for p99 indicate sample size `n < 100`.

### Paint & Repaint Latency

| Elements | Operation | n | p50 | p95 | p99 | min | max | mean | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) |
| ---: | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| 1,000 | Cold paint (fresh Doc) | 15 | 0.582 ms | 1.723 ms | — | 0.430 ms | 1.836 ms | 0.759 ms | PASS | PASS |
| 1,000 | Warm pan/zoom (~87 visited) | 100 | 0.150 ms | 0.478 ms | 1.558 ms | 0.095 ms | 4.498 ms | 0.244 ms | PASS | PASS |
| 1,000 | 1-element edit repaint | 100 | 0.117 ms | 0.224 ms | 0.683 ms | 0.097 ms | 0.856 ms | 0.143 ms | PASS | PASS |
| 10,000 | Cold paint (fresh Doc) | 15 | 2.475 ms | 3.688 ms | — | 1.847 ms | 4.882 ms | 2.602 ms | PASS | PASS |
| 10,000 | Warm pan/zoom (~543 visited) | 100 | 0.368 ms | 0.849 ms | 1.466 ms | 0.328 ms | 1.543 ms | 0.432 ms | PASS | PASS |
| 10,000 | 1-element edit repaint | 100 | 0.358 ms | 0.706 ms | 1.028 ms | 0.319 ms | 1.325 ms | 0.407 ms | PASS | PASS |
| 25,000 | Cold paint (fresh Doc) | 7 | 5.253 ms | 5.440 ms | — | 4.415 ms | 5.466 ms | 5.069 ms | PASS | PASS |
| 25,000 | Warm pan/zoom (~1290 visited) | 100 | 0.840 ms | 1.092 ms | 1.808 ms | 0.747 ms | 2.434 ms | 0.911 ms | PASS | PASS |
| 25,000 | 1-element edit repaint | 30 | 0.848 ms | 1.459 ms | — | 0.735 ms | 1.942 ms | 0.928 ms | PASS | PASS |

> **Note on 25,000-element 1-element edit repaint**: `Doc.apply()` patches in-place edits directly into `doc._sorted` and records a bounded dirty-edit log, letting `SpatialIndex` update only the modified element (and any bound container labels) instead of rebuilding all 25,000 elements. Single-edit repaints now track warm pan/zoom latency and stay well inside the 120 Hz budget.

### Spatial `hitTest` vs Linear Scan

| Elements | n | Avg Checked | Spatial p50 | Spatial p95 | Spatial p99 | Linear p50 | Linear p95 | Speedup (p50) | Speedup (mean) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 100 | 54 | 0.025 ms | 0.048 ms | 0.161 ms | 0.165 ms | 0.321 ms | **6.58×** | 5.46× |
| 10,000 | 100 | 504 | 0.134 ms | 0.155 ms | 0.191 ms | 1.381 ms | 2.029 ms | **10.33×** | 10.11× |
| 25,000 | 100 | 1254 | 0.308 ms | 0.435 ms | 0.714 ms | 3.634 ms | 4.120 ms | **11.79×** | 10.58× |

---

## 2. Protocol & F9 Snapshot

### `Room` Op Sequencing Throughput

> **Scope**: In-memory `MemoryLog`, `auto: false` (no periodic checkpoints), single writer connection, no broadcast fan-out. All ops are pre-built before timing and verified (`3,200` acks, `0` refused).

| Throughput Ops | Latency n | Throughput | p50 | p95 | p99 | min | max | mean |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2,000 | 1000 | **182,239 ops/s** | 0.004 ms | 0.005 ms | 0.007 ms | 0.003 ms | 0.019 ms | 0.004 ms |

### `Replica.recordsState()` Incremental Cache

Dataset: **400 threads** / **1,200 comments** with reactions. Both paths execute the exact same 1-pending-op overlay branch and differ only in per-thread JSON cache state.

| Path | n | p50 | p95 | p99 | min | max | mean | Speedup |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold cache (first call after snapshot) | 100 | 0.197 ms | 0.252 ms | 0.319 ms | 0.167 ms | 0.334 ms | 0.201 ms | 1.00× |
| Warm incremental cache (1 pending op) | 100 | 0.015 ms | 0.020 ms | 0.027 ms | 0.014 ms | 0.028 ms | 0.016 ms | **12.71×** (12.41× mean) |

### F9 Snapshot Codec & Compression (`Bun.gzipSync`)

| Elements | n | Raw JSON | Gzipped | Ratio | Savings | JSON Encode (p50 / p95) | Gzip (p50 / p95) | Gunzip (p50 / p95) | JSON Decode (p50 / p95) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 30 | 513.9 KiB | 30.3 KiB | **16.95×** | 94.1% | 1.584 ms / 1.774 ms | 1.408 ms / 1.482 ms | 0.211 ms / 0.227 ms | 0.747 ms / 0.795 ms |
| 10,000 | 15 | 5.02 MiB | 287.7 KiB | **17.86×** | 94.4% | 15.50 ms / 15.89 ms | 14.61 ms / 14.87 ms | 2.102 ms / 2.271 ms | 7.074 ms / 8.291 ms |

---

## 3. Presence Interpolation

Concurrent remote editors with actively moving cursors and live freedraw stroke previews. Each timed frame executes `presence.step(8.33)` + `presence.view()` (full overlay frame cost at **120 Hz**, remote target updates at ~20 Hz).

| Concurrent Peers | n | Cursors + Previews | p50 (µs / ms) | p95 (µs / ms) | p99 (µs / ms) | mean (µs) | % of 120 Hz Budget (p50 / p95) | 120 Hz |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 50 | 300 | 50 + 50 | 15 µs (0.015 ms) | 21.5 µs (0.021 ms) | 25.8 µs (0.026 ms) | 14.1 µs | 0.18% / 0.26% | PASS |
| 200 | 300 | 200 + 200 | 27.1 µs (0.027 ms) | 45.9 µs (0.046 ms) | 50.7 µs (0.051 ms) | 31.5 µs | 0.33% / 0.55% | PASS |

---

## 4. Critical Hotspots & Memory

| Workload | Scale | n | p50 | p95 | mean | Notes |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| Arrow snapping (`bindingAt`) | 10,000 els | 60 | 0.025 ms | 0.045 ms | 0.028 ms | 68 snaps |
| Container label lookup (`doc.labelOf` ×100) | 10,000 els | 40 | 0.007 ms | 0.008 ms | 0.005 ms | 414 found |
| Element `clone()` (×500 mixed els) | 2,501,251 clones/s | 50 | 0.199 ms | 0.213 ms | 0.200 ms | mixed scene elements |
| `presenceCoalescer` add + flush | 200 peers (400 msgs/tick) | 120 | 0.052 ms | 0.063 ms | 0.053 ms | cursors + previews |

### Memory Footprint & Allocation Rate

- **`SpatialIndex` retained heap (10,000 elements, 7,111 grid cells)**: **1.29 MiB**
- **25,000-element 1-edit repaint heap allocation (uncollected delta / op across 30 edits)**: **6.1 KiB**

---

## Reproduction

```bash
# Full reproducible report
bun scripts/bench.js --out docs/benchmarks/report.md

# Fast CI / smoke run with machine-readable JSON
bun scripts/bench.js --quick --json
```
