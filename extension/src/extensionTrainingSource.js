// Training source for the extension's reader page, backed by
// chrome.storage.local (see storage.js for the layout). Slicing runs here
// rather than in the service worker because the page has DOMParser.
import DOMPurify from "dompurify";
import { sliceHtml } from "../../shared/slice.js";
import { createBrowserDom } from "../../shared/dom/browser.js";
import { createSanitizer } from "../../shared/sanitize.js";
import { listBlocks } from "../../client/src/utils/readingPosition.js";
import {
  checksInBackground,
  fetchLatest,
  hasAccess,
  inlineLatestImages,
  requestAccess,
} from "./liveUpdate.js";
import { formatBytes, kindLabel, siteOf, skippedImagesNote } from "./sourceKinds.js";
import {
  bytesInUse,
  deleteCapture,
  deleteTrainingAndCapture,
  readAllTrainings,
  readCapture,
  readTraining,
  writeTraining,
} from "./storage.js";

const UNSUPPORTED_MESSAGE =
  "Sliced Learning can't read this page. Chrome does not let extensions read its own pages (chrome:// and about: pages, other extensions), local files or the Chrome Web Store. Open a web page (http or https) and click the toolbar button again.";
// Shown when the capture started and then failed, with the service worker's
// reason so the cause is visible without opening its console
export const captureFailedMessage = (reason) => {
  const detail = String(reason || "").trim().replace(/[.\s]+$/, "");
  return `Sliced Learning could not capture this page.${detail ? ` Reason: ${detail}.` : ""} Reload the page and click the toolbar button again.`;
};
const MISSING_MESSAGE =
  "Nothing has been captured for this page yet. Open the page and click the Sliced Learning toolbar button, or right-click it and choose Read without slicing.";

const READER_PATH = "reader.html";

const emptyProgress = (payload) => ({
  completed: (payload.segments || []).map(() => false),
  activeIndex: 0,
});

const toReaderTraining = (key, stored, capture = null) => ({
  ...stored.payload,
  // The section the page's address pointed at when it was captured. Only a
  // page read without slicing opens there; a sliced training opens at the
  // learner's saved position.
  initialAnchor: stored.payload.unsliced && capture?.anchor ? capture.anchor : null,
  storageKey: key,
  progress: stored.progress,
  capturedAt: stored.capturedAt || null,
  stats: stored.stats || null,
  // Set when the toolbar was clicked again after this training was saved:
  // the reader asks whether to keep the training or re-slice the capture
  pendingCapture: capture?.pending ? { capturedAt: capture.capturedAt || null } : null,
});

// A capture made with "Read without slicing" (capture.fullPage) becomes one
// segment holding the whole page, marked payload.unsliced so the reader
// leaves out the section navigation and progress.
const sliceCapture = (capture) => {
  const unsliced = Boolean(capture.fullPage);
  const payload = sliceHtml({
    html: capture.html,
    title: capture.title,
    sourceUrl: capture.sourceUrl,
    dom: createBrowserDom(DOMParser),
    sanitize: createSanitizer(DOMPurify),
    ...(unsliced ? { maxWordsPerSegment: Infinity } : {}),
  });
  const base = { ...payload, type: "article", sourceKind: capture.kind || "generic" };
  if (!unsliced) {
    return base;
  }
  return {
    ...base,
    unsliced: true,
    segmentMinutes: base.segments[0]?.estimatedMinutes ?? base.segmentMinutes,
    segments: base.segments.map((segment) => ({ ...segment, label: "Full page" })),
  };
};

const storeSlicedCapture = async (key, capture) => {
  const payload = sliceCapture(capture);
  const stored = {
    payload,
    progress: emptyProgress(payload),
    capturedAt: capture.capturedAt,
    progressUpdatedAt: capture.capturedAt,
    stats: capture.stats || null,
    // Which route the extractor took (Confluence: api-v2, api-v1 or dom)
    extraction: capture.extraction || null,
  };
  await writeTraining(key, stored);
  await deleteCapture(key);
  return toReaderTraining(key, stored, { anchor: capture.anchor });
};

const isNewer = (capture, stored) => !stored.capturedAt || !capture.capturedAt || capture.capturedAt > stored.capturedAt;

const loadTraining = async ({ key, reslice }) => {
  const [existing, capture] = await Promise.all([readTraining(key), readCapture(key)]);

  if (capture && (reslice || !existing)) {
    return storeSlicedCapture(key, capture);
  }
  if (!existing) {
    throw new Error(MISSING_MESSAGE);
  }
  if (capture && !reslice) {
    if (isNewer(capture, existing)) {
      return toReaderTraining(key, existing, { ...capture, pending: true });
    }
    // An older capture left behind: the training already covers it
    await deleteCapture(key);
  }
  return toReaderTraining(key, existing);
};

// One load per key at a time, so a double-mounted effect cannot slice the
// same capture twice or race the capture deletion
const pendingLoads = new Map();

const loadOnce = (request) => {
  const pendingKey = `${request.key}|${request.reslice ? 1 : 0}`;
  if (!pendingLoads.has(pendingKey)) {
    pendingLoads.set(
      pendingKey,
      loadTraining(request).finally(() => pendingLoads.delete(pendingKey)),
    );
  }
  return pendingLoads.get(pendingKey);
};

const readerHref = (key) => `${READER_PATH}?${new URLSearchParams({ key }).toString()}`;

const toSummary = ([key, stored]) => {
  const payload = stored.payload || {};
  const completed = stored.progress?.completed || [];
  const totalSegments = payload.segments?.length || payload.totalSegments || 0;
  return {
    key,
    title: payload.title || key,
    sourceUrl: payload.sourceUrl || key,
    site: siteOf(payload.sourceKind, payload.sourceUrl || key),
    kindLabel: kindLabel(payload.sourceKind, payload.sourceUrl || key),
    capturedAt: stored.capturedAt || null,
    updatedAt: stored.progressUpdatedAt || stored.capturedAt || null,
    completedCount: completed.filter(Boolean).length,
    totalSegments,
    unsliced: Boolean(payload.unsliced),
    readMinutes: payload.unsliced ? payload.segments?.[0]?.estimatedMinutes ?? null : null,
    href: readerHref(key),
  };
};

const byLastUpdate = (left, right) => (right.updatedAt || "").localeCompare(left.updatedAt || "");

// Live updates (liveUpdate.js). The newest version built for a training is
// kept here until it is applied, so a change that waits for the reader is
// not fetched and inlined again on every check.
const builtUpdates = new Map();

const siteName = (sourceUrl) => {
  try {
    return new URL(sourceUrl).hostname.replace(/^www\./, "");
  } catch {
    return "this site";
  }
};

const parseSegment = (html) => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

const sameText = (left, right) => {
  const leftTexts = listBlocks(left.segments, parseSegment).map((block) => block.text);
  const rightTexts = listBlocks(right.segments, parseSegment).map((block) => block.text);
  return leftTexts.length === rightTexts.length && leftTexts.every((text, index) => text === rightTexts[index]);
};

const captureOf = (stored, latest, html, stats = null) => ({
  title: latest.title,
  html,
  sourceUrl: stored.payload.sourceUrl,
  capturedAt: new Date().toISOString(),
  kind: latest.kind,
  stats,
  extraction: latest.extraction,
  fullPage: Boolean(stored.payload.unsliced),
});

// Whether the page differs from the saved training. A training checked
// before carries the signature it was last compared with. One that was never
// checked (captured from the toolbar) is compared by its text instead, and
// takes the signature when the text is the same.
const differsFromSaved = async (key, stored, latest) => {
  if (stored.liveSignature) {
    return stored.liveSignature !== latest.signature;
  }
  const textOnly = sliceCapture(captureOf(stored, latest, latest.body.outerHTML));
  if (!sameText(stored.payload, textOnly)) {
    return true;
  }
  const current = await readTraining(key);
  if (current) {
    await writeTraining(key, { ...current, liveSignature: latest.signature });
  }
  return false;
};

const checkForUpdate = async (training) => {
  const key = training?.storageKey;
  const stored = key ? await readTraining(key) : null;
  if (!stored) {
    return { changed: false };
  }
  const latest = await fetchLatest({
    sourceUrl: stored.payload.sourceUrl,
    kind: stored.payload.sourceKind,
    via: stored.extraction?.via || null,
  });
  if (!(await differsFromSaved(key, stored, latest))) {
    builtUpdates.delete(key);
    return { changed: false };
  }
  const built = builtUpdates.get(key);
  if (built?.signature === latest.signature) {
    return { changed: true, update: built };
  }
  const stats = await inlineLatestImages(latest.body, {
    sendMessage: (message) => chrome.runtime.sendMessage(message),
  });
  const capture = captureOf(stored, latest, latest.body.outerHTML, stats);
  const payload = sliceCapture(capture);
  const update = {
    signature: latest.signature,
    payload,
    // Less than half the text is left. That may be a real cut, or a page
    // that came back incomplete, so the reader is asked before it replaces
    // the saved copy.
    shrunk: payload.totalWords * 2 < (stored.payload.totalWords || 0),
    capturedAt: capture.capturedAt,
    stats,
    extraction: capture.extraction,
  };
  builtUpdates.set(key, update);
  return { changed: true, update };
};

// Replaces the saved training with the update. `progress` is the reader's
// place carried over to the new segments.
const applyUpdate = async (training, update, progress) => {
  const key = training.storageKey;
  const stored = await readTraining(key);
  if (!stored) {
    throw new Error(MISSING_MESSAGE);
  }
  const next = {
    ...stored,
    payload: update.payload,
    progress: progress || emptyProgress(update.payload),
    capturedAt: update.capturedAt,
    progressUpdatedAt: new Date().toISOString(),
    stats: update.stats || null,
    extraction: update.extraction || null,
    liveSignature: update.signature,
  };
  await writeTraining(key, next);
  builtUpdates.delete(key);
  return toReaderTraining(key, next);
};

// The key whose ?key= the reader last wrote, so a reset to the library can
// clear it without the first, empty render clearing the key being loaded
let syncedKey = null;

export const extensionTrainingSource = {
  capabilities: {
    urlInput: false,
    examples: false,
    shareLinks: false,
    openOriginal: true,
    library: true,
  },

  process() {
    return Promise.reject(new Error("The extension slices the open page from the toolbar button."));
  },

  readInitialRequest() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("unsupported") === "1") {
      return { unsupported: true };
    }
    if (params.get("failed") === "1") {
      return { failed: true, reason: params.get("reason") || "" };
    }
    const key = params.get("key");
    if (!key) {
      return null;
    }
    return { key, reslice: params.get("reslice") === "1" };
  },

  async load(request) {
    if (request.unsupported) {
      throw new Error(UNSUPPORTED_MESSAGE);
    }
    if (request.failed) {
      throw new Error(captureFailedMessage(request.reason));
    }
    const training = await loadOnce(request);
    document.title = training.title;
    return training;
  },

  async saveProgress(training, { completed, activeIndex }) {
    const key = training?.storageKey;
    if (!key) {
      return;
    }
    const stored = await readTraining(key);
    if (!stored) {
      return;
    }
    await writeTraining(key, {
      ...stored,
      progress: { completed, activeIndex },
      progressUpdatedAt: new Date().toISOString(),
    });
  },

  // Keep the saved training and drop the newer capture
  async keepSavedTraining(training) {
    await deleteCapture(training.storageKey);
    return { ...training, pendingCapture: null };
  },

  // Replace the saved training with the newer capture; progress starts over
  resliceTraining(training) {
    return loadOnce({ key: training.storageKey, reslice: true });
  },

  async listTrainings() {
    const entries = await readAllTrainings();
    return entries.map(toSummary).sort(byLastUpdate);
  },

  deleteTraining(key) {
    return deleteTrainingAndCapture(key);
  },

  async getStorageUsage() {
    const bytes = await bytesInUse();
    return { bytes, label: formatBytes(bytes) };
  },

  describeTraining(training) {
    if (training.unsliced) {
      const minutes = training.segments?.[0]?.estimatedMinutes;
      const parts = [kindLabel(training.sourceKind, training.sourceUrl), "Full page"];
      if (minutes) {
        parts.push(`~${minutes} min read`);
      }
      return parts.join(" · ");
    }
    const count = training.segments?.length || 0;
    const parts = [kindLabel(training.sourceKind, training.sourceUrl), `${count} ${count === 1 ? "section" : "sections"}`];
    if (training.segmentMinutes) {
      parts.push(`~${training.segmentMinutes} min each`);
    }
    return parts.join(" · ");
  },

  getTrainingNotes(training) {
    return [skippedImagesNote(training.stats)].filter(Boolean);
  },

  // Live updates: the reader checks the original page for changes and takes
  // the new version in, keeping the reader's place (liveUpdate.js)
  liveUpdates: {
    // "granted", or "needed" when Chrome has not been asked for this site
    async access(training) {
      return (await hasAccess(training?.sourceUrl)) ? "granted" : "needed";
    },
    // Call from a click; resolves true when access was given
    requestAccess: (training) => requestAccess(training?.sourceUrl),
    siteName: (training) => siteName(training?.sourceUrl),
    // False for pages only checked when the reader asks
    background: (training) => checksInBackground(training?.sourceKind),
    check: checkForUpdate,
    apply: applyUpdate,
  },

  // Confluence pages are documentation with wide tables, so they get the
  // full width beside the sidebar.
  getLayout(training) {
    return { wide: training.sourceKind === "confluence" };
  },

  // The reader opens at ?key=<key>. Write it back once a training shows (this
  // drops reslice=1, so a reload does not re-slice), and clear it when the
  // learner goes back to the library.
  syncLocation(training) {
    const url = new URL(window.location.href);
    if (training?.storageKey) {
      if (syncedKey === training.storageKey && url.search === `?${new URLSearchParams({ key: syncedKey })}`) {
        return;
      }
      syncedKey = training.storageKey;
      url.search = new URLSearchParams({ key: syncedKey }).toString();
      window.history.replaceState({}, "", url.toString());
      return;
    }
    if (syncedKey) {
      syncedKey = null;
      url.search = "";
      window.history.replaceState({}, "", url.toString());
    }
  },
};

export default extensionTrainingSource;
