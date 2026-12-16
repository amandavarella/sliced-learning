// Tests for the reader's place across a live update
// (client/src/utils/readingPosition.js), run here because the extension has
// the jsdom test setup.
import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import {
  changedBlocks,
  findBlock,
  leafBlocks,
  listBlocks,
  locatePosition,
  mapCompleted,
} from "../../client/src/utils/readingPosition.js";

const parse = (html) => new JSDOM(`<body>${html}</body>`).window.document.body;
const segment = (...paragraphs) => ({ html: paragraphs.map((text) => `<p>${text}</p>`).join("") });
const blocksOf = (segments) => listBlocks(segments, parse);

const OLD = [segment("Intro", "Alpha", "Beta"), segment("Gamma", "Delta", "Epsilon"), segment("Zeta", "Eta")];

test("leafBlocks takes the innermost blocks and skips empty ones", () => {
  const root = parse(
    "<ul><li>One</li><li><p>Two</p><p>Three</p></li></ul><p> </p><blockquote><p>Quoted</p></blockquote><pre>code</pre><table><tr><td>cell</td></tr></table>",
  );
  assert.deepEqual(
    leafBlocks(root).map((node) => node.textContent),
    ["One", "Two", "Three", "Quoted", "code", "cell"],
  );
});

test("listBlocks gives every block its segment", () => {
  assert.deepEqual(blocksOf(OLD).slice(2, 4), [
    { segmentIndex: 0, text: "Beta" },
    { segmentIndex: 1, text: "Gamma" },
  ]);
});

test("a block that is still there is found, in whichever segment it moved to", () => {
  const next = [segment("Intro", "New one", "New two", "Alpha"), segment("Beta", "Gamma", "Delta"), segment("Epsilon", "Zeta", "Eta")];
  const position = { segmentIndex: 1, text: "Epsilon", occurrence: 0, before: ["Gamma", "Delta"] };
  assert.deepEqual(locatePosition(blocksOf(OLD), blocksOf(next), position), {
    segmentIndex: 2,
    text: "Epsilon",
    occurrence: 0,
    exact: true,
  });
});

test("a repeated block is told apart by what came before it", () => {
  const old = [segment("Start", "Note", "Middle", "Note", "End")];
  const next = [segment("Added", "Start", "Note", "Middle"), segment("Note", "End")];
  const second = { segmentIndex: 0, text: "Note", occurrence: 1, before: ["Start", "Note", "Middle"] };
  assert.deepEqual(locatePosition(blocksOf(old), blocksOf(next), second), {
    segmentIndex: 1,
    text: "Note",
    occurrence: 0,
    exact: true,
  });
  const first = { segmentIndex: 0, text: "Note", occurrence: 0, before: ["Start"] };
  assert.equal(locatePosition(blocksOf(old), blocksOf(next), first).segmentIndex, 0);
});

test("a rewritten block falls back to the nearest block that is still there", () => {
  const next = [segment("Intro", "Alpha", "Beta"), segment("Gamma", "Delta rewritten", "Epsilon"), segment("Zeta", "Eta")];
  const position = { segmentIndex: 1, text: "Delta", occurrence: 0, before: ["Gamma"] };
  assert.deepEqual(locatePosition(blocksOf(OLD), blocksOf(next), position), {
    segmentIndex: 1,
    text: "Gamma",
    occurrence: 0,
    exact: false,
  });
});

test("with nothing left nearby the place is the same share of the way through", () => {
  const next = [segment("a", "b", "c", "d"), segment("e", "f", "g", "h")];
  const position = { segmentIndex: 2, text: "Zeta", occurrence: 0, before: [] };
  const located = locatePosition(blocksOf(OLD), blocksOf(next), position);
  assert.equal(located.exact, false);
  assert.equal(located.text, "g");
  assert.equal(locatePosition(blocksOf(OLD), [], position), null);
  assert.equal(locatePosition(blocksOf(OLD), blocksOf(next), null), null);
});

test("findBlock returns the element for a located position", () => {
  const root = parse("<p>Note</p><p>Other</p><p>Note</p>");
  const node = findBlock(root, { text: "Note", occurrence: 1 });
  assert.equal(node, root.querySelectorAll("p")[2]);
  assert.equal(findBlock(root, { text: "Gone", occurrence: 0 }), null);
  assert.equal(findBlock(root, null), null);
});

test("finished segments stay finished when the text is sliced differently", () => {
  const next = [segment("Intro", "Alpha"), segment("Beta", "Brand new", "Gamma", "Delta"), segment("Epsilon", "Zeta", "Eta"), segment("All new")];
  // Old segments 0 and 1 were finished. New segment 1 holds one block from
  // segment 0 and two from segment 1; segment 2 holds one finished block of
  // three; segment 3 is all new text.
  assert.deepEqual(mapCompleted(blocksOf(OLD), [true, true, false], blocksOf(next), 4), [true, true, false, false]);
});

test("changedBlocks counts new and rewritten blocks and notes removals", () => {
  const next = [segment("Intro", "Alpha", "Beta changed"), segment("Gamma", "Delta", "Epsilon", "Added")];
  const changes = changedBlocks(blocksOf(OLD), blocksOf(next));
  assert.equal(changes.count, 2);
  assert.deepEqual([...changes.texts], ["Beta changed", "Added"]);
  assert.equal(changes.firstSegmentIndex, 0);
  assert.equal(changes.removed, 3);
  const same = changedBlocks(blocksOf(OLD), blocksOf(OLD));
  assert.deepEqual([same.count, same.firstSegmentIndex, same.removed], [0, null, 0]);
});
