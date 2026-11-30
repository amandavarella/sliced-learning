// Turns a failed fetch of the source page into an error the API can show to
// the reader. Without this every failure reads "Unable to process the provided
// URL", which hides the one cause the reader can act on: the site refused us.

const CHALLENGE_STATUSES = new Set([403, 429, 503]);

export class SourceFetchError extends Error {
  constructor(message, { reason, upstreamStatus, cause } = {}) {
    super(message, { cause });
    this.name = "SourceFetchError";
    // Sent to the client as the error text
    this.userMessage = message;
    this.reason = reason;
    this.upstreamStatus = upstreamStatus;
    // 422: the request was fine, the source page cannot be processed
    this.statusCode = 422;
  }
}

// The extension reads the page from the reader's own tab, so it works where
// the server is refused
export const EXTENSION_HINT =
  "To slice it, open the page in Chrome and click the Sliced Learning extension button.";

// For failures with no known cause: the page may not open anywhere
export const EXTENSION_FALLBACK_HINT =
  "If the page opens in Chrome, click the Sliced Learning extension button there to slice it.";

const headerOf = (headers, name) => {
  if (!headers) {
    return "";
  }
  const value = typeof headers.get === "function" ? headers.get(name) : headers[name];
  return String(value ?? "").toLowerCase();
};

// Cloudflare marks a bot challenge with `cf-mitigated: challenge`. Other bot
// walls have no shared marker, so they fall under the plain 403 message.
const isBotChallenge = (status, headers) =>
  CHALLENGE_STATUSES.has(status) && headerOf(headers, "cf-mitigated") === "challenge";

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "The site";
  }
};

// Returns a SourceFetchError for the failures a reader can understand, or
// null so the caller rethrows the original error.
export const describeFetchFailure = (error, url) => {
  const status = error?.response?.status;
  if (!status) {
    return null;
  }

  const host = hostOf(url);
  const options = { upstreamStatus: status, cause: error };

  if (isBotChallenge(status, error.response.headers)) {
    return new SourceFetchError(
      `${host} blocks automated readers, so this page cannot be sliced from a link. ${EXTENSION_HINT}`,
      { ...options, reason: "bot-challenge" },
    );
  }

  if (status === 401 || status === 403) {
    return new SourceFetchError(
      `${host} refused access to this page (HTTP ${status}). It may need a login or block automated readers. ${EXTENSION_HINT}`,
      { ...options, reason: "forbidden" },
    );
  }

  if (status === 404 || status === 410) {
    return new SourceFetchError(
      `${host} has no page at this link (HTTP ${status}). Check the address and try again.`,
      { ...options, reason: "not-found" },
    );
  }

  if (status === 429) {
    return new SourceFetchError(
      `${host} is rate limiting requests (HTTP 429). Try again in a few minutes.`,
      { ...options, reason: "rate-limited" },
    );
  }

  return null;
};
