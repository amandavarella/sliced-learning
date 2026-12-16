// Live updates: the reader looks at the original page again and tells whether
// it has changed since the saved copy was made.
//
// A toolbar click reads the page from its tab, through activeTab. Looking
// again later has no tab to read, so the reader fetches the page address
// itself, with your session, and runs the same extractor and cleaning on the
// HTML it gets back. Chrome only allows that fetch for sites the extension
// may access, so access is asked for once per site (optional_host_permissions
// in the manifest), from the reader's "Keep up to date" button.
//
// The fetch must give back the same page: a redirect to a sign-in page, an
// error status or a page the extractor reads as another kind all count as
// "could not check", and the saved copy is left alone.
import { cleanExtracted, extractPage } from "./extractors/index.js";
import { DEFAULT_LIMITS, inlineImages } from "./extractors/inlineImages.js";
import { createCaptureFetch } from "./imageFetch.js";
import { pageSignature } from "./pageSignature.js";
import { normaliseUrl } from "./urlKey.js";

const TIMEOUT_MS = 20000;

// Kinds read by Readability or the generic capture. Their pages often carry
// text that differs on every load (related links, counters), so they are
// only checked when asked, not in the background.
const MANUAL_ONLY_KINDS = new Set(["article", "generic"]);

export const checksInBackground = (kind) => !MANUAL_ONLY_KINDS.has(kind || "generic");

// Reasons a check can fail, for the reader's status line
export const CHECK_FAILURES = {
  offline: "Could not reach the page",
  http: "The page answered with an error",
  busy: "The site asked the reader to slow down",
  moved: "The page asked to sign in or has moved",
  unrecognised: "The page no longer looks the same kind of page",
  route: "The page could only be read in a poorer form than the saved copy",
};

// retryAfterMs: how long background checks should stay away, when the site
// said so (HTTP 429)
export class UpdateCheckError extends Error {
  constructor(code, detail = "", retryAfterMs = null) {
    super(detail ? `${CHECK_FAILURES[code]} (${detail})` : CHECK_FAILURES[code]);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

const TOO_MANY_REQUESTS = 429;
const BUSY_PAUSE_MS = 10 * 60 * 1000;

// Retry-After in seconds, never less than the default pause
const pauseOf = (response) => {
  const seconds = Number(response.headers?.get?.("retry-after"));
  return Math.max(BUSY_PAUSE_MS, Number.isFinite(seconds) ? seconds * 1000 : 0);
};

const isWebUrl = (value) => {
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

// The match pattern Chrome grants access by: the whole site of the page
export const accessPattern = (sourceUrl) => `${new URL(sourceUrl).origin}/*`;

export const hasAccess = async (sourceUrl, permissions = globalThis.chrome?.permissions) => {
  if (!isWebUrl(sourceUrl) || !permissions?.contains) {
    return false;
  }
  return permissions.contains({ origins: [accessPattern(sourceUrl)] });
};

// Must run inside a click: Chrome shows its own "allow" dialog
export const requestAccess = async (sourceUrl, permissions = globalThis.chrome?.permissions) => {
  if (!isWebUrl(sourceUrl) || !permissions?.request) {
    return false;
  }
  return permissions.request({ origins: [accessPattern(sourceUrl)] });
};

const pageAddress = (sourceUrl) => {
  const url = new URL(sourceUrl);
  url.hash = "";
  return url.href;
};

const fetchPage = async (address, fetchImpl) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(address, {
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (error) {
    throw new UpdateCheckError("offline", String(error?.message || error));
  } finally {
    clearTimeout(timer);
  }
  if (response.status === TOO_MANY_REQUESTS) {
    throw new UpdateCheckError("busy", "", pauseOf(response));
  }
  if (!response.ok) {
    throw new UpdateCheckError("http", `HTTP ${response.status}`);
  }
  // A sign-in wall answers 200 at another address
  if (response.url && normaliseUrl(response.url) !== normaliseUrl(address)) {
    throw new UpdateCheckError("moved");
  }
  return response.text();
};

// The page as it is now: { kind, title, body, signature, extraction }. `body`
// is the cleaned element, with its images still as links. `via` is the route
// the saved copy was read by, where the extractor has several (Confluence:
// its API or the rendered page); another route now is not the same reading
// of the page, so it is refused.
export const fetchLatest = async (
  { sourceUrl, kind, via = null },
  { fetchImpl = (url, init) => fetch(url, init), DOMParserImpl = globalThis.DOMParser } = {},
) => {
  const address = pageAddress(sourceUrl);
  const html = await fetchPage(address, fetchImpl);
  const document = new DOMParserImpl().parseFromString(html, "text/html");
  const extracted = await extractPage(document, address, {
    fetchImpl: (url, init) => fetchImpl(url, { ...init, credentials: "include" }),
  });
  if (!extracted?.bodyElement || extracted.kind !== (kind || "generic")) {
    throw new UpdateCheckError("unrecognised", extracted?.kind || "");
  }
  if (via && extracted.via !== via) {
    throw new UpdateCheckError("route", `${extracted.via || "page"} instead of ${via}`);
  }
  const body = cleanExtracted(extracted, address);
  return {
    kind: extracted.kind,
    title: extracted.title || address,
    body,
    signature: pageSignature(body),
    extraction: extracted.via
      ? { via: extracted.via, format: extracted.format || null, apiErrors: extracted.apiErrors || [] }
      : null,
  };
};

// Inlines the images of a fetched body, as the capture script does. The
// reader is an extension page, so "include" sends the site's session for
// private images; a host that refuses a credentialed request is tried again
// without, and then through the service worker.
export const inlineLatestImages = async (body, { fetchImpl = (url, init) => fetch(url, init), sendMessage } = {}) => {
  const captureFetch = createCaptureFetch({
    pageFetch: async (url, init) => {
      try {
        return await fetchImpl(url, { ...init, credentials: "include" });
      } catch {
        return fetchImpl(url, { ...init, credentials: "omit" });
      }
    },
    sendMessage,
    maxBytes: DEFAULT_LIMITS.perImageBytes,
  });
  return inlineImages(body, { fetchImpl: captureFetch });
};
