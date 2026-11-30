import test from "node:test";
import assert from "node:assert/strict";
import { EXTENSION_HINT, SourceFetchError, describeFetchFailure } from "./sourceErrors.js";

const URL = "https://www.cloudflare.com/learning/dns/dns-cache-poisoning/";

const httpError = (status, headers = {}) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, headers },
  });

test("a Cloudflare challenge is reported as a site that blocks automated readers", () => {
  const result = describeFetchFailure(httpError(403, { "cf-mitigated": "challenge" }), URL);

  assert.ok(result instanceof SourceFetchError);
  assert.equal(result.reason, "bot-challenge");
  assert.equal(result.statusCode, 422);
  assert.equal(result.upstreamStatus, 403);
  assert.match(result.userMessage, /^www\.cloudflare\.com blocks automated readers/);
  assert.ok(result.userMessage.endsWith(EXTENSION_HINT));
});

test("the challenge header is read from a Headers-like object too", () => {
  const headers = new Headers({ "cf-mitigated": "challenge" });
  const result = describeFetchFailure(httpError(503, headers), URL);

  assert.equal(result.reason, "bot-challenge");
});

test("a plain 403 is reported as refused access", () => {
  const result = describeFetchFailure(httpError(403), URL);

  assert.equal(result.reason, "forbidden");
  assert.match(result.userMessage, /refused access to this page \(HTTP 403\)/);
  assert.ok(result.userMessage.endsWith(EXTENSION_HINT));
});

test("a 404 asks the reader to check the address", () => {
  const result = describeFetchFailure(httpError(404), URL);

  assert.equal(result.reason, "not-found");
  assert.match(result.userMessage, /HTTP 404/);
  assert.ok(!result.userMessage.includes(EXTENSION_HINT));
});

test("a 429 without a challenge is reported as rate limiting", () => {
  const result = describeFetchFailure(httpError(429), URL);

  assert.equal(result.reason, "rate-limited");
});

test("server errors and network failures are left for the caller to rethrow", () => {
  assert.equal(describeFetchFailure(httpError(500), URL), null);
  assert.equal(describeFetchFailure(new Error("socket hang up"), URL), null);
});
