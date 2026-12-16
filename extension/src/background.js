// Service worker. Handles the toolbar click: checks the page can be captured,
// injects capture.js, stores the capture and opens the reader. Slicing does
// not happen here because a service worker has no DOMParser; the reader page
// slices the capture when it opens.
import { isCapturableUrl } from "./sites.js";
import { fullPageKey, normaliseUrl } from "./urlKey.js";
import { writeCapture } from "./storage.js";
import { FETCH_IMAGE_MESSAGE, fetchImageInWorker } from "./imageFetch.js";

const READER_PATH = "reader.html";

const readerUrl = (params) => {
  const search = new URLSearchParams(params).toString();
  return chrome.runtime.getURL(`${READER_PATH}?${search}`);
};

// Reuse a reader tab that already shows this URL instead of stacking copies.
// The tab is reloaded so it reads the capture just stored and can offer to
// re-slice it; progress is saved on every move, so nothing is lost.
const openOrFocusReader = async (url) => {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["TAB"],
    documentUrls: [url],
  });
  const existing = contexts.find((context) => context.tabId >= 0);
  if (existing) {
    const tab = await chrome.tabs.update(existing.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.reload(tab.id);
    return tab;
  }
  return chrome.tabs.create({ url });
};

// Thrown when Chrome refuses to run the capture script in the tab, for
// example on a host an enterprise policy blocks or a page sites.js does not
// know is restricted. The click then opens the unsupported reader.
class CannotScriptPageError extends Error {}

const capture = async (tabId) => {
  const target = { tabId };
  try {
    await chrome.scripting.executeScript({ target, files: ["capture.js"] });
  } catch (error) {
    throw new CannotScriptPageError(String(error?.message || error));
  }
  const [injection] = await chrome.scripting.executeScript({
    target,
    // The capture is async (image inlining); executeScript waits for the
    // promise a func returns and hands back its resolved value
    func: async () => globalThis.__slicedLearningCapture(),
  });
  if (!injection?.result?.html) {
    throw new Error("The page returned no content to capture.");
  }
  return injection.result;
};

// Why a capture failed, for the reader's message. Kept short: it travels in
// the reader URL.
// The section the tab's address points at ("#installation"), so a page read
// without slicing opens there
const anchorOf = (url) => {
  try {
    return decodeURIComponent(new URL(url).hash.slice(1));
  } catch {
    return "";
  }
};

const failureReason = (error) => String(error?.message || error || "Unknown error").slice(0, 300);

// `fullPage` is the "Read without slicing" route: the same capture, stored
// under its own key and shown by the reader as one piece.
export const handleActionClick = async (tab, { fullPage = false } = {}) => {
  const unsupported = () => openOrFocusReader(readerUrl({ unsupported: "1" }));
  if (!tab?.id || !isCapturableUrl(tab.url)) {
    return unsupported();
  }

  try {
    const pageKey = normaliseUrl(tab.url);
    const key = fullPage ? fullPageKey(pageKey) : pageKey;
    const result = await capture(tab.id);
    // Stored even when a training already exists: the reader then asks whether
    // to continue the saved training or re-slice from this capture
    await writeCapture(key, {
      ...result, sourceUrl: result.sourceUrl || tab.url,
      fullPage,
      anchor: anchorOf(tab.url),
    });
    return await openOrFocusReader(readerUrl({ key }));
  } catch (error) {
    if (error instanceof CannotScriptPageError) {
      console.warn("Sliced Learning cannot read this page:", error.message);
      return unsupported();
    }
    // Any other failure (the capture script threw, the page returned nothing,
    // the tab went away, storage refused the write) opens the reader with the
    // reason. Without this the click would appear to do nothing.
    console.error("Sliced Learning could not capture this page", error);
    return openOrFocusReader(readerUrl({ failed: "1", reason: failureReason(error) }));
  }
};

chrome.action.onClicked.addListener((tab) => {
  handleActionClick(tab).catch((error) => {
    console.error("Sliced Learning could not open the reader", error);
  });
});

// "Read without slicing". Chrome gives extensions no place inside the address
// bar, so the entry points are the toolbar button's right-click menu, the
// page's right-click menu and a keyboard shortcut. Each of them grants
// activeTab for the tab, as the toolbar click does.
const READ_FULL_PAGE = "read-full-page";

const readFullPage = (tab) => {
  handleActionClick(tab, { fullPage: true }).catch((error) => {
    console.error("Sliced Learning could not open the reader", error);
  });
};

// Menu items persist across service worker restarts, so they are created on
// install and update only
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: READ_FULL_PAGE,
      title: "Read without slicing",
      contexts: ["action", "page"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === READ_FULL_PAGE) {
    readFullPage(tab);
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === READ_FULL_PAGE) {
    readFullPage(tab);
  }
});

// Image fetches the capture script could not make from the page (see
// imageFetch.js). Only messages from this extension's own scripts arrive here.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== FETCH_IMAGE_MESSAGE || sender.id !== chrome.runtime.id) {
    return false;
  }
  fetchImageInWorker(message).then(sendResponse);
  return true;
});

// Exposed so the smoke test can drive a click from the service worker
globalThis.__handleActionClick = handleActionClick;
