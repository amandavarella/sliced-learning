// Which pages the toolbar button can capture, and which hosts have their own
// extractor.
//
// Any http or https page can be captured: GitHub and Confluence Cloud get
// their own extractors, and every other site goes through the Readability
// article extractor (extractors/article.js). This reverses the earlier rule
// that public articles stay with the web app (see the 2026-11-30 entry in
// docs/chrome-extension-plan.md): the server cannot fetch pages behind bot
// challenges or logins, and the extension reads the page from your own tab.
//
// Chrome does not let extensions script its own pages (chrome://, about:,
// other extensions), local files without an opt-in, or the Chrome Web Store,
// so those still open the "unsupported" reader. A page is read on a toolbar
// click, through activeTab; the manifest grants no host permission for the
// sites themselves. Access to a site is only added when the reader's "Keep
// up to date" button asks for it (liveUpdate.js).
//
// Confluence Cloud sites live on <site>.atlassian.net. Any site is accepted
// (phase 6 generalised this from envato.atlassian.net so the mock e2e can use
// mock.atlassian.net).
export const GITHUB_HOST = "github.com";

// Chrome refuses to inject scripts into the Web Store, old and new
const WEB_STORE_PAGES = [
  { host: "chromewebstore.google.com", path: "/" },
  { host: "chrome.google.com", path: "/webstore" },
];

export const isGitHubHost = (hostname) => hostname === GITHUB_HOST;

export const isConfluenceHost = (hostname) =>
  typeof hostname === "string" && /^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i.test(hostname);

const isWebStore = (url) =>
  WEB_STORE_PAGES.some(({ host, path }) => url.hostname === host && url.pathname.startsWith(path));

export const isCapturableUrl = (value) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  return (url.protocol === "https:" || url.protocol === "http:") && !isWebStore(url);
};
