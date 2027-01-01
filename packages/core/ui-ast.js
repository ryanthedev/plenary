// @ts-check

export {
  UI_AST_SCHEMA,
  MAX_TREE_DEPTH,
  PRIMITIVE_TYPES,
  NODE_TYPES,
  CONTAINER_NODE_TYPES,
  isContainerNodeType,
  isNodeLocked,
  ALLOWED_CONTAINER_TAGS,
  ALLOWED_TEXT_TAGS,
  ALLOWED_INPUT_TYPES,
  canonicalJson,
  isValidTokenName,
  isValidCssColor,
  isValidCssShadow,
  isIconName,
  isValidCssLength,
  isValidCssFill,
  isValidLink,
  isValidImageSrc,
  isValidSvgPath,
  validateUiAst,
  assertValidUiAst,
  getOrderedChildren,
  buildChildrenMap,
  mergePatchObject,
  mergeNodePatch,
} from "./ui-ast-validate.js";

export {
  resolveUiAst,
  detachInstance,
  createComponentFromNode,
  instantiateComponent,
  upsertComponentVariant,
  deleteComponentVariant,
} from "./ui-ast-resolve.js";

export {
  nodeEditedFromBase,
  mergeUiAst,
} from "./ui-ast-merge.js";

/** @typedef {import("./ui-ast-validate.js").NodeProvenance} NodeProvenance */
/** @typedef {import("./ui-ast-validate.js").BorderSide} BorderSide */
/** @typedef {import("./ui-ast-validate.js").ShadowDef} ShadowDef */
/** @typedef {import("./ui-ast-validate.js").TypographyStyle} TypographyStyle */
/** @typedef {import("./ui-ast-validate.js").LinearGradientDef} LinearGradientDef */
/** @typedef {import("./ui-ast-validate.js").NodeStyle} NodeStyle */
/** @typedef {import("./ui-ast-validate.js").NodeLayout} NodeLayout */
/** @typedef {import("./ui-ast-validate.js").NodeOverride} NodeOverride */
/** @typedef {import("./ui-ast-validate.js").UINode} UINode */
/** @typedef {import("./ui-ast-validate.js").ComponentDef} ComponentDef */
/** @typedef {import("./ui-ast-validate.js").UiAstDocument} UiAstDocument */
/** @typedef {import("./ui-ast-validate.js").ValidationOptions} ValidationOptions */
/** @typedef {import("./ui-ast-resolve.js").Expansion} Expansion */
