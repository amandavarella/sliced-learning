// Tests for the live update check: the page fingerprint and the fetch that
// reads the page again
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import {
  accessPattern,
  checksInBackground,
  fetchLatest,
  hasAccess,
  requestAccess,
  UpdateCheckError,
} from "./liveUpdate.js";
import { pageSignature } from "./pageSignature.js";

const { DOMParser } = new JSDOM("").window;
const element = (html) => new JSDOM(`<body><div>${html}</div></body>`).window.document.body.firstElementChild;

const BLOB_URL = "https://github.com/acme/docs/blob/main/README.md";
const blobPage = (body) =>
  `<html><head><title>docs/README.md</title></head><body><h1 id="file-name-id-wide">README.md</h1>` +
  `<article class="markdown-body entry-content">${body}</article></body></html>`;

const respond = (html, { url = BLOB_URL, status = 200 } = {}) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  text: async () => html,
});

test("the signature ignores how the page was rendered", () => {
  const first = pageSignature(element('<h2 id="a" class="x">Title</h2><p>Some   text</p><img src="https://img.test/a.png?token=1">'));
  const second = pageSignature(element('<h2 id="b">Title</h2>\n<p style="color:red">Some text</p><img src="https://img.test/a.png?token=2">'));
  assert.equal(first, second);
});

test("the signature changes with text, structure, links and images", () => {
  const base = '<p>Some text <a href="https://a.test/one">link</a></p><img src="https://img.test/a.png">';
  const signature = pageSignature(element(base));
  for (const changed of [
    base.replace("Some text", "Some other text"),
    base.replace("<p>", "<blockquote>").replace("</p>", "</blockquote>"),
    base.replace("a.test/one", "a.test/two"),
    base.replace("a.png", "b.png"),
    `${base}<p>More</p>`,
  ]) {
    assert.notEqual(pageSignature(element(changed)), signature, changed);
  }
});

test("fetchLatest reads the page with the same extractor and cleaning as a capture", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return respond(blobPage('<h1>Docs</h1><p>Hello <a href="./guide.md">guide</a></p>'))();
  };
  const latest = await fetchLatest({ sourceUrl: `${BLOB_URL}#usage`, kind: "blob" }, { fetchImpl, DOMParserImpl: DOMParser });

  assert.equal(calls[0].url, BLOB_URL, "the hash is not sent");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(latest.kind, "blob");
  assert.equal(latest.title, "Docs");
  assert.equal(latest.body.querySelector("a").getAttribute("href"), "https://github.com/acme/docs/blob/main/guide.md");
  assert.equal(latest.signature, pageSignature(latest.body));
});

test("the same page gives the same signature and a changed page another", async () => {
  const read = (body) =>
    fetchLatest({ sourceUrl: BLOB_URL, kind: "blob" }, { fetchImpl: respond(blobPage(body)), DOMParserImpl: DOMParser });
  const first = await read("<h1>Docs</h1><p>Hello</p>");
  const again = await read("<h1>Docs</h1><p>Hello</p>");
  const edited = await read("<h1>Docs</h1><p>Hello there</p>");
  assert.equal(first.signature, again.signature);
  assert.notEqual(first.signature, edited.signature);
});

test("a page that is not the same page is never taken as an update", async () => {
  const cases = [
    ["offline", async () => Promise.reject(new TypeError("Failed to fetch"))],
    ["http", respond("gone", { status: 404 })],
    ["busy", respond("slow down", { status: 429 })],
    ["moved", respond(blobPage("<p>Sign in</p>"), { url: "https://github.com/login?return_to=x" })],
    ["unrecognised", respond("<html><body><main><p>No article element here</p></main></body></html>")],
  ];
  for (const [code, fetchImpl] of cases) {
    await assert.rejects(
      fetchLatest({ sourceUrl: BLOB_URL, kind: "blob" }, { fetchImpl, DOMParserImpl: DOMParser }),
      (error) => error instanceof UpdateCheckError && error.code === code,
      code,
    );
  }
});

test("a site that asks to slow down sets how long to stay away", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 429,
    url: BLOB_URL,
    headers: { get: (name) => (name === "retry-after" ? "1800" : null) },
    text: async () => "",
  });
  await assert.rejects(
    fetchLatest({ sourceUrl: BLOB_URL, kind: "blob" }, { fetchImpl, DOMParserImpl: DOMParser }),
    (error) => error.code === "busy" && error.retryAfterMs === 1800000,
  );
  await assert.rejects(
    fetchLatest({ sourceUrl: BLOB_URL, kind: "blob" }, { fetchImpl: respond("", { status: 429 }), DOMParserImpl: DOMParser }),
    (error) => error.code === "busy" && error.retryAfterMs === 600000,
  );
});

test("a page read by another route than the saved copy is refused", async () => {
  const read = (via) =>
    fetchLatest(
      { sourceUrl: BLOB_URL, kind: "blob", via },
      { fetchImpl: respond(blobPage("<h1>Docs</h1><p>Hello</p>")), DOMParserImpl: DOMParser },
    );
  // The GitHub extractor has one route and reports none
  assert.equal((await read(null)).kind, "blob");
  await assert.rejects(read("api-v2"), (error) => error instanceof UpdateCheckError && error.code === "route");
});

test("access is asked for the page's whole site, and only for web pages", async () => {
  assert.equal(accessPattern("https://github.com/acme/docs/blob/main/README.md#x"), "https://github.com/*");
  const asked = [];
  const permissions = {
    contains: async (query) => (asked.push(["contains", query]), true),
    request: async (query) => (asked.push(["request", query]), true),
  };
  assert.equal(await hasAccess(BLOB_URL, permissions), true);
  assert.equal(await requestAccess(BLOB_URL, permissions), true);
  assert.deepEqual(asked, [
    ["contains", { origins: ["https://github.com/*"] }],
    ["request", { origins: ["https://github.com/*"] }],
  ]);
  assert.equal(await hasAccess("chrome://extensions", permissions), false);
  assert.equal(await requestAccess("", permissions), false);
  assert.equal(await hasAccess(BLOB_URL, undefined), false);
});

test("only pages with their own extractor are checked in the background", () => {
  assert.equal(checksInBackground("blob"), true);
  assert.equal(checksInBackground("confluence"), true);
  assert.equal(checksInBackground("article"), false);
  assert.equal(checksInBackground("generic"), false);
  assert.equal(checksInBackground(undefined), false);
});
