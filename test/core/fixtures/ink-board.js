// @ts-check
// Text in every ink, on its own and as a label, over the surfaces that decide whether default ink stays readable.
import { makeElement } from "../../../packages/core/model.js";

export const THEMES = {
  light: { bg: "#ffffff", fg: "#1e1e1e", dim: "#868e96", accent: "#1971c2" },
  dark: { bg: "#121212", fg: "#e4e4e7", dim: "#868e96", accent: "#1971c2" },
};
export const INKS = ["#1e1e1e", "#1971c2", "#000000", "#868e96", "#ffffff", "black"];
const HOSTS = Object.entries({ clear: "transparent", black: "#111111", glass: "#ffffff40" });

const clip = { frame: { clipsContent: true } };
const linear = (/** @type {number} */ angle, /** @type {string[]} */ ...colors) => ({ style: { fill: { type: "linear", angle, stops: colors.map((color, at) => ({ at, color })) } } });
const R = (/** @type {Record<string, any>} */ o) => ({ type: "rectangle", x: 0, y: 0, width: 200, height: 160, strokeColor: "transparent", ...o });
/** Surfaces, bottom first. `key` names a frame, `in` puts a surface in it. @type {Record<string, any[]>} */
const SCENES = {
  none: [],
  dark: [R({ backgroundColor: "#111111" })],
  light: [R({ backgroundColor: "#ffffff" })],
  mid: [R({ backgroundColor: "#1971c2" })],
  translucent: [R({ backgroundColor: "#11111180" })],
  faint: [R({ backgroundColor: "#111111", opacity: 30 })],
  heavy: [R({ backgroundColor: "#111111", opacity: 85 })],
  stacked: [R({ backgroundColor: "#11111180" }), R({ backgroundColor: "#11111180" }), R({ backgroundColor: "#000000a0" })],
  lightOnDark: [R({ backgroundColor: "#111111" }), R({ backgroundColor: "#fff3bf" })],
  darkOnLight: [R({ backgroundColor: "#fff3bf" }), R({ backgroundColor: "#18181b" })],
  half: [R({ backgroundColor: "#111111", width: 60 })],
  tiny: [R({ backgroundColor: "#111111", width: 12, height: 12 })],
  ellipse: [{ ...R({ backgroundColor: "#111111" }), type: "ellipse" }],
  rotated: [R({ backgroundColor: "#111111", angle: 0.6 })],
  darkFrame: [{ ...R({ backgroundColor: "#111111" }), type: "frame" }],
  clippedAway: [{ ...R({ backgroundColor: "transparent", x: 220, width: 20, customData: clip }), type: "frame", key: "f" }, R({ backgroundColor: "#111111", in: "f" })],
  clippedIn: [{ ...R({ backgroundColor: "transparent", customData: clip }), type: "frame", key: "f" }, R({ backgroundColor: "#111111", in: "f", width: 240 })],
  gradient: [R({ backgroundColor: "#ffffff", customData: linear(90, "#000000", "#27272a") })],
  gradientLight: [R({ backgroundColor: "#111111", customData: linear(0, "#ffffff", "#eeeeee") })],
  image: [R({ type: "image" })],
  imageOverDark: [R({ backgroundColor: "#111111" }), R({ type: "image" })],
  arrowOver: [R({ backgroundColor: "#111111" }), { type: "arrow", x: 0, y: 60, width: 200, height: 0, points: [[0,0], [200,0]], strokeColor: "#ffffff" }],
};

/** @returns {{ elements: any[], texts: Record<string, string[]> }} the board, and the ids of each scene's texts */
export function inkBoard() {
  /** @type {any[]} */
  const elements = [];
  const add = (/** @type {string} */ type, /** @type {Record<string, any>} */ fields) => elements.push(makeElement(type, {
    version: 1, versionNonce: 1, updated: 1, seed: 1, ...fields, customData: { ...fields.customData, z: elements.length },
  }));
  /** @type {Record<string, string[]>} */
  const texts = {};
  Object.entries(SCENES).forEach(([name, surfaces], col) => {
    texts[name] = [];
    INKS.forEach((strokeColor, row) => {
      const x = col * 600, y = row * 300, at = `${name}-${row}`;
      /** @type {Record<string, string>} */
      const keys = {};
      surfaces.forEach(({ type, key, in: inside, ...fields }, i) => {
        const id = `${at}-s${i}`;
        if (key) keys[key] = id;
        add(type, { ...fields, id, x: fields.x + x, y: fields.y + y, ...(inside ? { frameId: keys[inside] } : {}) });
      });
      add("text", { id: `${at}-note`, x: x + 20, y: y + 20, width: 90, height: 25, text: "Note", fontSize: 20, strokeColor });
      texts[name].push(`${at}-note`);
      HOSTS.forEach(([host, backgroundColor], i) => {
        const id = `${at}-${host}`;
        add("rectangle", { id, x: x + 10 + i * 62, y: y + 80, width: 60, height: 50, backgroundColor, strokeColor: "transparent" });
        add("text", { id: `${id}-label`, x: x + 10, y: y + 80, width: 40, height: 20, text: "Hi", fontSize: 16, containerId: id, strokeColor });
        texts[name].push(`${id}-label`);
      });
    });
  });
  return { elements, texts };
}
