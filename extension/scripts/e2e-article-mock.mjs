// End-to-end check of the article capture on a site with no extractor of its
// own. Not run in CI, needs no network.
//
//   npm run build
//   npm run e2e:article
//
// Playwright answers https://example-article.test/learning/dns/dns-caching/
// with fixtures/article/learning-page.html (an article inside a cookie
// banner, header navigation, a sidebar, related links and a footer), answers
// its two images with a 1x1 PNG, and aborts every other request. No real
// site is loaded: bot-protected sites such as Cloudflare's learning centre
// block automated browsers, and the point of the extension is that it reads
// the page from the user's own tab.
//
// The click is driven from the service worker. Like e2e-github.mjs, the
// script loads a temporary copy of dist/ whose manifest adds host access to
// the fake site, because that click does not grant activeTab. The build in
// dist/ is not changed.
//
// It checks the stored training (kind "article", title, two or more
// segments, no page chrome, the table, the code block with its language
// class, the image inlined as a data: URL, the storage key), the reader's
// "Web article" line, and that the toolbar on a page Chrome will not let an
// extension script, or a tab the capture script cannot be injected into,
// opens the unsupported message instead.
//
// Environment: PLAYWRIGHT_MODULE, CHROMIUM_PATH and HEADED=1, as in
// e2e-smoke.mjs. SCREENSHOT_DIR=<dir> keeps article-reader.png.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SITE = "https://example-article.test";
const PAGE_URL = `${SITE}/learning/dns/dns-caching/`;
const PAGE_HTML = readFileSync(new URL("../fixtures/article/learning-page.html", import.meta.url), "utf8");
const TITLE = "What is DNS caching?";
const MIN_SEGMENTS = 2;
// A 1x1 PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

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
const workDir = mkdtempSync(join(tmpdir(), "sliced-learning-e2e-article-"));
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

const requests = [];
await context.route(/^https?:\/\//, (route) => {
  const url = route.request().url();
  requests.push(url);
  if (url === PAGE_URL) {
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: PAGE_HTML });
  }
  if (url.startsWith(`${SITE}/images/`)) {
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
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

const problems = [];
const result = { url: PAGE_URL };
try {
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", { timeout: 15000 }));

  const source = await context.newPage();
  await source.goto(PAGE_URL, { waitUntil: "load" });

  const reader = await waitForReader(() =>
    worker.evaluate(async (pageUrl) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      await globalThis.__handleActionClick(tab);
    }, PAGE_URL),
  );
  await reader.waitForSelector(".segment-item", { timeout: 30000 });
  result.readerTitle = await reader.title();
  result.description = await reader.locator(".segment-meta").first().innerText();
  if (process.env.SCREENSHOT_DIR) {
    await reader.waitForTimeout(800);
    await reader.screenshot({ path: join(process.env.SCREENSHOT_DIR, "article-reader.png") });
  }

  // A link to a section of the same page moves to the segment that holds
  // the section instead of opening the original page
  const pagesBefore = context.pages().length;
  await reader.locator('.segment-body a[href$="#clearing-caches"]').click();
  await reader.waitForSelector('.segment-body [id="clearing-caches"]', { timeout: 5000 }).catch(() => {});
  await reader.waitForTimeout(700);
  result.anchorLink = {
    segment: await reader.locator(".segment-counter").innerText(),
    headingTop: await reader
      .locator('.segment-body [id="clearing-caches"]')
      .evaluate((node) => Math.round(node.getBoundingClientRect().top))
      .catch(() => null),
    stayedInReader: isReader(reader) && context.pages().length === pagesBefore,
  };
  if (result.anchorLink.headingTop === null) problems.push("a same-page link did not move to the segment with its section");
  else if (result.anchorLink.headingTop < 0 || result.anchorLink.headingTop > 300) {
    problems.push(`a same-page link left its section at ${result.anchorLink.headingTop}px from the top`);
  }
  if (!result.anchorLink.stayedInReader) problems.push("a same-page link left the reader");

  // The live page is untouched by the capture
  result.liveBannerKept = await source.locator(".cookie-banner").count();
  if (result.liveBannerKept !== 1) problems.push("the capture changed the live page");

  const stored = await worker.evaluate(() => chrome.storage.local.get(null));
  const entry = Object.entries(stored).find(
    ([key, value]) => key.startsWith("training:") && value.payload.sourceUrl === PAGE_URL,
  );
  if (!entry) {
    throw new Error("no training stored for this page");
  }
  const [key, { payload, stats }] = entry;
  const html = payload.segments.map((segment) => segment.html || "").join("");
  Object.assign(result, {
    key,
    sourceKind: payload.sourceKind,
    title: payload.title,
    segments: payload.totalSegments,
    words: payload.totalWords,
    dataImages: (html.match(/<img[^>]+src="data:/g) || []).length,
    images: (html.match(/<img/g) || []).length,
    tables: (html.match(/<table/g) || []).length,
    stats,
  });

  if (payload.sourceKind !== "article") problems.push(`kind ${payload.sourceKind}, expected article`);
  if (payload.title !== TITLE) problems.push(`title "${payload.title}", expected "${TITLE}"`);
  if (result.readerTitle !== TITLE) problems.push(`tab title "${result.readerTitle}", expected "${TITLE}"`);
  if (!result.description.startsWith("Web article · ")) problems.push(`description lacks the kind: ${result.description}`);
  if (payload.totalSegments < MIN_SEGMENTS) problems.push(`${payload.totalSegments} segments, expected ${MIN_SEGMENTS}+`);
  if (key !== `training:${PAGE_URL}`) problems.push(`key ${key}, expected training:${PAGE_URL}`);
  if (/NOISE-|Accept all cookies|Start a free trial|All rights reserved/.test(html)) {
    problems.push("page chrome (banner, navigation, sidebar, related links or footer) left in the training");
  }
  if (!html.includes("DNS caching is the practice")) problems.push("the first paragraph is missing");
  if (!html.includes("plan record changes far enough ahead")) problems.push("the last paragraph is missing");
  if (result.tables !== 1) problems.push(`${result.tables} tables, expected 1`);
  if (!/<code[^>]*class="[^"]*language-bash/.test(html)) problems.push("the code block lost its language-bash class");
  if (result.dataImages < 1) problems.push(`${result.dataImages} data: images, expected 1+`);

  // "Read without slicing" (the right-click menu and the shortcut call the
  // same handler with fullPage) stores the whole page as one segment under
  // its own key, beside the sliced training, and the reader shows it without
  // section navigation
  // The tab's address points at a section, so the full page opens there
  await source.goto(`${PAGE_URL}#clearing-caches`);
  const fullReader = await waitForReader(() =>
    worker.evaluate(async (pageUrl) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      await globalThis.__handleActionClick(tab, { fullPage: true });
    }, PAGE_URL),
  );
  await fullReader.waitForSelector(".segment-body", { timeout: 30000 });
  await fullReader.waitForTimeout(1000);
  const sectionTop = () =>
    fullReader
      .locator('.segment-body [id="clearing-caches"]')
      .evaluate((node) => Math.round(node.getBoundingClientRect().top))
      .catch(() => null);
  result.fullPageAnchor = { openedAt: await sectionTop(), scrollY: await fullReader.evaluate(() => window.scrollY) };
  await fullReader.evaluate(() => window.scrollTo(0, 0));
  await fullReader.locator('.segment-body a[href$="#clearing-caches"]:not(.heading-anchor)').click();
  await fullReader.waitForTimeout(1000);
  result.fullPageAnchor.afterLink = await sectionTop();

  // Each heading with an anchor carries a link icon that points at the
  // section on the original page and brings the heading to the top
  const headingIcon = fullReader.locator('.segment-body [id="clearing-caches"] > a.heading-anchor');
  result.headingIcon = {
    count: await headingIcon.count(),
    href: await headingIcon.getAttribute("href").catch(() => null),
  };
  await fullReader.evaluate(() => window.scrollTo(0, 0));
  await fullReader.locator('.segment-body [id="clearing-caches"]').hover();
  await fullReader.waitForTimeout(400);
  result.headingIcon.opacityOnHover = await headingIcon.evaluate((node) => getComputedStyle(node).opacity).catch(() => null);
  if (process.env.SCREENSHOT_DIR) {
    await fullReader.screenshot({ path: join(process.env.SCREENSHOT_DIR, "article-heading-icon.png") });
  }
  await headingIcon.click().catch(() => {});
  await fullReader.waitForTimeout(1000);
  result.headingIcon.afterClick = await sectionTop();
  result.headingIcon.stayedInReader = isReader(fullReader);
  if (result.headingIcon.count !== 1) problems.push(`a heading with an anchor has ${result.headingIcon.count} link icons`);
  if (result.headingIcon.href !== `${PAGE_URL}#clearing-caches`) problems.push(`the heading icon links to ${result.headingIcon.href}`);
  if (result.headingIcon.opacityOnHover !== "1") problems.push(`the heading icon has opacity ${result.headingIcon.opacityOnHover} on hover`);
  if (!result.headingIcon.stayedInReader) problems.push("the heading icon left the reader");

  for (const [name, top] of Object.entries({ "opened at": result.fullPageAnchor.openedAt, "after its link": result.fullPageAnchor.afterLink, "after its heading icon": result.headingIcon.afterClick })) {
    if (top === null || top < 0 || top > 300) problems.push(`full page: the section is ${top}px from the top (${name})`);
  }
  if (!(result.fullPageAnchor.scrollY > 0)) problems.push("the full page did not open at the section in the address");
  const afterFull = await worker.evaluate(() => chrome.storage.local.get(null));
  const full = afterFull[`training:${PAGE_URL}#full`];
  const fullHtml = full?.payload.segments.map((segment) => segment.html || "").join("") || "";
  result.fullPage = {
    stored: Boolean(full),
    unsliced: full?.payload.unsliced,
    segments: full?.payload.segments.length,
    words: full?.payload.totalWords,
    description: await fullReader.locator(".segment-meta").first().innerText(),
    panelTitle: await fullReader.locator(".progress-header h2").innerText(),
    navigation: await fullReader.locator(".segment-footer, .segment-counter, .segment-item, .progress-bar").count(),
    tables: await fullReader.locator(".segment-body table").count(),
    slicedKept: Boolean(afterFull[`training:${PAGE_URL}`]),
    menu: await worker.evaluate(
      () =>
        new Promise((resolve) => {
          // update() fails with lastError when the item does not exist
          chrome.contextMenus.update("read-full-page", {}, () => resolve(!chrome.runtime.lastError));
        }),
    ),
    commands: (await worker.evaluate(() => chrome.commands.getAll())).map((command) => command.name),
  };
  if (!full) problems.push("read without slicing stored no training under <url>#full");
  if (full && (full.payload.unsliced !== true || full.payload.segments.length !== 1)) {
    problems.push(`full page: unsliced ${full.payload.unsliced}, ${full.payload.segments.length} segments, expected true and 1`);
  }
  if (full && full.payload.totalWords !== payload.totalWords) {
    problems.push(`full page has ${full.payload.totalWords} words, the sliced training ${payload.totalWords}`);
  }
  if (!fullHtml.includes("DNS caching is the practice") || !fullHtml.includes("plan record changes far enough ahead")) {
    problems.push("the full page is missing its first or last paragraph");
  }
  if (!/^Web article · Full page · ~\d+ min read$/.test(result.fullPage.description)) {
    problems.push(`full page description: ${result.fullPage.description}`);
  }
  if (result.fullPage.panelTitle !== "Full page") problems.push(`full page panel title: ${result.fullPage.panelTitle}`);
  if (result.fullPage.navigation !== 0) problems.push("the full page reader still shows section navigation or progress");
  if (result.fullPage.tables !== 1) problems.push(`full page reader shows ${result.fullPage.tables} tables, expected 1`);
  if (!result.fullPage.slicedKept) problems.push("read without slicing replaced the sliced training");
  if (!result.fullPage.menu) problems.push("the Read without slicing menu item was not created");
  if (!result.fullPage.commands.includes("read-full-page")) problems.push("the read-full-page command is not registered");
  if (process.env.SCREENSHOT_DIR) {
    await fullReader.waitForTimeout(800);
    await fullReader.screenshot({ path: join(process.env.SCREENSHOT_DIR, "article-full-page.png") });
  }

  // The library lists it apart from the sliced training
  await fullReader.goto(fullReader.url().split("?")[0]);
  await fullReader.waitForSelector(".library-item", { timeout: 15000 });
  result.fullPage.libraryRows = await fullReader.locator(".library-item").count();
  result.fullPage.libraryLine = await fullReader
    .locator(".library-item", { hasText: "Full page, not sliced" })
    .locator(".progress-stats")
    .innerText()
    .catch(() => "");
  if (result.fullPage.libraryRows !== 2) problems.push(`library shows ${result.fullPage.libraryRows} rows, expected 2`);
  if (!result.fullPage.libraryLine) problems.push("the library does not mark the full page row");
  if (process.env.SCREENSHOT_DIR) {
    await fullReader.screenshot({ path: join(process.env.SCREENSHOT_DIR, "article-library.png") });
  }
  await fullReader.close();

  await reader.close();
  await source.close();

  // A page Chrome will not let the extension script opens the unsupported
  // message, which names the pages it cannot read
  const restricted = await waitForReader(() =>
    worker.evaluate(() => globalThis.__handleActionClick({ id: 1, url: "chrome://extensions/" })),
  );
  await restricted.waitForSelector(".error-message", { timeout: 15000 });
  result.unsupportedMessage = await restricted.locator(".error-message").innerText();
  if (!/can't read this page/.test(result.unsupportedMessage) || !result.unsupportedMessage.includes("Chrome Web Store")) {
    problems.push(`unsupported message: ${result.unsupportedMessage}`);
  }
  if (/github\.com|Confluence/.test(result.unsupportedMessage)) {
    problems.push("the unsupported message still names GitHub or Confluence as the only sites");
  }
  await restricted.close();

  // An http(s) tab the capture script cannot be injected into (here, a tab
  // id that does not exist, so executeScript throws) opens the same message
  const refused = await waitForReader(() =>
    worker.evaluate(() => globalThis.__handleActionClick({ id: 987654321, url: "https://example-article.test/gone" })),
  );
  await refused.waitForSelector(".error-message", { timeout: 15000 });
  result.refusedMessageShown = /can't read this page/.test(await refused.locator(".error-message").innerText());
  if (!result.refusedMessageShown) problems.push("a refused injection did not open the unsupported message");
  const leftover = Object.keys(await worker.evaluate(() => chrome.storage.local.get(null))).filter((name) =>
    name.includes("/gone"),
  );
  if (leftover.length) problems.push(`a refused injection stored ${leftover.join(", ")}`);
  await refused.close();

  // A capture that starts and then fails (here storage refuses the write)
  // opens the reader with the reason instead of doing nothing
  const failing = await context.newPage();
  await failing.goto(PAGE_URL, { waitUntil: "load" });
  const failed = await waitForReader(() =>
    worker.evaluate(async (pageUrl) => {
      const area = chrome.storage.local;
      const realSet = area.set;
      area.set = () => Promise.reject(new Error("Simulated storage failure"));
      try {
        const [tab] = await chrome.tabs.query({ url: pageUrl });
        await globalThis.__handleActionClick(tab);
      } finally {
        area.set = realSet;
      }
    }, PAGE_URL),
  );
  await failed.waitForSelector(".error-message", { timeout: 15000 });
  result.failedMessage = await failed.locator(".error-message").innerText();
  if (
    !result.failedMessage.includes("could not capture this page") ||
    !result.failedMessage.includes("Simulated storage failure")
  ) {
    problems.push(`capture failure message: ${result.failedMessage}`);
  }
  await failed.close();
  await failing.close();
} catch (error) {
  problems.push(String(error?.message || error));
} finally {
  await context.close();
  rmSync(workDir, { recursive: true, force: true });
}

result.otherRequestsAborted = requests.filter((url) => url !== PAGE_URL && !url.startsWith(`${SITE}/images/`)).length;
console.log(JSON.stringify(result, null, 2));
if (problems.length) {
  console.error(`Article mock e2e failed:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("Article mock e2e passed");
}
