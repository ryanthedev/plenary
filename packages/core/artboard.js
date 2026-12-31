// @ts-check

/** @typedef {{kind:"ui-ast-v1",astSha256:string,rev:number,width:number,height:number,title?:string}} Artboard */
/** @param {unknown} element @returns {Artboard | null} */
export function artboardOf(element) {
  if (!element || typeof element !== "object" || !("type" in element) || element.type !== "image"
      || !("customData" in element)) return null;
  const data = element.customData;
  if (!data || typeof data !== "object" || !("artboard" in data)) return null;
  return isPointer(data.artboard) ? data.artboard : null;
}

/** @param {unknown} a @returns {a is Artboard} */
function isPointer(a) {
  if (!a || typeof a !== "object" || !("kind" in a) || a.kind !== "ui-ast-v1"
      || !("astSha256" in a) || typeof a.astSha256 !== "string" || !/^[a-f0-9]{64}$/.test(a.astSha256)
      || !("rev" in a) || typeof a.rev !== "number" || !Number.isSafeInteger(a.rev) || a.rev < 0
      || !("width" in a) || typeof a.width !== "number" || !Number.isFinite(a.width) || a.width <= 0
      || !("height" in a) || typeof a.height !== "number" || !Number.isFinite(a.height) || a.height <= 0
      || ("title" in a && typeof a.title !== "string")) return false;
  return true;
}
