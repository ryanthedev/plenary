// @ts-check
import { describe, test, expect } from "bun:test";
import { parseMermaid, layoutGraph, mermaidToElements } from "../../packages/core/mermaid.js";
import { overlaps } from "../../packages/core/lint.js";

const TITLE_H = 24;

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function frameWithTitle(f) {
  return { x: f.x, y: f.y - TITLE_H, width: f.width, height: f.height + TITLE_H };
}

function isInside(node, frame) {
  return (
    node.x >= frame.x &&
    node.y >= frame.y &&
    node.x + node.width <= frame.x + frame.width &&
    node.y + node.height <= frame.y + frame.height
  );
}

function nodeByLabel(elements, label) {
  const txt = elements.find(e => e.type === "text" && e.text === label && e.containerId);
  expect(txt).toBeTruthy();
  const host = elements.find(e => e.id === txt.containerId);
  expect(host).toBeTruthy();
  return host;
}

function frameByName(elements, name) {
  const f = elements.find(e => e.type === "frame" && e.name === name);
  expect(f).toBeTruthy();
  return f;
}

describe("packages/core/mermaid.js — subgraph layout (#122)", () => {
  const minimalRepro = dir => `flowchart ${dir}
subgraph a [A]
  A1[one]
  A2[two]
end
subgraph b [B]
  B1[three]
  B2[four]
end
A1 --> B1`;

  test("minimal #122 repro: frames do not overlap and each wraps only its own nodes", () => {
    const { elements } = mermaidToElements(minimalRepro("TD"));
    const fA = frameByName(elements, "A");
    const fB = frameByName(elements, "B");
    const one = nodeByLabel(elements, "one");
    const two = nodeByLabel(elements, "two");
    const three = nodeByLabel(elements, "three");
    const four = nodeByLabel(elements, "four");

    // Frames (including title clearance) must not overlap.
    expect(rectsOverlap(frameWithTitle(fA), frameWithTitle(fB))).toBe(false);

    // Every node sits strictly inside its own frame and completely outside the other.
    expect(isInside(one, fA)).toBe(true);
    expect(isInside(two, fA)).toBe(true);
    expect(isInside(three, fB)).toBe(true);
    expect(isInside(four, fB)).toBe(true);

    expect(rectsOverlap(one, fB)).toBe(false);
    expect(rectsOverlap(two, fB)).toBe(false);
    expect(rectsOverlap(three, fA)).toBe(false);
    expect(rectsOverlap(four, fA)).toBe(false);

    // Compact dimensions (regression guard against 1540px push-out inflation).
    expect(fA.width).toBeLessThan(500);
    expect(fB.width).toBeLessThan(500);
    expect(overlaps(elements)).toEqual([]);
  });

  test("minimal #122 repro works cleanly across all directions (TD, TB, BT, LR, RL)", () => {
    for (const dir of ["TD", "TB", "BT", "LR", "RL"]) {
      const { elements } = mermaidToElements(minimalRepro(dir));
      const fA = frameByName(elements, "A");
      const fB = frameByName(elements, "B");
      const one = nodeByLabel(elements, "one");
      const two = nodeByLabel(elements, "two");
      const three = nodeByLabel(elements, "three");
      const four = nodeByLabel(elements, "four");

      expect(rectsOverlap(frameWithTitle(fA), frameWithTitle(fB))).toBe(false);
      expect(isInside(one, fA)).toBe(true);
      expect(isInside(two, fA)).toBe(true);
      expect(isInside(three, fB)).toBe(true);
      expect(isInside(four, fB)).toBe(true);
      expect(rectsOverlap(four, fA)).toBe(false);
      expect(rectsOverlap(two, fB)).toBe(false);

      if (dir === "TD" || dir === "TB") expect(fA.y + fA.height).toBeLessThan(fB.y - TITLE_H);
      if (dir === "BT") expect(fB.y + fB.height).toBeLessThan(fA.y - TITLE_H);
      if (dir === "LR") expect(fA.x + fA.width).toBeLessThan(fB.x);
      if (dir === "RL") expect(fB.x + fB.width).toBeLessThan(fA.x);
    }
  });

  test("larger #122 repro: 3 subgraphs with 5, 7, 7 unconnected nodes pack compactly with zero overlap", () => {
    const makeGroup = (id, title, prefix, count) => {
      const lines = [`subgraph ${id} [${title}]`];
      for (let i = 1; i <= count; i++) lines.push(`  ${prefix}${i}[${title} ${i}]`);
      lines.push("end");
      return lines.join("\n");
    };
    const src = [
      "flowchart TD",
      makeGroup("g1", "Group 1", "N", 5),
      makeGroup("g2", "Group 2", "M", 7),
      makeGroup("g3", "Group 3", "K", 7),
    ].join("\n");

    const { elements } = mermaidToElements(src);
    const frames = [
      frameByName(elements, "Group 1"),
      frameByName(elements, "Group 2"),
      frameByName(elements, "Group 3"),
    ];

    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        expect(rectsOverlap(frameWithTitle(frames[i]), frameWithTitle(frames[j]))).toBe(false);
      }
    }

    const counts = [5, 7, 7];
    for (let gi = 0; gi < 3; gi++) {
      for (let k = 1; k <= counts[gi]; k++) {
        const node = nodeByLabel(elements, `Group ${gi + 1} ${k}`);
        expect(isInside(node, frames[gi])).toBe(true);
        for (let oj = 0; oj < 3; oj++) {
          if (oj !== gi) expect(rectsOverlap(node, frames[oj])).toBe(false);
        }
      }
    }

    const minX = Math.min(...frames.map(f => f.x));
    const maxX = Math.max(...frames.map(f => f.x + f.width));
    // Compact total width (regression guard against 311,618px blowup).
    expect(maxX - minX).toBeLessThan(2500);
    expect(overlaps(elements)).toEqual([]);
  });

  test("3 subgraphs with 5, 7, 7 unconnected nodes + cross-subgraph edge do not blow up or overlap", () => {
    const makeGroup = (id, title, prefix, count) => {
      const lines = [`subgraph ${id} [${title}]`];
      for (let i = 1; i <= count; i++) lines.push(`  ${prefix}${i}[${title} ${i}]`);
      lines.push("end");
      return lines.join("\n");
    };
    const src = [
      "flowchart TD",
      makeGroup("g1", "Group 1", "N", 5),
      makeGroup("g2", "Group 2", "M", 7),
      makeGroup("g3", "Group 3", "K", 7),
      "N1 --> M1",
      "M2 --> K1",
    ].join("\n");

    const { elements } = mermaidToElements(src);
    const frames = [
      frameByName(elements, "Group 1"),
      frameByName(elements, "Group 2"),
      frameByName(elements, "Group 3"),
    ];

    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        expect(rectsOverlap(frameWithTitle(frames[i]), frameWithTitle(frames[j]))).toBe(false);
      }
    }
    const maxW = Math.max(...frames.map(f => f.width));
    expect(maxW).toBeLessThan(1000);
  });

  test("nested subgraphs: inner frame and title sit strictly inside outer frame", () => {
    const src = `flowchart TD
subgraph outer [Outer]
  subgraph inner [Inner]
    A[Alpha] --> B[Beta]
  end
  C[Gamma]
  B --> C
end`;
    const { elements } = mermaidToElements(src);
    const fOuter = frameByName(elements, "Outer");
    const fInner = frameByName(elements, "Inner");
    const alpha = nodeByLabel(elements, "Alpha");
    const beta = nodeByLabel(elements, "Beta");
    const gamma = nodeByLabel(elements, "Gamma");

    expect(isInside(alpha, fInner)).toBe(true);
    expect(isInside(beta, fInner)).toBe(true);
    expect(isInside(frameWithTitle(fInner), fOuter)).toBe(true);
    expect(isInside(gamma, fOuter)).toBe(true);
    expect(rectsOverlap(gamma, frameWithTitle(fInner))).toBe(false);
    expect(overlaps(elements)).toEqual([]);
  });

  test("ungrouped nodes mixed with subgraphs never land inside a subgraph frame", () => {
    const src = `flowchart TD
Start[Start] --> A1
subgraph a [Service A]
  A1[API]
  A2[Cache]
end
subgraph b [Service B]
  B1[Worker]
  B2[Queue]
end
A1 --> B1
B1 --> Done[Done]
Loose[Loose]`;
    const { elements } = mermaidToElements(src);
    const fA = frameByName(elements, "Service A");
    const fB = frameByName(elements, "Service B");
    const start = nodeByLabel(elements, "Start");
    const done = nodeByLabel(elements, "Done");
    const loose = nodeByLabel(elements, "Loose");

    expect(rectsOverlap(frameWithTitle(fA), frameWithTitle(fB))).toBe(false);
    for (const ungrouped of [start, done, loose]) {
      expect(rectsOverlap(ungrouped, frameWithTitle(fA))).toBe(false);
      expect(rectsOverlap(ungrouped, frameWithTitle(fB))).toBe(false);
    }
    expect(overlaps(elements)).toEqual([]);
  });

  test("cross-subgraph cycles, edge labels, and elbow routing preserve disjoint frames", () => {
    const src = `flowchart LR
subgraph a [Client]
  A1[UI] --> A2[Store]
end
subgraph b [Server]
  B1[API] --> B2[DB]
end
A2 -->|request| B1
B1 -->|response| A1`;
    for (const elbow of [false, true]) {
      const { elements } = mermaidToElements(src, { elbow });
      const fA = frameByName(elements, "Client");
      const fB = frameByName(elements, "Server");
      expect(rectsOverlap(frameWithTitle(fA), frameWithTitle(fB))).toBe(false);
      expect(isInside(nodeByLabel(elements, "UI"), fA)).toBe(true);
      expect(isInside(nodeByLabel(elements, "Store"), fA)).toBe(true);
      expect(isInside(nodeByLabel(elements, "API"), fB)).toBe(true);
      expect(isInside(nodeByLabel(elements, "DB"), fB)).toBe(true);
      const arrows = elements.filter(e => e.type === "arrow");
      expect(arrows.length).toBe(4);
      const labels = elements.filter(e => e.type === "text" && (e.text === "request" || e.text === "response"));
      expect(labels.length).toBe(2);
    }
  });

  test("empty subgraphs and flat graphs without subgraphs continue to work", () => {
    const empty = `flowchart TD
subgraph e [Empty]
end
A[One] --> B[Two]`;
    const rEmpty = mermaidToElements(empty);
    expect(rEmpty.elements.filter(e => e.type === "frame").length).toBe(0);
    expect(rEmpty.elements.filter(e => e.type === "rectangle").length).toBe(2);

    const flat = `flowchart TD
A[Start] -->|go| B{Check}
B -->|yes| C((Done))
B -->|no| A`;
    const g = parseMermaid(flat);
    const placed = layoutGraph(g);
    expect(placed.size).toBe(3);
    const rFlat = mermaidToElements(flat);
    expect(rFlat.elements.filter(e => e.type === "arrow").length).toBe(3);
    expect(overlaps(rFlat.elements)).toEqual([]);
  });
});
