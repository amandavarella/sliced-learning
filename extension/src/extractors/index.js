// Picks the extractor for a page by host, and the cleaner for its result.
// Every extractor returns { kind, title, bodyElement } or null, in which case
// the generic capture takes over. The Confluence extractor is async (it calls
// the REST API), so extractPage is async for every host.
//
// GitHub and Confluence hosts use their own extractor only; a page there that
// it does not recognise goes straight to the generic capture, as before. Every
// other host tries the Readability article extractor first.
import { extractArticle } from "./article.js";
import { cleanBody } from "./clean.js";
import { cleanConfluenceBody } from "./cleanConfluence.js";
import { CONFLUENCE_KIND, extractConfluence } from "./confluence.js";
import { extractGeneric } from "./generic.js";
import { extractGitHub } from "./github.js";
import { isConfluenceHost, isGitHubHost } from "../sites.js";

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

// options.fetchImpl is the fetch the Confluence extractor calls the API with
export const extractPage = async (document, url, options = {}) => {
  const host = hostOf(url);
  if (isGitHubHost(host)) {
    return extractGitHub(document, url) || extractGeneric(document, url);
  }
  if (isConfluenceHost(host)) {
    return (await extractConfluence(document, url, options)) || extractGeneric(document, url);
  }
  return extractArticle(document, url) || extractGeneric(document, url);
};

// Confluence bodies get their own cleaning. GitHub, article and generic
// captures share cleanBody, which makes every href, src and srcset absolute.
// Its other steps remove GitHub UI (heading permalinks, copy buttons,
// tooltips, diagram iframes), which on other sites is either absent or noise
// too; article.test.js checks it leaves an article's content alone.
export const cleanExtracted = ({ kind, bodyElement }, url) =>
  kind === CONFLUENCE_KIND ? cleanConfluenceBody(bodyElement, url) : cleanBody(bodyElement, url);
