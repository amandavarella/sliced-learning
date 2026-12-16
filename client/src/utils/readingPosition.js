// Keeps the reader's place when a training is replaced by a newer version of
// the same page (the extension's live updates).
//
// Both versions are compared block by block, where a block is a paragraph,
// list item, heading, code block, table row and so on, identified by its
// text. Slicing may split a list or a table across two segments, so only the
// innermost blocks are used: their text does not depend on where the split
// fell.
//
// Everything here takes plain data or DOM nodes, so it runs in the reader
// and under jsdom in the tests.

const BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, pre, tr, dt, dd, blockquote, figcaption";
// How many blocks either side of a rewritten one are tried as a stand-in
const NEIGHBOUR_REACH = 6;
const CONTEXT_BLOCKS = 3;

export const blockText = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();

// Innermost blocks with text, in document order
export const leafBlocks = (root) => {
  if (!root) {
    return [];
  }
  return Array.from(root.querySelectorAll(BLOCK_SELECTOR)).filter(
    (node) => !node.querySelector(BLOCK_SELECTOR) && blockText(node),
  );
};

// Every block of a training: [{ segmentIndex, text }]. parseHtml turns a
// segment's HTML into a document or element.
export const listBlocks = (segments = [], parseHtml) => {
  const blocks = [];
  segments.forEach((segment, segmentIndex) => {
    if (!segment?.html) {
      return;
    }
    for (const node of leafBlocks(parseHtml(segment.html))) {
      blocks.push({ segmentIndex, text: blockText(node) });
    }
  });
  return blocks;
};

// The block the reader is on: the first one that reaches below `top` (px
// from the top of the viewport). `offset` is where its top edge sits, so the
// new version can be put at the same height. Null when the segment shows no
// block there.
export const readPosition = (container, segmentIndex, top = 0) => {
  const nodes = leafBlocks(container);
  const at = nodes.findIndex((node) => node.getBoundingClientRect().bottom > top);
  if (at < 0) {
    return null;
  }
  const texts = nodes.map(blockText);
  const text = texts[at];
  return {
    segmentIndex,
    text,
    occurrence: texts.slice(0, at).filter((value) => value === text).length,
    before: texts.slice(Math.max(0, at - CONTEXT_BLOCKS), at),
    offset: nodes[at].getBoundingClientRect().top,
  };
};

const indexOfPosition = (blocks, position) => {
  let seen = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.segmentIndex !== position.segmentIndex || block.text !== position.text) {
      continue;
    }
    if (seen === position.occurrence) {
      return index;
    }
    seen += 1;
  }
  return -1;
};

const indexesOf = (blocks, text) => {
  const found = [];
  blocks.forEach((block, index) => {
    if (block.text === text) {
      found.push(index);
    }
  });
  return found;
};

// How many of the blocks before `index` match the ones the reader had just
// passed, counted backwards from the nearest
const contextScore = (blocks, index, before = []) => {
  let score = 0;
  for (let step = 1; step <= before.length; step += 1) {
    if (blocks[index - step]?.text !== before[before.length - step]) {
      break;
    }
    score += 1;
  }
  return score;
};

const closest = (candidates, expected, score = () => 0) =>
  candidates.reduce((best, candidate) => {
    if (best === null) {
      return candidate;
    }
    const gain = score(candidate) - score(best);
    if (gain !== 0) {
      return gain > 0 ? candidate : best;
    }
    return Math.abs(candidate - expected) < Math.abs(best - expected) ? candidate : best;
  }, null);

const describe = (blocks, index, exact) => {
  const { segmentIndex, text } = blocks[index];
  let occurrence = 0;
  for (let earlier = 0; earlier < index; earlier += 1) {
    if (blocks[earlier].segmentIndex === segmentIndex && blocks[earlier].text === text) {
      occurrence += 1;
    }
  }
  return { segmentIndex, text, occurrence, exact };
};

// Where a position in the old version sits in the new one:
// { segmentIndex, text, occurrence, exact }. The same block when it is still
// there; else the nearest block around it that is; else the same share of
// the way through. Null when the new version has no blocks.
export const locatePosition = (oldBlocks, newBlocks, position) => {
  if (!position || !newBlocks.length) {
    return null;
  }
  const oldIndex = indexOfPosition(oldBlocks, position);
  const scale = oldBlocks.length ? newBlocks.length / oldBlocks.length : 1;
  const expected = oldIndex < 0 ? 0 : Math.round(oldIndex * scale);

  const same = indexesOf(newBlocks, position.text);
  if (same.length) {
    const index = closest(same, expected, (candidate) => contextScore(newBlocks, candidate, position.before));
    return describe(newBlocks, index, true);
  }

  if (oldIndex >= 0) {
    for (let step = 1; step <= NEIGHBOUR_REACH; step += 1) {
      for (const neighbour of [oldIndex - step, oldIndex + step]) {
        const text = oldBlocks[neighbour]?.text;
        const candidates = text ? indexesOf(newBlocks, text) : [];
        if (candidates.length) {
          return describe(newBlocks, closest(candidates, expected), false);
        }
      }
    }
  }

  return describe(newBlocks, Math.min(Math.max(expected, 0), newBlocks.length - 1), false);
};

// The element in the rendered segment for a located position, or null
export const findBlock = (container, located) => {
  if (!located) {
    return null;
  }
  return leafBlocks(container).filter((node) => blockText(node) === located.text)[located.occurrence] ?? null;
};

// Which segments of the new version count as done. A segment is done when
// most of its blocks that also exist in the old version came from segments
// the reader had finished; a segment of all-new text is not done.
export const mapCompleted = (oldBlocks, oldCompleted = [], newBlocks, segmentCount) => {
  const oldSegmentOf = new Map();
  for (const block of oldBlocks) {
    if (!oldSegmentOf.has(block.text)) {
      oldSegmentOf.set(block.text, block.segmentIndex);
    }
  }
  const known = Array.from({ length: segmentCount }, () => 0);
  const done = Array.from({ length: segmentCount }, () => 0);
  for (const block of newBlocks) {
    if (!oldSegmentOf.has(block.text) || block.segmentIndex >= segmentCount) {
      continue;
    }
    known[block.segmentIndex] += 1;
    if (oldCompleted[oldSegmentOf.get(block.text)]) {
      done[block.segmentIndex] += 1;
    }
  }
  return known.map((count, index) => count > 0 && done[index] * 2 > count);
};

// Blocks of the new version whose text is not in the old one (new or
// rewritten). `texts` is for marking them in the rendered segment.
export const changedBlocks = (oldBlocks, newBlocks) => {
  const old = new Set(oldBlocks.map((block) => block.text));
  const changed = newBlocks.filter((block) => !old.has(block.text));
  return {
    count: changed.length,
    texts: new Set(changed.map((block) => block.text)),
    firstSegmentIndex: changed.length ? changed[0].segmentIndex : null,
    // Text that was only removed still makes the version different
    removed: oldBlocks.length - (newBlocks.length - changed.length),
  };
};
