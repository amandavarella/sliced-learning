import assert from "node:assert/strict";
import { test } from "node:test";
import { FULL_PAGE_SUFFIX, fullPageKey, normaliseUrl } from "./urlKey.js";

test("normaliseUrl drops the hash and GitHub's plain view", () => {
  assert.equal(
    normaliseUrl("https://github.com/o/r/blob/main/README.md?plain=1#what-still-works"),
    "https://github.com/o/r/blob/main/README.md",
  );
});

test("a full page key never collides with a sliced key", () => {
  const key = normaliseUrl("https://example.com/post#full");
  assert.equal(key, "https://example.com/post");
  assert.equal(fullPageKey(key), `https://example.com/post${FULL_PAGE_SUFFIX}`);
  assert.notEqual(normaliseUrl(fullPageKey(key)), fullPageKey(key));
});
