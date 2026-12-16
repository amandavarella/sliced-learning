import { useEffect } from "react";
import { blockText, leafBlocks } from "../utils/readingPosition.js";

const MARK_CLASS = "is-updated";

// After a live update, marks the paragraphs, list items, headings and other
// blocks of the shown segment that are new or were rewritten. `texts` is the
// set of their texts (changedBlocks in utils/readingPosition.js), or null.
// `onMarked` runs once the marks are in, with the first marked element.
export const useUpdatedMarks = (containerRef, segmentKey, texts, onMarked) => {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let first = null;
    if (texts?.size) {
      for (const node of leafBlocks(container.querySelector(".article-segment-content"))) {
        if (texts.has(blockText(node))) {
          node.classList.add(MARK_CLASS);
          first = first || node;
        }
      }
    } else {
      for (const node of container.querySelectorAll(`.${MARK_CLASS}`)) {
        node.classList.remove(MARK_CLASS);
      }
    }
    onMarked?.(first);
  }, [containerRef, segmentKey, texts, onMarked]);
};
