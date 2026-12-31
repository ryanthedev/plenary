// @ts-check
// Pure Jira, Linear, GitHub & Azure DevOps rich link card URL parser, sanitizer, and element builder.
// Strictly pure: no DOM, Node, or network globals. Produces 100% protocol v1.1-valid
// Excalidraw rectangle elements with `link` and `customData.linkCard`.

import { BASE_LAYER, makeElement } from "./model.js";

export const MAX_LINK_CARD_URL_LENGTH = 2048;
export const LINK_CARD_WIDTH = 340;
export const LINK_CARD_HEIGHT = 112;
export const LINK_CARD_OPEN_BADGE_SIZE = 24;
export const LINK_CARD_OPEN_BADGE_PAD = 12;

export const LINK_CARD_PROVIDERS = Object.freeze({
  github: Object.freeze({
    id: "github",
    name: "GitHub",
    accent: "#24292F",
    accentDark: "#E6EDF3",
    badgeBg: "#24292F",
    badgeBgDark: "#30363D",
    badgeFg: "#FFFFFF",
    pillBg: "#EAEEF2",
    pillBgDark: "#2D333B",
    pillFg: "#24292F",
    pillFgDark: "#CDD9E5",
  }),
  linear: Object.freeze({
    id: "linear",
    name: "Linear",
    accent: "#5E6AD2",
    accentDark: "#818CF8",
    badgeBg: "#5E6AD2",
    badgeBgDark: "#5E6AD2",
    badgeFg: "#FFFFFF",
    pillBg: "#EEF0FF",
    pillBgDark: "#2A2E52",
    pillFg: "#4338CA",
    pillFgDark: "#C7D2FE",
  }),
  jira: Object.freeze({
    id: "jira",
    name: "Jira",
    accent: "#0052CC",
    accentDark: "#4C9AFF",
    badgeBg: "#0052CC",
    badgeBgDark: "#0052CC",
    badgeFg: "#FFFFFF",
    pillBg: "#E9F2FF",
    pillBgDark: "#1C2E4A",
    pillFg: "#0052CC",
    pillFgDark: "#85B8FF",
  }),
  ado: Object.freeze({
    id: "ado",
    name: "Azure DevOps",
    badge: "ADO",
    accent: "#0078d4",
    accentDark: "#4DA3FF",
    badgeBg: "#0078d4",
    badgeBgDark: "#0078d4",
    badgeFg: "#FFFFFF",
    pillBg: "#E6F3FF",
    pillBgDark: "#16304A",
    pillFg: "#0078d4",
    pillFgDark: "#8CC8FF",
  }),
});

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const WHITESPACE_RE = /\s/;
const UNSAFE_URL_CHAR_RE = /["<>]/;
const HTTP_URL_RE = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MAX_HOST_LENGTH = 253;
const NUMERIC_LABEL_RE = /^(?:[0-9]+|0x[0-9a-f]*)$/;
const IPV4_OCTET_RE = /^(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])$/;
const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_NUM_RE = /^[1-9][0-9]{0,9}$/;
const GITHUB_PR_SUBPATHS = new Set(["files", "commits", "checks"]);
const GITHUB_LINE_RE = /^[1-9][0-9]{0,6}$/;
// `#L21`, `#L21-L40`, and GitHub's column form `#L21C3-L40C9` (columns are kept in the URL, not displayed).
const GITHUB_LINE_HASH_RE = /^#L([0-9]+)(?:C[1-9][0-9]{0,4})?(?:-L([0-9]+)(?:C[1-9][0-9]{0,4})?)?$/;
const GITHUB_MAX_REF_LEN = 255;
const LINEAR_WORKSPACE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LINEAR_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,15}-[1-9][0-9]{0,9}$/;
const JIRA_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.atlassian\.net$/;
const JIRA_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,19}-[1-9][0-9]{0,9}$/;
const ADO_VS_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.visualstudio\.com$/;
const ADO_ORG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/;
const ADO_SEG_RE = /^[A-Za-z0-9._~%-]{1,128}$/;
const ADO_ID_RE = /^[1-9][0-9]{0,9}$/;

function cleanAdoSeg(raw) {
  if (typeof raw !== "string" || !ADO_SEG_RE.test(raw)) return null;
  const decoded = safeDecode(raw);
  if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) return null;
  const clean = sanitizeCardText(decoded, 64);
  return clean || null;
}

/** Strict URI component decode: `null` when any percent escape is malformed (`%ZZ`, a truncated or invalid UTF-8 sequence). */
function strictDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return null;
  }
}

/**
 * Whether a Punycode label body (the part after `xn--`) decodes to at least one real non-ASCII code point (RFC 3492).
 * Browsers refuse a host whose `xn--` label does not. (They also check the Unicode IDNA tables, which core does not carry.)
 * @param {string} body
 */
function isPunycode(body) {
  const cut = body.lastIndexOf("-");
  let len = Math.max(cut, 0), pos = cut > 0 ? cut + 1 : 0;
  if (pos >= body.length) return false;
  let n = 128, i = 0, bias = 72, first = true;
  while (pos < body.length) {
    const prev = i;
    for (let w = 1, k = 36; ; k += 36) {
      const c = body.charCodeAt(pos++);
      const digit = c >= 97 && c <= 122 ? c - 97 : c >= 48 && c <= 57 ? c - 22 : -1;   // NaN past the end: -1
      if (digit < 0) return false;
      i += digit * w;
      if (i > 0x7fffffff) return false;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      w *= 36 - t;
    }
    len++;
    let delta = first ? Math.floor((i - prev) / 700) : (i - prev) >> 1, k = 0;
    delta += Math.floor(delta / len);
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    bias = k + Math.floor((36 * delta) / (delta + 38));
    first = false;
    n += Math.floor(i / len);
    i = (i % len) + 1;
    if (n < 0xa1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return false;
  }
  return true;
}

/**
 * Whether a lower-cased host is one a browser accepts: a DNS name, or a plain dotted-quad IPv4 address.
 * A host whose last label is numeric is parsed as IPv4 by browsers, so `example.123` and `999.999.999.999` are invalid.
 * @param {string} host
 */
function isValidHost(host) {
  if (host.length > MAX_HOST_LENGTH || !HOSTNAME_RE.test(host)) return false;
  const labels = host.split(".");
  if (NUMERIC_LABEL_RE.test(labels[labels.length - 1])) return labels.length === 4 && labels.every(l => IPV4_OCTET_RE.test(l));
  return labels.every(l => !l.startsWith("xn--") || isPunycode(l.slice(4)));
}

/** Safe URI component decode that never throws and rejects control characters. */
function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

/** Sanitize untrusted text for card display (strip HTML-like brackets/control chars, collapse spaces). */
export function sanitizeCardText(str, maxLen = 96) {
  if (typeof str !== "string") return "";
  let s = str
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > maxLen) s = s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
  return s;
}

/** Convert a URL slug like "fix-login-timeout-on-safari" into a clean display title. */
function slugToTitle(rawSlug) {
  if (typeof rawSlug !== "string" || !rawSlug) return "";
  const decoded = safeDecode(rawSlug);
  const spaced = decoded.replace(/[-_]+/g, " ");
  const clean = sanitizeCardText(spaced, 96);
  if (!clean) return "";
  return clean === clean.toLowerCase() ? clean[0].toUpperCase() + clean.slice(1) : clean;
}

/**
 * @typedef {{ host: string, path: string, query: string, hash: string, segments: string[], url: string }} StrictHttpsUrl
 */

/**
 * Strictly parse an `https://` (or, with `http`, an `http://`) URL without host-runtime dependencies: the whole string
 * must be scheme, host, path, query and hash, and the scheme is read from that parse, never from how the string starts.
 * Rejects every other scheme, userinfo credentials, non-default ports, backslashes, control characters, embedded
 * whitespace, HTML-breaking characters, and overly long URLs.
 * @param {unknown} raw
 * @param {boolean} http whether `http://` is allowed too
 * @returns {StrictHttpsUrl | null}
 */
function parseStrictUrl(raw, http) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_LINK_CARD_URL_LENGTH) return null;
  if (CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed) || UNSAFE_URL_CHAR_RE.test(trimmed) || trimmed.includes("\\")) return null;
  const m = HTTP_URL_RE.exec(trimmed);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme !== "https" && !(http && scheme === "http")) return null;
  const authority = m[2];
  // Reject userinfo (`user:pass@host`) and explicit ports (`host:8080`).
  if (authority.includes("@") || authority.includes(":")) return null;
  const host = authority.toLowerCase();
  if (!isValidHost(host)) return null;
  const path = m[3] ?? "/";
  const query = m[4] ?? "";
  const hash = m[5] ?? "";
  // Reject percent-encoded control chars in path/query/hash.
  if (/%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(path + query + hash)) return null;
  const segments = path.split("/").filter(Boolean);
  return {
    host,
    path,
    query,
    hash,
    segments,
    url: `${scheme}://${host}${path}${query}${hash}`,
  };
}

/**
 * Strictly validate an `https://` URL (see `parseStrictUrl`).
 * Reusable for ordinary (compact) links; rich link cards add provider restrictions on top.
 * @param {unknown} raw
 * @returns {StrictHttpsUrl | null}
 */
export function parseStrictHttpsUrl(raw) {
  return parseStrictUrl(raw, false);
}

/**
 * Return the normalized (lower-cased host) strict `https://` URL for an ordinary text link, or `null`.
 * Any https host is allowed; use `parseLinkCardUrl` when a supported rich card provider is required.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function safeHttpsUrl(raw) {
  return parseStrictHttpsUrl(raw)?.url ?? null;
}

/**
 * Return the normalized strict `http://` or `https://` URL that an element's own `link` may open, or `null`: any other
 * scheme (`javascript:`, `data:`, `file:`, …) and anything that does not parse as a whole URL is refused.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function safeHttpUrl(raw) {
  return parseStrictUrl(raw, true)?.url ?? null;
}

/**
 * Decode and validate one GitHub file path / ref segment. Rejects malformed escapes, traversal, separators, and control characters.
 * @param {string} raw
 * @returns {string | null}
 */
function cleanGithubPathSeg(raw) {
  if (typeof raw !== "string" || !raw) return null;
  const decoded = strictDecode(raw);
  if (!decoded || decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) return null;
  if (CONTROL_CHAR_RE.test(decoded) || /[<>"]/.test(decoded)) return null;
  return decoded;
}

/**
 * Parse a GitHub file link hash: `""` (no lines), `#L21`, `#L21-L40`, or `#L21C3-L40C9`.
 * Returns `undefined` for a malformed hash (reject the URL), `null` for no line anchor.
 * @param {string} hash
 * @returns {{ start: number, end: number } | null | undefined}
 */
function parseGithubLineHash(hash) {
  if (!hash) return null;
  const m = GITHUB_LINE_HASH_RE.exec(hash);
  if (!m) return undefined;
  const [, a, b] = m;
  if (!GITHUB_LINE_RE.test(a) || (b !== undefined && !GITHUB_LINE_RE.test(b))) return undefined;
  const start = Number(a);
  const end = b === undefined ? start : Number(b);
  if (end < start) return undefined;
  return { start, end };
}

/**
 * Parse `https://github.com/<owner>/<repo>/blob/<ref>/<path…>[#L21[-L40]]` into card metadata.
 * The ref is the first segment after `blob` (slashed branch names cannot be resolved offline).
 * @param {StrictHttpsUrl} u
 * @param {string} owner
 * @param {string} repo
 */
function parseGithubFileUrl(u, owner, repo) {
  const { segments } = u;
  if (segments.length < 5) return null;
  const ref = cleanGithubPathSeg(segments[3]);
  if (!ref || ref.length > GITHUB_MAX_REF_LEN) return null;
  /** @type {string[]} */
  const pathSegs = [];
  for (const seg of segments.slice(4)) {
    const clean = cleanGithubPathSeg(seg);
    if (!clean) return null;
    pathSegs.push(clean);
  }
  // Reject empty segments (`//`) inside the file path: GitHub never emits them.
  if (u.path.slice(1).split("/").length !== segments.length) return null;
  const lines = parseGithubLineHash(u.hash);
  if (lines === undefined) return null;
  const filePath = pathSegs.join("/");
  const filename = sanitizeCardText(pathSegs[pathSegs.length - 1], 96);
  if (!filename) return null;
  const lineLabel = lines ? (lines.start === lines.end ? `L${lines.start}` : `L${lines.start}–L${lines.end}`) : "";
  const lineAnchor = lines ? (lines.start === lines.end ? `#L${lines.start}` : `#L${lines.start}-L${lines.end}`) : "";
  const repoSlug = `${owner}/${repo}`;
  const canonicalHost = "github.com";
  const rawPath = segments.slice(4).join("/");
  return {
    provider: "github",
    providerName: LINK_CARD_PROVIDERS.github.name,
    kind: "File",
    key: `${repoSlug}/blob/${ref}/${filePath}${lineAnchor}`,
    shortKey: lineLabel,
    subtitle: sanitizeCardText(`${repoSlug}@${ref}`, 96),
    title: lineLabel ? `${filename} · ${lineLabel}` : filename,
    url: `https://${canonicalHost}${u.path}${u.query}${u.hash}`,
    displayUrl: `${canonicalHost}/${repoSlug}/blob/${segments[3]}/${rawPath}${lineAnchor}`,
    file: { owner, repo, ref, path: filePath, filename, lines },
  };
}

/**
 * Strict `http(s)://` URL of a standalone text element's compact link (`text.link`), or `null`.
 * Ordinary text links accept any strict host; rich cards keep their provider restrictions.
 * @param {any} el
 * @returns {string | null}
 */
export function textLinkUrl(el) {
  if (!el || el.type !== "text" || el.isDeleted || el.containerId || typeof el.link !== "string") return null;
  return safeHttpUrl(el.link);
}

/**
 * Strict `http(s)://` URL of the plain `link` on a shape, line, drawing or picture, or `null`. Text has `textLinkUrl`
 * (a label opens its shape's link, not one of its own); frames and videos have none. A rectangle that says it is a rich
 * card or an embed is never an ordinary link, even when its URL no longer passes as that card or embed.
 * @param {any} el
 * @returns {string | null}
 */
export function shapeLinkUrl(el) {
  if (!el || el.isDeleted || typeof el.link !== "string") return null;
  if (el.type === "text" || el.type === "frame" || el.type === "video") return null;
  if (el.customData?.linkCard != null || el.customData?.embed != null) return null;
  return safeHttpUrl(el.link);
}

/**
 * The `link` a text element should have once its text becomes `text`. A link that was simply its own displayed URL
 * (as a pasted URL is) follows the text: the new URL, or none. A link behind a custom label is kept as it is.
 * @param {any} el the element before the edit
 * @param {string} text
 * @returns {string | null}
 */
export function linkAfterTextEdit(el, text) {
  if (prototypeLink(el)) return el.link;
  const link = el.link ?? null, url = textLinkUrl(el);
  return url && url === safeHttpUrl(el.text) ? (parsePrototypeLink(text) ? text : safeHttpUrl(text)) : link;
}

/** Extract a query parameter value from a raw `?a=1&b=2` query string. */
function queryParam(query, name) {
  if (!query || query[0] !== "?") return null;
  const pairs = query.slice(1).split("&");
  for (const pair of pairs) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const k = eq < 0 ? pair : pair.slice(0, eq);
    if (k === name) return eq < 0 ? "" : safeDecode(pair.slice(eq + 1));
  }
  return null;
}

/**
 * Parse a single Jira, Linear, Azure DevOps, or GitHub issue/PR/discussion/file URL into structured card metadata.
 * Returns `null` if the input is not a strictly valid, supported `https://` URL.
 */
export function parseLinkCardUrl(raw) {
  const u = parseStrictHttpsUrl(raw);
  if (!u) return null;
  const { host, segments, query } = u;

  // 1. GitHub: https://github.com/<owner>/<repo>/(issues|pull|discussions)/<num>
  //         or https://github.com/<owner>/<repo>/blob/<ref>/<path…>[#L21[-L40]]
  if (host === "github.com" || host === "www.github.com") {
    if (segments.length < 4) return null;
    const [owner, repo, section, num, extra] = segments;
    if (!GITHUB_OWNER_RE.test(owner)) return null;
    if (!GITHUB_REPO_RE.test(repo) || repo === "." || repo === "..") return null;
    if (section === "blob") return parseGithubFileUrl(u, owner, repo);
    if (segments.length > 5) return null;
    if (!GITHUB_NUM_RE.test(num)) return null;
    const kind = section === "issues" ? "Issue" : section === "pull" ? "PR" : section === "discussions" ? "Discussion" : null;
    if (!kind) return null;
    if (extra !== undefined && !(section === "pull" && GITHUB_PR_SUBPATHS.has(extra))) return null;
    const canonicalHost = "github.com";
    const canonicalUrl = `https://${canonicalHost}${u.path}${u.query}${u.hash}`;
    const subtitle = `${owner}/${repo}`;
    const key = `${subtitle}#${num}`;
    return {
      provider: "github",
      providerName: LINK_CARD_PROVIDERS.github.name,
      kind,
      key,
      shortKey: `#${num}`,
      subtitle,
      title: `${kind} #${num} · ${subtitle}`,
      url: canonicalUrl,
      displayUrl: `${canonicalHost}/${subtitle}/${section}/${num}`,
    };
  }

  // 2. Linear: https://linear.app/<workspace>/issue/<TEAM-123>[/<slug>]
  if (host === "linear.app" || host === "www.linear.app") {
    if (segments.length < 3 || segments.length > 4) return null;
    const [workspace, section, rawKey, rawSlug] = segments;
    if (!LINEAR_WORKSPACE_RE.test(workspace) || section !== "issue") return null;
    if (!LINEAR_KEY_RE.test(rawKey)) return null;
    const key = rawKey.toUpperCase();
    const slugTitle = rawSlug ? slugToTitle(rawSlug) : "";
    const title = slugTitle || `${workspace} / ${key}`;
    const canonicalHost = "linear.app";
    const canonicalUrl = `https://${canonicalHost}${u.path}${u.query}${u.hash}`;
    return {
      provider: "linear",
      providerName: LINK_CARD_PROVIDERS.linear.name,
      kind: "Issue",
      key,
      shortKey: key,
      subtitle: workspace,
      title,
      url: canonicalUrl,
      displayUrl: `${canonicalHost}/${workspace}/issue/${key}`,
    };
  }

  // 3. Jira: https://<subdomain>.atlassian.net/browse/<PROJ-123>
  //       or https://<subdomain>.atlassian.net/jira/...?selectedIssue=<PROJ-123>
  //       or https://<subdomain>.atlassian.net/jira/.../selectedIssue=<PROJ-123>
  const jiraHost = JIRA_HOST_RE.exec(host);
  if (jiraHost) {
    let rawKey = null;
    if (segments.length === 2 && segments[0] === "browse") {
      rawKey = segments[1];
    } else if (segments.length >= 2 && segments[0] === "jira") {
      rawKey = queryParam(query, "selectedIssue");
      if (!rawKey) {
        const seg = segments.find(s => s.startsWith("selectedIssue="));
        if (seg) rawKey = safeDecode(seg.slice("selectedIssue=".length));
      }
    }
    if (!rawKey || !JIRA_KEY_RE.test(rawKey)) return null;
    const key = rawKey.toUpperCase();
    return {
      provider: "jira",
      providerName: LINK_CARD_PROVIDERS.jira.name,
      kind: "Issue",
      key,
      shortKey: key,
      subtitle: host,
      title: `${key} · Jira Issue`,
      url: u.url,
      displayUrl: `${host}/browse/${key}`,
    };
  }

  // 4. Azure DevOps (ADO):
  //    - Work Items: https://dev.azure.com/{org}/{project}/_workitems/edit/{id}
  //                  https://{org}.visualstudio.com/{project}/_workitems/edit/{id}
  //    - Pull Requests: https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequest/{id}
  //                     https://{org}.visualstudio.com/{project}/_git/{repo}/pullrequest/{id}
  //    - Repos: https://dev.azure.com/{org}/{project}/_git/{repo}
  //             https://{org}.visualstudio.com/{project}/_git/{repo}
  //    - Boards: https://dev.azure.com/{org}/{project}/_boards/...
  //              https://{org}.visualstudio.com/{project}/_boards/...
  const adoVsHost = ADO_VS_HOST_RE.exec(host);
  if (host === "dev.azure.com" || adoVsHost) {
    let org, rawProject, rest;
    if (host === "dev.azure.com") {
      if (segments.length < 3) return null;
      [org, rawProject, ...rest] = segments;
      if (!ADO_ORG_RE.test(org)) return null;
    } else {
      const vsSegs = segments[0]?.toLowerCase() === "defaultcollection" ? segments.slice(1) : segments;
      if (vsSegs.length < 2) return null;
      org = adoVsHost[1];
      [rawProject, ...rest] = vsSegs;
    }
    if (rawProject.startsWith("_")) return null;
    const project = cleanAdoSeg(rawProject);
    if (!project || !rest.length) return null;
    const basePath = host === "dev.azure.com" ? `${host}/${org}/${rawProject}` : `${host}/${rawProject}`;
    const scope = `${org}/${project}`;
    const section = rest[0].toLowerCase();

    if (section === "_workitems" && rest.length === 3 && rest[1].toLowerCase() === "edit" && ADO_ID_RE.test(rest[2])) {
      const id = rest[2];
      return {
        provider: "ado",
        providerName: LINK_CARD_PROVIDERS.ado.name,
        kind: "Work Item",
        key: `${scope}#${id}`,
        shortKey: `ADO #${id}`,
        subtitle: scope,
        title: `Work Item #${id} · ${project}`,
        url: u.url,
        displayUrl: `${basePath}/_workitems/edit/${id}`,
      };
    }

    if (section === "_git" && rest.length === 4 && rest[2].toLowerCase() === "pullrequest" && ADO_ID_RE.test(rest[3])) {
      const repo = cleanAdoSeg(rest[1]);
      if (!repo) return null;
      const id = rest[3];
      return {
        provider: "ado",
        providerName: LINK_CARD_PROVIDERS.ado.name,
        kind: "PR",
        key: `${scope}/${repo}#${id}`,
        shortKey: `ADO PR #${id}`,
        subtitle: `${scope}/${repo}`,
        title: `PR #${id} · ${repo}`,
        url: u.url,
        displayUrl: `${basePath}/_git/${rest[1]}/pullrequest/${id}`,
      };
    }

    if (section === "_git" && rest.length === 2) {
      const repo = cleanAdoSeg(rest[1]);
      if (!repo) return null;
      return {
        provider: "ado",
        providerName: LINK_CARD_PROVIDERS.ado.name,
        kind: "Repo",
        key: `${scope}/${repo}`,
        shortKey: "ADO Repo",
        subtitle: scope,
        title: `${repo} · Azure Repos`,
        url: u.url,
        displayUrl: `${basePath}/_git/${rest[1]}`,
      };
    }

    if (section === "_boards") {
      const tail = [];
      for (const seg of rest.slice(1)) {
        const cleaned = cleanAdoSeg(seg);
        if (!cleaned) return null;
        tail.push(cleaned);
      }
      const boardName = tail.length ? tail[tail.length - 1] : "";
      return {
        provider: "ado",
        providerName: LINK_CARD_PROVIDERS.ado.name,
        kind: "Board",
        key: tail.length ? `${scope}/boards/${tail.join("/")}` : `${scope}/boards`,
        shortKey: "ADO Board",
        subtitle: scope,
        title: boardName ? `${boardName} · Azure Boards` : `${project} · Azure Boards`,
        url: u.url,
        displayUrl: `${basePath}/_boards${rest.length > 1 ? "/" + rest.slice(1).join("/") : "/"}`,
      };
    }

    return null;
  }

  return null;
}

/** Return a strictly validated `https://` URL for a supported link card, or `null`. */
export function safeLinkCardUrl(raw) {
  return parseLinkCardUrl(raw)?.url ?? null;
}

/**
 * Build a 100% protocol v1.1-valid Excalidraw `rectangle` element representing a rich link card.
 * Accepts either a parsed link-card object from `parseLinkCardUrl` or a raw URL string.
 */
export function buildLinkCard(parsedOrUrl, opts = {}) {
  const parsed = typeof parsedOrUrl === "string" ? parseLinkCardUrl(parsedOrUrl) : (parsedOrUrl?.url ? parseLinkCardUrl(parsedOrUrl.url) : null);
  if (!parsed) return null;
  const meta = LINK_CARD_PROVIDERS[parsed.provider];
  const width = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : LINK_CARD_WIDTH;
  const height = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : LINK_CARD_HEIGHT;
  const x = Number.isFinite(opts.x) ? opts.x : 0;
  const y = Number.isFinite(opts.y) ? opts.y : 0;
  const title = opts.title ? sanitizeCardText(opts.title, 96) || parsed.title : parsed.title;
  const fields = {
    x,
    y,
    width,
    height,
    strokeColor: meta.accent,
    backgroundColor: "#ffffff",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    roundness: { type: 3 },
    opacity: 100,
    link: parsed.url,
    customData: {
      layer: opts.layer ?? BASE_LAYER,
      z: Number.isFinite(opts.z) ? opts.z : 0,
      linkCard: {
        version: 1,
        provider: parsed.provider,
        kind: parsed.kind,
        key: parsed.key,
        title,
        subtitle: parsed.subtitle,
      },
    },
  };
  if (typeof opts.id === "string" && opts.id.length > 0 && opts.id.length <= 64) fields.id = opts.id;
  return makeElement("rectangle", fields);
}

/**
 * Detect and parse rich link card metadata from a board element.
 * Always re-validates `el.link` with `parseLinkCardUrl` so tampered `customData`
 * can never inject unsafe URLs or spoof providers.
 */
export function parseLinkCardFromElement(el) {
  if (!el || el.type !== "rectangle" || typeof el.link !== "string" || !el.link) return null;
  // Only recognize explicit Plenary rich link cards (`customData.linkCard`); never hijack
  // arbitrary imported Excalidraw rectangles that happen to carry a Jira/Linear/GitHub `link`.
  const custom = el.customData?.linkCard;
  if (!custom || typeof custom !== "object" || Array.isArray(custom)) return null;
  const parsed = parseLinkCardUrl(el.link);
  if (!parsed) return null;
  const customTitle = typeof custom.title === "string" ? sanitizeCardText(custom.title, 96) : "";
  return {
    ...parsed,
    title: customTitle || parsed.title,
    meta: LINK_CARD_PROVIDERS[parsed.provider],
  };
}

/** Resolve a live canvas destination without treating a rejected card as an ordinary URL.
 * @param {{ type: string, isDeleted?: boolean } | null | undefined} el
 * @returns {string | null}
 */
export function elementLinkUrl(el) {
  if (!el || el.isDeleted) return null;
  return el.type === "text" ? textLinkUrl(el) : parseLinkCardFromElement(el)?.url ?? shapeLinkUrl(el);
}

export const isLinkCard = el => parseLinkCardFromElement(el) !== null;

/**
 * Local (unrotated) hit rectangle for the top-right open-link (`↗`) badge on a rich link card,
 * or `null` when the card is too small to display the badge inside its bounds.
 * Shared by `render.js` (drawing) and `editor.js` / `app.js` (hit-testing & pointer cursor).
 */
export function linkCardOpenBadgeRect(el) {
  const x = Math.min(el.x, el.x + el.width);
  const y = Math.min(el.y, el.y + el.height);
  const w = Math.abs(el.width);
  const h = Math.abs(el.height);
  if (w < 32 || h < 24) return null;
  const pad = Math.min(LINK_CARD_OPEN_BADGE_PAD, Math.max(2, Math.min(w, h) * 0.12));
  const maxSize = Math.min(w - pad * 2, h - pad * 2);
  if (maxSize < 12) return null;
  const size = Math.min(LINK_CARD_OPEN_BADGE_SIZE, maxSize, Math.max(12, Math.min(w, h) * 0.28));
  return { x: x + w - pad - size, y: y + pad, w: size, h: size };
}

/** Test whether a scene point `p` (accounting for element rotation) hits the card's `↗` open badge. */
export function isPointInLinkCardOpenAction(el, p, pad = 4) {
  if (!isLinkCard(el) || !p) return false;
  const r = linkCardOpenBadgeRect(el);
  if (!r) return false;
  const x = Math.min(el.x, el.x + el.width);
  const y = Math.min(el.y, el.y + el.height);
  const w = Math.abs(el.width);
  const h = Math.abs(el.height);
  let lx = p.x, ly = p.y;
  const a = el.angle || 0;
  if (a) {
    const cx = x + w / 2, cy = y + h / 2;
    const s = Math.sin(-a), c = Math.cos(-a);
    const dx = p.x - cx, dy = p.y - cy;
    lx = cx + dx * c - dy * s;
    ly = cy + dx * s + dy * c;
  }
  if (lx < x || lx > x + w || ly < y || ly > y + h) return false;
  return lx >= r.x - pad && lx <= r.x + r.w + pad && ly >= r.y - pad && ly <= r.y + r.h + pad;
}

/** Same-board targets only. IDs use the same alphabet and length as parseDeepLink. */
export function parsePrototypeLink(raw) {
  if (raw === "#back") return { kind: "back" };
  const match = typeof raw === "string" && /^#(frame|view)=([A-Za-z0-9._:-]{1,128})$/.exec(raw);
  return match ? { kind: match[1], id: match[2] } : null;
}

/** Kept separate from URL validation so browser openers can only receive HTTP(S). */
export function prototypeLink(el) {
  if (!el || el.isDeleted || el.containerId || el.customData?.linkCard || el.customData?.embed) return null;
  if (!["frame", "rectangle", "diamond", "ellipse", "text"].includes(el.type)) return null;
  return parsePrototypeLink(el.link) ? el.link : null;
}

export const elementLinkTarget = el => prototypeLink(el) ?? elementLinkUrl(el);
export const textLinkTarget = el => el?.type === "text" ? prototypeLink(el) ?? textLinkUrl(el) : null;
export const shapeLinkTarget = el => el?.type !== "text" ? prototypeLink(el) ?? shapeLinkUrl(el) : null;
