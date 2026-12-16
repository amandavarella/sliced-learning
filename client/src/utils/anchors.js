// In-page anchors of the original document. The captured HTML keeps the
// original ids, and its links are absolute, so a link to a section of the
// same page reads <sourceUrl>#<id>. The reader follows those inside the
// training instead of opening the original page.

const withoutHash = (value) => {
  const url = new URL(value);
  url.hash = "";
  return url.href;
};

const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

// The id a link points at when it targets a section of the training's own
// source page, else null
export const samePageAnchor = (href, sourceUrl) => {
  if (!href || !sourceUrl) {
    return null;
  }
  try {
    const target = new URL(href, sourceUrl);
    if (target.hash.length < 2 || withoutHash(target.href) !== withoutHash(sourceUrl)) {
      return null;
    }
    return decode(target.hash.slice(1));
  } catch {
    return null;
  }
};

// Map of element id to the index of the first segment that holds it. A list
// or table split across segments repeats its start tag, so the first wins.
export const buildAnchorIndex = (segments = []) => {
  const index = new Map();
  if (typeof DOMParser === "undefined") {
    return index;
  }
  const parser = new DOMParser();
  segments.forEach((segment, segmentIndex) => {
    if (!segment?.html || !segment.html.includes("id=")) {
      return;
    }
    const document = parser.parseFromString(segment.html, "text/html");
    for (const node of document.querySelectorAll("[id]")) {
      if (node.id && !index.has(node.id)) {
        index.set(node.id, segmentIndex);
      }
    }
  });
  return index;
};

// GitHub prefixes ids with "user-content-" while its links leave the prefix
// out (the capture drops it, but a link may still carry it), and it matches
// heading anchors without regard to case
const candidates = (id) => {
  const bare = id.replace(/^user-content-/, "");
  return [...new Set([id, bare, id.toLowerCase(), bare.toLowerCase()])];
};

// { id, segmentIndex } for an anchor the training holds, else null
export const resolveAnchor = (index, id) => {
  if (!id || !index?.size) {
    return null;
  }
  for (const candidate of candidates(id)) {
    if (index.has(candidate)) {
      return { id: candidate, segmentIndex: index.get(candidate) };
    }
  }
  return null;
};

// Looked up inside the segment only, so an id that matches one of the app's
// own elements can never be the target
export const findAnchorElement = (container, id) =>
  container?.querySelector(`.segment-body [id="${CSS.escape(id)}"]`) ?? null;
