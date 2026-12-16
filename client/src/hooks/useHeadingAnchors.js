import { useEffect } from "react";

// Adds a GitHub style link icon to every heading that kept its id from the
// original page. After a segment is in the DOM, each such heading becomes
//
//   <h2 id="clearing-caches">
//     <a class="heading-anchor" href="<sourceUrl>#clearing-caches">link icon</a>
//     Clearing caches
//   </h2>
//
// The icon sits in the margin left of the heading and shows on hover or
// focus. Its href is the section on the original page, so "Copy link
// address" gives a link that works outside the reader. A click copies that
// link and, through the reader's handling of same-page links (App.jsx),
// brings the heading to the top.

const HEADING_SELECTOR = ".article-segment-content :is(h1, h2, h3, h4, h5, h6)[id]";
const COPIED_MS = 2000;
const LINK_LABEL = "Copy link to this section";
const COPIED_LABEL = "Link copied";

// GitHub's octicons (link-16 and check-16), MIT licence, as used on github.com
const LINK_ICON =
  '<svg class="heading-anchor-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Zm-4.69 9.64a1.998 1.998 0 0 0 2.83 0l1.25-1.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042l-1.25 1.25a3.5 3.5 0 1 1-4.95-4.95l2.5-2.5a3.5 3.5 0 0 1 4.95 0 .751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018 1.998 1.998 0 0 0-2.83 0l-2.5 2.5a1.998 1.998 0 0 0 0 2.83Z"></path>' +
  "</svg>";
const CHECK_ICON =
  '<svg class="heading-anchor-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path>' +
  "</svg>";

const sectionUrl = (sourceUrl, id) => {
  const url = new URL(sourceUrl);
  url.hash = id;
  return url.href;
};

const setAnchorState = (anchor, copied) => {
  const label = copied ? COPIED_LABEL : LINK_LABEL;
  anchor.innerHTML = copied ? CHECK_ICON : LINK_ICON;
  anchor.classList.toggle("is-copied", copied);
  anchor.setAttribute("aria-label", label);
  anchor.title = label;
};

const decorateHeading = (heading, sourceUrl) => {
  const anchor = heading.ownerDocument.createElement("a");
  anchor.className = "heading-anchor";
  anchor.href = sectionUrl(sourceUrl, heading.id);
  setAnchorState(anchor, false);

  let resetTimer = null;
  // The click is not cancelled here: the reader's own handler then scrolls
  // to the heading
  anchor.addEventListener("click", async (event) => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    try {
      await navigator.clipboard.writeText(anchor.href);
    } catch (error) {
      console.debug("Copy section link failed", error?.message || error);
      return;
    }
    setAnchorState(anchor, true);
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      if (anchor.isConnected) {
        setAnchorState(anchor, false);
      }
    }, COPIED_MS);
  });

  heading.classList.add("has-heading-anchor");
  heading.prepend(anchor);
};

const decorateHeadings = (container, sourceUrl) => {
  for (const heading of container.querySelectorAll(HEADING_SELECTOR)) {
    if (!heading.querySelector(":scope > a.heading-anchor")) {
      decorateHeading(heading, sourceUrl);
    }
  }
};

/**
 * Adds a link icon to each heading with an id inside containerRef every time
 * the segment changes. `segmentKey` is any value that changes with the
 * rendered segment. Without a source page there is nothing to link to, so
 * the headings are left alone.
 */
export const useHeadingAnchors = (containerRef, segmentKey, sourceUrl) => {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !sourceUrl) {
      return;
    }
    try {
      decorateHeadings(container, sourceUrl);
    } catch (error) {
      console.debug("Heading anchors skipped", error?.message || error);
    }
  }, [containerRef, segmentKey, sourceUrl]);
};
