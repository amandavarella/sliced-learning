// A short fingerprint of a cleaned page body, to tell whether the page has
// changed since the reader last looked. It covers what the reader shows: the
// element structure, the text, link targets and image addresses.
//
// Image addresses are compared without their query string, because GitHub
// signs private images with a token that differs on every load. Other
// attributes (classes, ids, inline styles) are left out: they change with
// how the page was rendered, not with what it says.
const withoutQuery = (value) => String(value || "").split(/[?#]/)[0];

const describe = (node, parts) => {
  // Text node
  if (node.nodeType === 3) {
    const text = node.nodeValue.replace(/\s+/g, " ");
    if (text.trim()) {
      parts.push(text);
    }
    return;
  }
  // Anything but an element (comments and the like) says nothing
  if (node.nodeType !== 1) {
    return;
  }
  const tag = node.tagName.toLowerCase();
  parts.push(`<${tag}`);
  if (tag === "a" && node.hasAttribute("href")) {
    parts.push(` ${node.getAttribute("href")}`);
  }
  if (tag === "img") {
    const src = node.getAttribute("src") || "";
    parts.push(src.startsWith("data:") ? " data" : ` ${withoutQuery(src)}`);
  }
  parts.push(">");
  for (const child of node.childNodes) {
    describe(child, parts);
  }
};

// cyrb53, a small non-cryptographic hash. A clash would only hide one
// change until the next one.
const hash = (value) => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

export const pageSignature = (bodyElement) => {
  const parts = [];
  describe(bodyElement, parts);
  const content = parts.join("");
  return `${content.length.toString(36)}-${hash(content)}`;
};
