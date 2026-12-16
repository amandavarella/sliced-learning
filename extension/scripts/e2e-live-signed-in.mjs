// End-to-end check that live updates work on a page behind a login. Not run
// in CI, needs no network.
//
//   npm run build
//   npm run e2e:live-login
//
// The other e2e scripts answer requests through Playwright's interception,
// which leaves SameSite cookies out of what it reports for a fetch from an
// extension page. This one starts a real local site instead, so the browser's
// own cookie rules decide. The site only shows its page to a browser holding
// the session cookie (SameSite=Lax, HttpOnly, as GitHub's is) and sends
// everyone else to a sign-in page.
//
// It checks that the reader's check reaches the site with the cookie, that a
// change to the page is taken in with the reader's place kept, and that after
// signing out the check is reported as failed and the saved copy is left
// alone.
//
// The temporary copy of dist/ gets host access to the local site, which is
// what "Keep up to date" asks Chrome for in real use.
//
// Environment: PLAYWRIGHT_MODULE, CHROMIUM_PATH and HEADED=1, as in
// e2e-smoke.mjs.
import { createServer } from "node:http";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SESSION = "session=signed-in";
const FILLER =
  "The team keeps the runbook next to the code so that a change to the service and a change to its instructions are reviewed together, and nobody has to remember to update a wiki afterwards.";
const paragraphs = (extra) =>
  Array.from({ length: 14 }, (_, index) => `<p>Step ${index + 1}. ${FILLER}</p>`)
    .concat(extra ? [`<p>${extra}</p>`] : [])
    .join("");
const ADDED = "Added after the review. Page the on-call engineer before restarting the primary.";
const docPage = (extra) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Runbook</title></head><body><main><article><h1>Runbook</h1>` +
  `${extra ? `<p>${extra}</p>` : ""}${paragraphs()}</article></main></body></html>`;

let version = 1;
const seen = [];
const server = createServer((req, res) => {
  const cookie = req.headers.cookie || "";
  const signedIn = cookie.includes(SESSION);
  seen.push({ path: req.url, signedIn, site: req.headers["sec-fetch-site"] || "" });
  if (req.url === "/login") {
    res.writeHead(302, { "set-cookie": `${SESSION}; Path=/; SameSite=Lax; HttpOnly`, location: "/doc" });
    return res.end();
  }
  if (req.url === "/doc") {
    if (!signedIn) {
      res.writeHead(302, { location: "/signin" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(docPage(version === 2 ? ADDED : ""));
  }
  if (req.url === "/signin") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<html><body><h1>Sign in</h1><p>Enter your password.</p></body></html>");
  }
  res.writeHead(404);
  return res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const SITE = `http://127.0.0.1:${server.address().port}`;
const PAGE_URL = `${SITE}/doc`;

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
const workDir = mkdtempSync(join(tmpdir(), "sliced-learning-e2e-login-"));
const extensionDir = join(workDir, "extension");
cpSync(dist, extensionDir, { recursive: true });
const manifestPath = join(extensionDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.host_permissions = [...(manifest.host_permissions || []), `${SITE}/*`];
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

const chromium = await loadPlaywright();
const context = await chromium.launchPersistentContext(join(workDir, "profile"), {
  headless: process.env.HEADED !== "1",
  executablePath: process.env.CHROMIUM_PATH || undefined,
  viewport: { width: 1280, height: 900 },
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
});

const problems = [];
const result = { site: SITE };
const waitForStatus = (page, pattern) =>
  page.waitForFunction(
    (source) => new RegExp(source).test(document.querySelector(".live-updates-status")?.textContent || ""),
    pattern.source,
    { timeout: 20000 },
  );
const topOf = (page, prefix) =>
  page.evaluate((start) => {
    const node = Array.from(document.querySelectorAll(".segment-body p")).find((p) => p.textContent.startsWith(start));
    return node ? Math.round(node.getBoundingClientRect().top) : null;
  }, prefix);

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
  const storedText = async () => {
    const all = await worker.evaluate(() => chrome.storage.local.get(null));
    return (all[`training:${PAGE_URL}#full`]?.payload.segments || []).map((segment) => segment.html).join("");
  };

  const source = await context.newPage();
  await source.goto(`${SITE}/login`, { waitUntil: "load" });
  if (source.url() !== PAGE_URL) problems.push(`signing in ended at ${source.url()}`);

  const known = new Set(context.pages());
  await worker.evaluate(async (pageUrl) => {
    const [tab] = await chrome.tabs.query({ url: pageUrl });
    await globalThis.__handleActionClick(tab, { fullPage: true });
  }, PAGE_URL);
  let reader = null;
  for (let attempt = 0; attempt < 300 && !reader; attempt += 1) {
    reader = context.pages().find((page) => !known.has(page) && page.url().startsWith("chrome-extension://")) || null;
    if (!reader) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!reader) throw new Error("The reader tab did not open");
  await reader.waitForSelector(".live-updates-check", { timeout: 30000 });

  // Signed in, unchanged page
  let from = seen.length;
  await reader.locator(".live-updates-check").click();
  await waitForStatus(reader, /Up to date/);
  result.signedIn = { status: await reader.locator(".live-updates-status").innerText(), requests: seen.slice(from) };
  if (!result.signedIn.requests.length || !result.signedIn.requests.every((request) => request.signedIn && request.path === "/doc")) {
    problems.push("the check did not reach the page with the session cookie");
  }

  // Signed in, changed page: taken in, place kept
  await reader.evaluate(() => {
    const node = Array.from(document.querySelectorAll(".segment-body p")).find((p) => p.textContent.startsWith("Step 9."));
    window.scrollBy(0, node.getBoundingClientRect().top - 180);
  });
  // Let the reader's opening animation finish, so the measure is of a page
  // at rest
  await reader.waitForTimeout(800);
  const topBefore = await topOf(reader, "Step 9.");
  version = 2;
  // dispatchEvent, not click(): Playwright's click may scroll the page first
  // to bring the button fully into view, which would move the paragraph
  // before the update does anything
  await reader.locator(".live-updates-check").dispatchEvent("click");
  await reader.waitForSelector(".update-banner", { timeout: 20000 });
  await reader.waitForTimeout(900);
  result.changed = { topBefore, topAfter: await topOf(reader, "Step 9."), stored: (await storedText()).includes("Added after the review") };
  if (!result.changed.stored) problems.push("the changed page was not stored");
  if (result.changed.topAfter === null || Math.abs(result.changed.topAfter - topBefore) > 4) {
    problems.push(`the paragraph being read moved from ${topBefore}px to ${result.changed.topAfter}px`);
  }

  // Signed out: reported, nothing replaced
  await context.clearCookies();
  const before = await storedText();
  from = seen.length;
  await reader.locator(".live-updates-check").click();
  await waitForStatus(reader, /Could not check/);
  result.signedOut = {
    status: await reader.locator(".live-updates-status").innerText(),
    reason: await reader.locator(".live-updates-status").getAttribute("title"),
    requests: seen.slice(from),
    unchanged: (await storedText()) === before,
  };
  if (!result.signedOut.unchanged) problems.push("the sign-in page replaced the saved copy");
  if (!/sign in/i.test(result.signedOut.reason || "")) problems.push(`signed-out reason: ${result.signedOut.reason}`);
  if (result.signedOut.requests.some((request) => request.signedIn)) problems.push("a cookie was sent after signing out");
} finally {
  await context.close();
  server.close();
  rmSync(workDir, { recursive: true, force: true });
}

console.log(JSON.stringify(result, null, 2));
if (problems.length) {
  console.error("\nLive update login e2e failed:");
  for (const problem of problems) {
    console.error(`- ${problem}`);
  }
  process.exit(1);
}
console.log("Live update login e2e passed");
