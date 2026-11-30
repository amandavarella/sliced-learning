// Article capture for sites without their own extractor (anything other than
// GitHub and Confluence Cloud). Runs Mozilla Readability, the same library
// the server uses for articles, to keep the main text and drop navigation,
// headers, sidebars, cookie banners and footers.
//
// Readability rewrites the document it is given, so it runs on a clone and
// the live page is never touched. The clone has no browsing context, so
// nothing in it loads or runs. The serializer hands back the article element
// itself rather than an HTML string, so no markup is parsed into the page.
//
// Readability strips every class attribute. Code blocks lose their
// language-* class with it, which the reader needs to draw Mermaid blocks, so
// those classes are parked in a data attribute before the parse and put back
// after it.
//
// Returns null when Readability finds nothing or less than MIN_ARTICLE_CHARS
// of text, and extractPage then falls back to the generic capture.
import { Readability } from "@mozilla/readability";

import { fallbackTitle } from "./generic.js";

export const ARTICLE_KIND = "article";
export const MIN_ARTICLE_CHARS = 200;

const LANGUAGE_CLASS = /^(?:language|lang)-[\w+#.-]+$/i;
const PARKED_CLASS = "data-sliced-learning-class";

const parkLanguageClasses = (root) => {
  for (const node of root.querySelectorAll("pre, code")) {
    const kept = Array.from(node.classList).filter((name) => LANGUAGE_CLASS.test(name));
    if (kept.length) {
      node.setAttribute(PARKED_CLASS, kept.join(" "));
    }
  }
};

const restoreLanguageClasses = (root) => {
  for (const node of root.querySelectorAll(`[${PARKED_CLASS}]`)) {
    const parked = node.getAttribute(PARKED_CLASS);
    node.removeAttribute(PARKED_CLASS);
    // Highlighters often put the class on the pre only; the reader looks
    // for it on the code element
    const target = node.tagName === "PRE" ? node.querySelector(":scope > code") || node : node;
    for (const name of parked.split(" ")) {
      target.classList.add(name);
    }
  }
};

export const extractArticle = (document, url) => {
  const clone = document.cloneNode(true);
  parkLanguageClasses(clone);

  let parsed;
  try {
    parsed = new Readability(clone, { serializer: (element) => element }).parse();
  } catch {
    return null;
  }

  const bodyElement = parsed?.content;
  const text = (parsed?.textContent || "").replace(/\s+/g, " ").trim();
  if (!bodyElement || text.length < MIN_ARTICLE_CHARS) {
    return null;
  }
  restoreLanguageClasses(bodyElement);

  return {
    kind: ARTICLE_KIND,
    title: (parsed.title || "").trim() || fallbackTitle(document, url),
    bodyElement,
  };
};
