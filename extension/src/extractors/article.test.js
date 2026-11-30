// Article extractor tests against fixtures/article/learning-page.html, a
// hand-written learning centre page with a cookie banner, header navigation,
// breadcrumbs, a sidebar, related links, share links and a footer around the
// article. Every piece of page chrome carries a NOISE- marker so a leak shows
// up in the extracted text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";

import { ARTICLE_KIND, extractArticle } from "./article.js";
import { cleanExtracted, extractPage } from "./index.js";
import { makeDocument } from "./testPages.js";

const PAGE_HTML = readFileSync(new URL("../../fixtures/article/learning-page.html", import.meta.url), "utf8");
const PAGE_URL = "https://example-article.test/learning/dns/dns-caching/";

const fixtureDocument = (url = PAGE_URL) => new JSDOM(PAGE_HTML, { url }).window.document;

test("extractPage reads an article on any other host with Readability", async () => {
  const document = fixtureDocument();
  const result = await extractPage(document, PAGE_URL);

  assert.equal(result.kind, ARTICLE_KIND);
  assert.equal(result.title, "What is DNS caching?");
  const text = result.bodyElement.textContent;
  assert.match(text, /DNS caching is the practice/);
  assert.match(text, /plan record changes far enough ahead/);
  assert.doesNotMatch(text, /NOISE-/);
  assert.doesNotMatch(text, /Accept all cookies|Start a free trial|All rights reserved/);
});

test("the article keeps its table, figure and code block", async () => {
  const document = fixtureDocument();
  const result = await extractPage(document, PAGE_URL);
  const body = result.bodyElement;

  assert.equal(body.querySelectorAll("table tbody tr").length, 4);
  assert.equal(body.querySelector("table caption")?.textContent, "Common TTL choices and what they are used for");
  assert.ok(body.querySelector("figure img"));
  assert.ok(body.querySelector("figure figcaption"));
  const code = body.querySelector("pre > code");
  assert.match(code.textContent, /^dig @1\.1\.1\.1 www\.example\.com/);
  // Readability drops classes; the language class comes back on the code
  assert.ok(code.classList.contains("language-bash"), code.outerHTML);
  assert.equal(body.querySelector("[data-sliced-learning-class]"), null);
});

test("Readability runs on a clone and leaves the live page alone", async () => {
  const document = fixtureDocument();
  const before = document.documentElement.outerHTML;
  await extractPage(document, PAGE_URL);
  assert.equal(document.documentElement.outerHTML, before);
  assert.ok(document.querySelector(".cookie-banner"));
});

test("cleanExtracted makes article URLs absolute and keeps the content", async () => {
  const document = fixtureDocument();
  const extracted = await extractPage(document, PAGE_URL);
  const body = cleanExtracted(extracted, PAGE_URL);

  const img = body.querySelector("figure img");
  assert.equal(img.getAttribute("src"), "https://example-article.test/images/dns-cache-layers.png");
  assert.equal(
    img.getAttribute("srcset"),
    "https://example-article.test/images/dns-cache-layers.png 1x, https://example-article.test/images/dns-cache-layers@2x.png 2x",
  );
  const next = Array.from(body.querySelectorAll("a")).find((link) => link.textContent.startsWith("Read next"));
  assert.equal(next.getAttribute("href"), "https://example-article.test/learning/dns/dns-records/");

  // The GitHub-specific steps in cleanBody remove nothing from an article
  // except the copy button, which Readability already dropped
  const squash = (value) => value.replace(/\s+/g, " ").trim();
  assert.equal(squash(body.textContent), squash(extracted.bodyElement.textContent));
  assert.equal(body.querySelectorAll("p").length, extracted.bodyElement.querySelectorAll("p").length);
  assert.equal(body.querySelectorAll("table, figure, pre, h2").length, extracted.bodyElement.querySelectorAll("table, figure, pre, h2").length);
  assert.doesNotMatch(body.textContent, /^Copy$/m);
});

test("a page with too little text falls back to the generic capture", async () => {
  const url = "https://example-article.test/short";
  const document = makeDocument({
    url,
    pageTitle: "Short page",
    body: "<nav>Home</nav><main><h1>Short note</h1><p>Only a line or two here.</p></main>",
  });
  assert.equal(extractArticle(document, url), null);

  const result = await extractPage(document, url);
  assert.equal(result.kind, "generic");
  assert.equal(result.title, "Short note");
  assert.equal(result.bodyElement.tagName, "MAIN");
});

test("an empty document falls back to the generic capture", async () => {
  const document = makeDocument({ url: "https://example-article.test/empty", body: "" });
  const result = await extractPage(document, "https://example-article.test/empty");
  assert.equal(result.kind, "generic");
});

test("GitHub and Confluence hosts never use the article extractor", async () => {
  // A GitHub page the GitHub extractor does not recognise keeps the generic
  // capture, even when the page reads like an article
  const github = fixtureDocument("https://github.com/orgs/envato/discussions");
  assert.equal((await extractPage(github, "https://github.com/orgs/envato/discussions")).kind, "generic");

  // A non-wiki Atlassian page (no page id) goes the same way
  const jiraUrl = "https://mock.atlassian.net/browse/READ-42";
  const jira = fixtureDocument(jiraUrl);
  assert.equal((await extractPage(jira, jiraUrl)).kind, "generic");
});
