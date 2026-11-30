import assert from "node:assert/strict";
import test from "node:test";

import { isCapturableUrl, isGitHubHost } from "./sites.js";

test("isCapturableUrl accepts any http or https page", () => {
  for (const url of [
    "https://github.com/a/b",
    "https://mock.atlassian.net/wiki/spaces/TEST/pages/123",
    "https://www.cloudflare.com/learning/ddos/what-is-a-ddos-attack/",
    "http://intranet.example/handbook",
    "https://example-article.test/posts/slicing?ref=home#intro",
  ]) {
    assert.equal(isCapturableUrl(url), true, url);
  }
});

test("isCapturableUrl refuses pages Chrome will not let an extension script", () => {
  for (const url of [
    "chrome://extensions/",
    "chrome-extension://abcdefghijklmnop/reader.html",
    "about:blank",
    "file:///Users/someone/notes.html",
    "view-source:https://example.com/",
    "https://chromewebstore.google.com/detail/some-extension/abc",
    "https://chrome.google.com/webstore/detail/abc",
    "not a url",
    "",
    undefined,
  ]) {
    assert.equal(isCapturableUrl(url), false, String(url));
  }
  // Only the Web Store path on chrome.google.com is off limits
  assert.equal(isCapturableUrl("https://chrome.google.com/intl/en/chrome/"), true);
});

test("isGitHubHost matches github.com only", () => {
  assert.equal(isGitHubHost("github.com"), true);
  assert.equal(isGitHubHost("gist.github.com"), false);
  assert.equal(isGitHubHost("github.com.evil.test"), false);
});
