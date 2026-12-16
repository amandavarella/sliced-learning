// End-to-end check of live updates: the original page changes while its
// training is open in the reader, and the reader takes the new version in
// and keeps the reader's place. Not run in CI, needs no network.
//
//   npm run build
//   npm run e2e:live
//
// Playwright answers https://github.com/acme/docs/blob/main/README.md with a
// made-up Markdown file page, in the versions below, and aborts every other
// request. Like the other e2e scripts it loads a temporary copy of dist/
// whose manifest adds host access to the site, because the click is driven
// from the service worker and grants no activeTab. That access is also what
// "Keep up to date" asks Chrome for in real use, so the checks run as they
// would after that click.
//
// It checks, in this order:
//   1. sliced training: after the page changed and the reader comes back to
//      the tab, the new text is in, the paragraph being read is at the same
//      height, the finished segment is still finished, and "Show" goes to
//      the first change
//   2. full page: the "Check for changes now" button does the same
//   2b. a change the site serves a while after the reader came back is
//      still taken in, by one of the further looks
//   3. a change found while the tab stays in view waits behind "Update"
//      (this step waits for the one-minute timer)
//   4. a sign-in redirect is reported and leaves the training alone
//   5. a site without access shows "Keep up to date" instead, and the button
//      asks Chrome for that site only
//
// Environment: PLAYWRIGHT_MODULE, CHROMIUM_PATH and HEADED=1, as in
// e2e-smoke.mjs. SCREENSHOT_DIR=<dir> keeps live-update-*.png.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = "https://github.com";
const PAGE_URL = `${SITE}/acme/docs/blob/main/README.md`;
const OTHER_URL = "https://no-access.test/guide";
const TOLERANCE_PX = 4;

const FILLER =
  "The service keeps a small queue in memory and writes each batch to disk before it answers, so a restart loses nothing that was acknowledged. Operators can watch the queue depth on the dashboard and raise the batch size when the disk falls behind.";

const section = (number, paragraphs) =>
  `<div class="markdown-heading"><h2 class="heading-element">Section ${number}</h2>` +
  `<a id="user-content-section-${number}" class="anchor" href="#section-${number}"></a></div>` +
  paragraphs.map((text) => `<p>${text}</p>`).join("");

const paragraph = (number, index) => `Paragraph ${number}.${index}. ${FILLER}`;

// edits: { insertAfterHeading: { <section>: text }, rewrite: { "<section>.<index>": text } }
const pageHtml = ({ insertAfterHeading = {}, rewrite = {} } = {}) => {
  const sections = [];
  for (let number = 1; number <= 12; number += 1) {
    const paragraphs = [1, 2, 3].map((index) => rewrite[`${number}.${index}`] || paragraph(number, index));
    if (insertAfterHeading[number]) {
      paragraphs.unshift(insertAfterHeading[number]);
    }
    sections.push(section(number, paragraphs));
  }
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>docs/README.md at main · acme/docs</title></head><body>` +
    `<h1 id="file-name-id-wide">README.md</h1>` +
    `<article class="markdown-body entry-content"><div class="markdown-heading"><h1 class="heading-element">Queue service</h1></div>` +
    `<p>How the queue service stores and replays messages.</p>${sections.join("")}</article></body></html>`
  );
};

const INSERTED = "Inserted paragraph. Retries now back off for up to a minute before the message is parked.";
const REWRITTEN = "Paragraph 9.2, rewritten. The batch size is now set per tenant.";
const SECOND_INSERT = "Second inserted paragraph. The dashboard shows the parked messages as well.";
const LATE_EDIT = "Paragraph 5.1, rewritten a moment after the reader came back.";
const THIRD_EDIT = "Paragraph 2.1, rewritten while the tab stayed in view.";

const VERSIONS = {
  v1: pageHtml(),
  v2: pageHtml({ insertAfterHeading: { 1: INSERTED }, rewrite: { "9.2": REWRITTEN } }),
  v3: pageHtml({ insertAfterHeading: { 1: INSERTED, 3: SECOND_INSERT }, rewrite: { "9.2": REWRITTEN } }),
  v3b: pageHtml({
    insertAfterHeading: { 1: INSERTED, 3: SECOND_INSERT },
    rewrite: { "9.2": REWRITTEN, "5.1": LATE_EDIT },
  }),
  v4: pageHtml({
    insertAfterHeading: { 1: INSERTED, 3: SECOND_INSERT },
    rewrite: { "9.2": REWRITTEN, "5.1": LATE_EDIT, "2.1": THIRD_EDIT },
  }),
};

const loadPlaywright = async () => {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright", "@playwright/test"].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const specifier = candidate.startsWith("/") ? pathToFileURL(candidate).href : candidate;
      const module = await import(specifier);
      return module.chromium || module.default?.chromium;
    } catch {
      // try the next one
    }
  }
  throw new Error("Playwright not found. Install it or set PLAYWRIGHT_MODULE.");
};

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const workDir = mkdtempSync(join(tmpdir(), "sliced-learning-e2e-live-"));
const extensionDir = join(workDir, "extension");
const profileDir = join(workDir, "profile");

cpSync(dist, extensionDir, { recursive: true });
const manifestPath = join(extensionDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.host_permissions = [...(manifest.host_permissions || []), `${SITE}/*`];
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

const chromium = await loadPlaywright();
const context = await chromium.launchPersistentContext(profileDir, {
  headless: process.env.HEADED !== "1",
  executablePath: process.env.CHROMIUM_PATH || undefined,
  viewport: { width: 1280, height: 900 },
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
});

// What the site answers with: one of VERSIONS, or "signin" for a redirect
let served = "v1";
let pageRequests = 0;
await context.route(/^https?:\/\//, (route) => {
  const url = route.request().url();
  if (url === PAGE_URL) {
    pageRequests += 1;
    if (served === "signin") {
      return route.fulfill({ status: 302, headers: { location: `${SITE}/login?return_to=x` } });
    }
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: VERSIONS[served] });
  }
  if (url.startsWith(`${SITE}/login`)) {
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<html><body><p>Sign in to GitHub</p></body></html>" });
  }
  return route.abort();
});

const isReader = (page) => Boolean(page?.url().startsWith("chrome-extension://"));

const waitForReader = async (open) => {
  const known = new Set(context.pages());
  await open();
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const page = context.pages().find((candidate) => !known.has(candidate) && isReader(candidate));
    if (page) {
      return page;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The reader tab did not open");
};

// Top edge of the paragraph that starts with `prefix`, or null
const topOf = (page, prefix) =>
  page.evaluate((start) => {
    const node = Array.from(document.querySelectorAll(".segment-body p")).find((p) => p.textContent.startsWith(start));
    return node ? Math.round(node.getBoundingClientRect().top) : null;
  }, prefix);

// Scrolls so that paragraph sits `top` px from the top of the window
const placeAt = async (page, prefix, top) => {
  await page.evaluate(
    ({ start, wanted }) => {
      const node = Array.from(document.querySelectorAll(".segment-body p")).find((p) => p.textContent.startsWith(start));
      window.scrollBy(0, node.getBoundingClientRect().top - wanted);
    },
    { start: prefix, wanted: top },
  );
  return topOf(page, prefix);
};

const status = (page) => page.locator(".live-updates-status").innerText().catch(() => "");
const waitForStatus = (page, pattern, timeout = 20000) =>
  page.waitForFunction(
    (source) => new RegExp(source).test(document.querySelector(".live-updates-status")?.textContent || ""),
    pattern.source,
    { timeout },
  );
const shot = async (page, name) => {
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `live-update-${name}.png`) });
  }
};

const problems = [];
const result = {};
const near = (label, actual, expected) => {
  if (actual === null || Math.abs(actual - expected) > TOLERANCE_PX) {
    problems.push(`${label}: at ${actual}px, expected ${expected}px`);
  }
};

try {
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", { timeout: 15000 }));
  // Right after launch the worker can answer before the extension APIs are
  // in place ("chrome is not defined"), so wait for them
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await worker.evaluate(() => typeof chrome !== "undefined" && Boolean(chrome.storage)).catch(() => false)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const stored = async (key) => (await worker.evaluate(() => chrome.storage.local.get(null)))[`training:${key}`];
  const storedText = async (key) => ((await stored(key))?.payload.segments || []).map((segment) => segment.html).join("");
  const click = (fullPage) =>
    worker.evaluate(
      async ({ pageUrl, full }) => {
        const [tab] = await chrome.tabs.query({ url: pageUrl });
        await globalThis.__handleActionClick(tab, { fullPage: full });
      },
      { pageUrl: PAGE_URL, full: fullPage },
    );

  const source = await context.newPage();
  await source.goto(PAGE_URL, { waitUntil: "load" });

  // 1. Sliced training, change taken in on the way back to the tab
  const reader = await waitForReader(() => click(false));
  await reader.waitForSelector(".segment-item", { timeout: 30000 });
  await waitForStatus(reader, /Up to date/);
  const before = await stored(PAGE_URL);
  result.sliced = {
    segments: before.payload.segments.length,
    firstStatus: await status(reader),
    signatureStored: Boolean(before.liveSignature),
  };
  if (result.sliced.segments < 3) problems.push(`the mock page gave ${result.sliced.segments} segments, the test needs 3 or more`);
  if (!result.sliced.signatureStored) problems.push("the first check stored no signature");
  if (await reader.locator(".update-banner").count()) problems.push("an unchanged page was reported as updated");

  await reader.locator(".segment-footer .primary-button").click();
  await reader.waitForFunction(() => /Segment 2 /.test(document.querySelector(".segment-counter")?.textContent || ""));
  await reader.waitForTimeout(800);
  const readingPrefix = await reader.evaluate(() => document.querySelectorAll(".segment-body p")[3].textContent.slice(0, 14));
  result.sliced.reading = readingPrefix;
  result.sliced.topBefore = await placeAt(reader, readingPrefix, 140);

  served = "v2";
  // The reader looks again when it comes back to the tab, at most once in
  // five seconds
  await reader.waitForTimeout(5200);
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.waitForSelector(".update-banner", { timeout: 20000 });
  await reader.waitForTimeout(900);
  result.sliced.topAfter = await topOf(reader, readingPrefix);
  result.sliced.banner = await reader.locator(".update-banner .capture-banner-text").innerText();
  result.sliced.counter = await reader.locator(".segment-counter").innerText();
  result.sliced.firstDone = await reader.locator(".segment-item").first().evaluate((node) => node.classList.contains("completed"));
  result.sliced.doneCount = await reader.locator(".segment-item.completed").count();
  const afterText = await storedText(PAGE_URL);
  result.sliced.storedNew = afterText.includes("Inserted paragraph") && afterText.includes("Paragraph 9.2, rewritten");
  near("sliced: the paragraph being read", result.sliced.topAfter, result.sliced.topBefore);
  if (!result.sliced.storedNew) problems.push("sliced: the stored training does not hold the new text");
  if (!/2 parts are new or changed/.test(result.sliced.banner)) problems.push(`sliced: banner says "${result.sliced.banner}"`);
  if (!result.sliced.firstDone || result.sliced.doneCount !== 1) {
    problems.push(`sliced: finished segments after the update: first ${result.sliced.firstDone}, count ${result.sliced.doneCount}`);
  }
  await shot(reader, "sliced");

  await reader.locator(".update-banner button", { hasText: "Show" }).click();
  await reader.waitForSelector(".segment-body .is-updated", { timeout: 10000 });
  await reader.waitForTimeout(500);
  result.sliced.shown = {
    counter: await reader.locator(".segment-counter").innerText(),
    marked: await reader.locator(".segment-body .is-updated").first().innerText(),
    markedTop: await reader.locator(".segment-body .is-updated").first().evaluate((node) => Math.round(node.getBoundingClientRect().top)),
  };
  if (!result.sliced.shown.marked.startsWith("Inserted paragraph")) problems.push(`Show marked "${result.sliced.shown.marked.slice(0, 40)}"`);
  if (!/^Segment 1 /.test(result.sliced.shown.counter)) problems.push(`Show went to ${result.sliced.shown.counter}`);
  if (result.sliced.shown.markedTop < 0 || result.sliced.shown.markedTop > 900) problems.push("Show left the change out of view");
  await shot(reader, "shown");
  await reader.close();

  // 2. Full page, change taken in by the reader's own button
  const full = await waitForReader(() => click(true));
  await full.waitForSelector(".segment-body", { timeout: 30000 });
  await waitForStatus(full, /Up to date/);
  result.full = { topBefore: await placeAt(full, "Paragraph 7.2", 200), scrollBefore: await full.evaluate(() => window.scrollY) };
  served = "v3";
  await full.locator(".live-updates-check").click();
  await full.waitForSelector(".update-banner", { timeout: 20000 });
  await full.waitForTimeout(900);
  result.full.topAfter = await topOf(full, "Paragraph 7.2");
  result.full.scrollAfter = await full.evaluate(() => window.scrollY);
  result.full.storedNew = (await storedText(`${PAGE_URL}#full`)).includes("Second inserted paragraph");
  near("full page: the paragraph being read", result.full.topAfter, result.full.topBefore);
  if (!(result.full.scrollAfter > result.full.scrollBefore)) problems.push("full page: text was added above, but the page did not scroll down with it");
  if (!result.full.storedNew) problems.push("full page: the stored copy does not hold the new text");
  await shot(full, "full");

  // 2b. The site serves the pushed change a while after the reader came
  // back, after the second look too: a later look still takes it in by itself
  await full.locator(".update-banner button", { hasText: "Dismiss" }).dispatchEvent("click");
  result.late = { topBefore: await placeAt(full, "Paragraph 7.2", 200) };
  await full.waitForTimeout(5200);
  await full.evaluate(() => window.dispatchEvent(new Event("focus")));
  // Past the look at the return and the one eight seconds after it
  await full.waitForTimeout(11000);
  result.late.afterFirstLook = await full.locator(".update-banner").count();
  served = "v3b";
  result.late.updated = await full.waitForSelector(".update-banner", { timeout: 25000 }).then(() => true, () => false);
  await full.waitForTimeout(900);
  result.late.topAfter = await topOf(full, "Paragraph 7.2");
  result.late.stored = (await storedText(`${PAGE_URL}#full`)).includes("a moment after the reader came back");
  if (result.late.afterFirstLook) problems.push("late change: an update was reported before the page changed");
  if (!result.late.updated || !result.late.stored) problems.push("a change served a moment after coming back was not taken in");
  near("late change: the paragraph being read", result.late.topAfter, result.late.topBefore);

  // 3. A change found while the tab stays in view waits behind "Update"
  await full.locator(".update-banner button", { hasText: "Dismiss" }).dispatchEvent("click");
  result.waiting = { topBefore: await placeAt(full, "Paragraph 7.2", 200) };
  served = "v4";
  await waitForStatus(full, /The page has changed/, 80000);
  result.waiting.appliedEarly = (await storedText(`${PAGE_URL}#full`)).includes("rewritten while the tab stayed in view");
  result.waiting.bannerEarly = await full.locator(".update-banner").count();
  if (result.waiting.appliedEarly || result.waiting.bannerEarly) problems.push("a change found in view was applied without asking");
  await shot(full, "waiting");
  await full.locator(".live-updates-action").click();
  await full.waitForSelector(".update-banner", { timeout: 20000 });
  await full.waitForTimeout(900);
  result.waiting.topAfter = await topOf(full, "Paragraph 7.2");
  result.waiting.applied = (await storedText(`${PAGE_URL}#full`)).includes("rewritten while the tab stayed in view");
  near("after Update: the paragraph being read", result.waiting.topAfter, result.waiting.topBefore);
  if (!result.waiting.applied) problems.push("Update did not apply the waiting change");

  // 4. A sign-in redirect is reported and changes nothing
  served = "signin";
  const textBefore = await storedText(`${PAGE_URL}#full`);
  await full.locator(".live-updates-check").click();
  await waitForStatus(full, /Could not check/);
  result.signin = {
    status: await status(full),
    reason: await full.locator(".live-updates-status").getAttribute("title"),
    unchanged: (await storedText(`${PAGE_URL}#full`)) === textBefore,
  };
  if (!result.signin.unchanged) problems.push("a sign-in page replaced the saved copy");
  if (!/sign in/i.test(result.signin.reason || "")) problems.push(`sign-in failure reason: ${result.signin.reason}`);
  served = "v4";
  await full.close();

  // 5. A site the extension has no access to offers "Keep up to date"
  await worker.evaluate(
    async ({ from, to }) => {
      const all = await chrome.storage.local.get(`training:${from}`);
      const training = structuredClone(all[`training:${from}`]);
      training.payload.sourceUrl = to;
      delete training.liveSignature;
      await chrome.storage.local.set({ [`training:${to}`]: training });
    },
    { from: PAGE_URL, to: OTHER_URL },
  );
  const requestsBefore = pageRequests;
  const other = await context.newPage();
  await other.goto(`chrome-extension://${new URL(worker.url()).host}/reader.html?key=${encodeURIComponent(OTHER_URL)}`);
  await other.waitForSelector(".live-updates-enable", { timeout: 15000 });
  await other.waitForTimeout(1000);
  result.noAccess = {
    button: await other.locator(".live-updates-enable").innerText(),
    help: await other.locator(".live-updates-help").innerText(),
    fetched: pageRequests - requestsBefore,
  };
  // The button asks Chrome for that one site, from inside the click. Chrome's
  // own dialog cannot be answered from here, so the request stays open; what
  // is checked is that Chrome took it (no "user gesture" refusal) and what it
  // was asked for.
  await other.evaluate(() => {
    const ask = chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request = (query) => {
      window.__asked = query;
      const answer = ask(query);
      answer.then(
        (granted) => (window.__answer = granted),
        (error) => (window.__refused = String(error?.message || error)),
      );
      return answer;
    };
  });
  await other.locator(".live-updates-enable").click();
  await other.waitForTimeout(1500);
  result.noAccess.asked = await other.evaluate(() => ({
    query: window.__asked || null,
    refused: window.__refused || null,
    answer: window.__answer ?? null,
  }));
  result.noAccess.fetched = pageRequests - requestsBefore;
  if (JSON.stringify(result.noAccess.asked.query) !== JSON.stringify({ origins: ["https://no-access.test/*"] })) {
    problems.push(`Keep up to date asked Chrome for ${JSON.stringify(result.noAccess.asked.query)}`);
  }
  if (result.noAccess.asked.refused) problems.push(`Chrome refused the access request: ${result.noAccess.asked.refused}`);
  if (!result.noAccess.help.includes("no-access.test")) problems.push(`no-access help text: ${result.noAccess.help}`);
  if (result.noAccess.fetched !== 0) problems.push("a site without access was fetched");
  await shot(other, "no-access");
  await other.close();
  await source.close();
} finally {
  await context.close();
  rmSync(workDir, { recursive: true, force: true });
}

console.log(JSON.stringify(result, null, 2));
if (problems.length) {
  console.error("\nLive update e2e failed:");
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
  process.exit(1);
}
console.log("Live update e2e passed");
