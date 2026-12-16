# Sliced Learning Chrome extension

Slices the page you have open into training segments inside your browser. Click the toolbar button on any web page: the extension reads the rendered page from your tab (signed in, past any bot challenge), opens the Sliced Learning reader in a new tab, and slices the page there. The text and your progress stay in this Chrome profile (`chrome.storage.local`). Nothing is sent to the Sliced Learning server.

Capturable pages: any `http` or `https` URL. `github.com` and Confluence Cloud sites on `*.atlassian.net` (built for `envato.atlassian.net`) have their own extractors; every other site goes through the article extractor (see "Other sites" below). Chrome does not let extensions read its own pages (`chrome://`, `about:`), other extensions (`chrome-extension://`), local files (`file:`) or the Chrome Web Store. On those, or when Chrome refuses to inject the capture script, the button opens the reader with a message saying which pages cannot be read and a link to the Library.

Status: all seven phases of [the plan](../docs/chrome-extension-plan.md) are built, plus the any-page change of 2026-11-30. A GitHub or Atlassian page the site extractor does not recognise (a Confluence space overview, a Jira page on `atlassian.net`) uses the generic capture (the first of `article.markdown-body`, `main`, `body`), as before; the article extractor is not tried on those hosts.

## Read without slicing

To read a page in the same reader as one piece, with no sections:

- right-click the Sliced Learning toolbar button and choose **Read without slicing**
- or right-click anywhere on the page and choose **Read without slicing**
- or press `Alt+Shift+R` (`Option+Shift+R` on a Mac). Chrome leaves the shortcut unset when another extension already uses it; set or change it at `chrome://extensions/shortcuts`.

Chrome has no API for an extension icon inside the address bar, which is why the entry points are the menus and the shortcut. All three grant `activeTab` for the tab, as the toolbar click does, so no host permission is added.

The capture is the same as for slicing (extractor, cleaning, inlined images). The reader shows the title, "Full page" and the reading time, then the whole page, with the display settings and draggable margins of a sliced training and without the section list, progress bar and Previous / Next buttons. Lists and tables are not split.

The full page is stored as `training:<key>#full`, beside the sliced training of the same page, so reading a page whole never replaces a training or its progress. The Library lists it as "Full page, not sliced" and counts it apart from the trainings. Choosing **Read without slicing** again on a page with a saved copy shows the banner with **Continue** and **Refresh**.

## Anchors

The original page's anchors keep working in the reader:

- **Ids are kept.** Headings and other elements keep their `id`. On GitHub the id sits on the permalink beside the heading, which is removed as UI, so `src/extractors/clean.js` moves it to the heading first and drops GitHub's `user-content-` prefix. The id is then the name used in the page's links and address (`#installation`).
- **Links to a section of the same page stay in the reader.** The capture makes every link absolute, so such a link reads `<page URL>#<id>`. The reader (`client/src/utils/anchors.js`) recognises it and goes to the section: it scrolls there in a full page, and in a sliced training it first opens the segment that holds the section. A link to an anchor the training does not hold opens the original page, as do Cmd, Ctrl, Shift and middle clicks.
- **A full page opens at the section in the tab's address.** Read without slicing on `.../README.md#what-still-works` opens the reader scrolled to that heading. The anchor is stored with the capture (`anchor`). A sliced training does not do this: it opens at the first segment, or at your saved position.
- **Headings show a link icon.** Hovering a heading that has an id shows a link icon in the margin to its left, as on GitHub (`client/src/hooks/useHeadingAnchors.js`). The icon links to that section of the original page. A click copies the link and brings the heading to the top of the reader.

Trainings captured before this change have no GitHub heading ids; capture the page again to get them. Confluence's table of contents macro is still removed, and Readability decides which ids survive on other sites.

## Supported GitHub pages

| Page | Example | Page kind (`payload.sourceKind`) | What is captured |
|---|---|---|---|
| Rendered Markdown file | `/<owner>/<repo>/blob/<ref>/<path>.md` | `blob` | The rendered file |
| README on the repo page | `/<owner>/<repo>` | `repo-readme` | The README |
| README on a folder page | `/<owner>/<repo>/tree/<ref>/<path>` | `folder-readme` | The folder's README |
| Wiki page | `/<owner>/<repo>/wiki/<page>` | `wiki` | The page body, without the custom sidebar |
| Issue | `/<owner>/<repo>/issues/<n>` | `issue` | The description only, no comments |
| Pull request | `/<owner>/<repo>/pull/<n>` | `pr` | The description only, no comments or review threads |

The kind comes from the URL path, then each kind tries an ordered list of selectors (`src/extractors/github.js`, recorded in the plan under "Phase 1 findings"). If none matches, for example on a GitHub page of another kind, the generic capture runs instead and the kind is `generic`.

Before the body leaves the page, `src/extractors/clean.js` removes GitHub UI (heading permalinks, copy buttons, diagram overlay toggles), turns task list checkboxes into ☑ and ☐ text, makes every `href`, `src` and `srcset` absolute, and swaps camo proxy URLs for the original image URL (`data-canonical-src`), keeping camo as a fallback.

**Mermaid and other rendered diagrams.** GitHub draws diagrams inside a cross-origin iframe the extension cannot read, so the capture keeps the diagram source as a code block (`language-mermaid`) followed by a "Diagram rendered on GitHub" link to the original page. The reader then draws each Mermaid block with the `mermaid` package, loaded as a separate chunk only when a segment has a diagram, and keeps the source in a collapsed "Diagram source" disclosure under the figure. A block Mermaid cannot parse stays as source, and other diagram types (GeoJSON, TopoJSON, STL) are shown as source only.

## Supported Confluence Cloud pages

Page URLs in either form, kind `confluence`:

- `https://<site>.atlassian.net/wiki/spaces/<SPACE>/pages/<pageId>/<slug>` (the slug is optional)
- `https://<site>.atlassian.net/wiki/pages/viewpage.action?pageId=<pageId>`

`src/extractors/confluence.js` reads the page id from the URL and tries three routes in order. The route taken is stored with the training as `extraction.via`.

| `via` | Request | HTML at | Title at |
|---|---|---|---|
| `api-v2` | `GET /wiki/api/v2/pages/<id>?body-format=export_view`, then `?body-format=view` when the answer has no `body.export_view` | `body.export_view.value`, or `body.view.value` | `title` |
| `api-v1` | `GET /wiki/rest/api/content/search?cql=id=<id>&expand=body.export_view` | `results[0].body.export_view.value` | `results[0].title` |
| `dom` | none, reads the rendered page | first of `[data-testid="page-content-only"]`, `#content-body`, `.ak-renderer-document`, `#main-content`, `#content` | `[data-testid="title-text"]`, `h1#title-text`, `og:title`, `document.title` minus ` - <Space> - Confluence` |

**What the API route needs.** Only your normal Confluence login in that tab. The capture calls the API from the page with `credentials: "include"`, so your session cookie goes with it, and the requests are same-origin, so the manifest needs no Atlassian host permission. A page you cannot open in the browser cannot be captured either. If the site rejects cookie authentication from scripts, both API routes fail and the capture falls back to the rendered page (`via: "dom"`).

Before slicing, `src/extractors/cleanConfluence.js` turns Confluence macros into plain HTML the reader can show:

| In the page | In the training |
|---|---|
| Table of contents macro | removed |
| Info, note, tip, warning macros | a blockquote led by the macro title, or by the type ("Warning") when the title is empty |
| Expand macro | `details` with the expand label as `summary` (shown collapsed) |
| Code macro | `pre > code` with a `language-<brush>` class, the code title as a bold paragraph above |
| Status lozenge | a plain `span` with the status text |
| Jira issue macro | a link to the issue with the key as text, then the summary |
| Emoticon images | their Unicode fallback or alt text, such as `(tick)` |
| Attachment images | the full-size `data-image-src` URL (a thumbnail `src` is kept as the inliner's fallback) |
| Layout wrappers (`table-wrap`, column layouts, image wrappers) | unwrapped |
| Every `href` and `src` | absolute against the site (export view uses `/wiki/download/...` and `/wiki/spaces/...`) |

Only the expand and info macro class names are confirmed in Atlassian documentation; the rest follow Confluence's long-standing view HTML and are marked unverified in the code.

**What to check on first real use.** Whether `via` is `api-v2` (stored in `training:<key>.extraction`), whether macros come through as the table above says, and whether attachment images were inlined (`stats.inlined`). The checklist with DevTools snippets is in the plan under "First manual test on envato.atlassian.net".

## Other sites

Every host other than `github.com` and `*.atlassian.net` uses `src/extractors/article.js`, kind `article` ("Web article" in the reader; the Library badge says "Web page"). It runs `@mozilla/readability` 0.6, the version the server uses for articles, to keep the article and drop navigation, headers, sidebars, cookie banners, related links and footers.

- Readability rewrites the document it reads, so it runs on `document.cloneNode(true)`. The live page is not changed, and the clone has no browsing context, so nothing in it loads or runs.
- The title is Readability's (from the page title and headings), else `og:title` or `document.title`.
- Readability strips class attributes. `language-*` and `lang-*` classes on `pre` and `code` are kept aside and put back on the `code` element, so a Mermaid block still draws in the reader.
- When Readability finds nothing or under 200 characters of text, the generic capture runs instead and the kind is `generic`.
- The result goes through the same `cleanBody` as GitHub pages, which makes `href`, `src` and `srcset` absolute. Its GitHub-specific steps leave an article's content alone (`src/extractors/article.test.js` checks this).

Images are fetched from the page, as on other sites. An image on another host that sends no CORS headers cannot be inlined and keeps its URL (counted as `fetch-failed`); there is no host permission for a service worker fallback outside `*.githubusercontent.com`.

How well Readability picks the article depends on the site's markup. Only the synthetic fixture in `fixtures/article/` has been tested; check a new site by looking at the first and last segment.

## When a capture fails

On any site, a capture that starts and then fails opens the reader with "Sliced Learning could not capture this page", the reason, and a link back to the Library. This covers the capture script throwing, a page that returns no content, a tab that goes away part way, and storage refusing the write. The error is also logged in the service worker console. A page Chrome will not let the extension read opens the unsupported message instead.

## Library

Open `reader.html` with no query (the brand button in the reader, the "Back to your library" link, or `chrome-extension://<id>/reader.html`) to see every training stored in this profile, most recently studied first (by the last progress save, else the capture date). Each row shows:

- the title, which opens the training (`reader.html?key=<key>`)
- a site badge (GitHub, Confluence, Atlassian for other `atlassian.net` pages, or Web page) and the page kind ("GitHub issue", "Confluence page", "Web article")
- the capture date and "n of m done" with a progress bar
- **Delete**, which asks "Delete this training and its progress?" first. Confirming removes `training:<key>` and any `capture:<key>` still waiting for it. It cannot be undone; capture the page again to get it back, with progress reset.

Two figures sit above the list: the number of trainings (finished and in progress) and **Storage used**, from `chrome.storage.local.getBytesInUse`, which counts everything the extension stores. Images are inlined into each training, so image-heavy pages take the most space; deleting finished trainings frees it. The `unlimitedStorage` permission means Chrome does not cap it.

The list is read when the Library opens and again when its tab comes back into view.

## Opening a page again: continue or re-slice

Clicking the toolbar button on a page that already has a training stores a fresh capture and opens (or focuses and reloads) its reader tab. Because both exist, the reader shows a banner: "Saved training from <date>. Continue, or Re-slice from the page you just captured."

- **Continue** keeps the saved training and its progress, and deletes the new capture.
- **Re-slice** slices the new capture, replaces the training and resets progress to the first segment.

Until you choose, the capture stays in storage and the banner comes back on reload. `reader.html?key=<key>&reslice=1` re-slices the waiting capture without asking; the reader then drops `reslice=1` from the address so a reload does not re-slice again.

## Reader details

The tab title is the training title. "Open original" in the progress panel opens the captured page in a new tab. The line under the title names the page kind, for example "GitHub issue · 2 sections · ~2 min each". When the capture left images as links, a second line says "Images skipped: n" and its tooltip gives the reasons from `stats.reasons` (could not be fetched, not an image, over the 2 MB per-image limit, after the 20 MB training limit).

Confluence trainings use a full-width layout: the content card fills the space beside the sidebar and the article body drops the 36em reading measure, so wide tables have room. Other training kinds keep the centred 800 px card. The source asks for it through `getLayout(training)`, and `npm run e2e:confluence` checks the card is at least 90% of that space at 1600x900.

Chrome gives extension pages a default stylesheet that sets `body` to `system-ui` at 75%. `src/reader.css` hands the font and size back to the root, so the reader uses Inter at the same 16px base as the web app. The Google Fonts stylesheet loads under the default extension page CSP (checked by the smoke test).

Code that GitHub highlighted keeps its Prettylights `pl-*` spans, and `src/githubSyntax.css` gives them GitHub's light and dark colours (Primer primitives, MIT) on a code block that follows the reader theme; `npm run e2e:github` checks a `span.pl-k` colour in both schemes.

## Images

Images are inlined into the training as `data:` URLs during the capture, because uploaded GitHub images use signed URLs that expire after five minutes and private repo images need your session. `src/extractors/inlineImages.js` fetches up to four images at a time:

| Limit | Value | When it is hit |
|---|---|---|
| Per image | 2 MB | The image keeps its URL |
| Per training | 20 MB | Later images keep their URLs |
| Per request | 15 s | The image keeps its URL |

An image also keeps its URL when the response is not an image or the fetch fails. Each image is fetched from the page first, where the site's cookies apply (your GitHub or Confluence login, for example). Some GitHub image hosts (`private-user-images.githubusercontent.com` for uploads, `camo.githubusercontent.com` for proxied external images) send no CORS headers, so the page cannot read them; for those the capture asks the service worker, which may fetch from `*.githubusercontent.com` through the manifest's host permission. Same-origin images, such as Confluence attachments under `/wiki/download/`, are fetched with `credentials: "include"`; cross-origin images keep the fetch default, which sends no cookies. The counts are stored with the capture as `stats`: `{ inlined, skipped, bytes, reasons }`, where `reasons` counts skips by `fetch-failed`, `not-image`, `too-large` and `total-cap`.

## Build

```bash
cd extension
npm install
npm run build
```

The build writes `extension/dist/`:

- `reader.html` and `assets/`: the reader page, which bundles the React client from `client/src` with this package's React.
- `background.js`: the service worker.
- `capture.js`: the script injected into the page on a click. It is a classic script with no imports (Vite bundles the extractor modules into one IIFE).
- `manifest.json` and `icons/`, copied from `src/`.

`npm run icons` regenerates the toolbar icons in `src/icons/` (16, 32, 48 and 128 px) from the app's `LogoMark` (`client/src/components/Icons.jsx`). `scripts/make-icons.mjs` holds the logo's shapes and colours, rasterises them with 8 x 8 supersampling and writes PNGs with Node's zlib, so it needs no image library. If `LogoMark` changes, update the `LOGO` constant in the script and run it again.

## Load unpacked

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick `extension/dist`.
4. After a rebuild, press the reload icon on the extension card.

The manifest asks for `activeTab`, `contextMenus` (the **Read without slicing** menu items), `scripting`, `storage` and `unlimitedStorage`, plus one host permission, `https://*.githubusercontent.com/*`, so the service worker can fetch GitHub images the page cannot read (see Images above). It has no host permission for github.com, Confluence or any other site: a page is read when you click the button, through `activeTab`. Access to a site is only added when you press **Keep up to date** for it in the reader (`optional_host_permissions`, see Keeping a page up to date).

## Tests

```bash
npm test
```

Runs the extractor, cleaning and image inlining tests (`src/**/*.test.js`) with `node --test` and jsdom, against the fixtures in `fixtures/github/`, `fixtures/confluence/` and `fixtures/article/`. The Confluence tests answer the REST API with a fake `fetchImpl`. The fixtures hold the body element only, so `src/extractors/testPages.js` wraps each in the bit of page structure its selectors need.

## Smoke test

`scripts/e2e-smoke.mjs` runs the whole flow in Chromium with Playwright: it opens the Readability README on GitHub, triggers the toolbar handler from the service worker, and checks that:

- the reader shows segments, the tab title is the training title, the description names the kind, and Inter from Google Fonts loaded on a 16px body
- progress survives a reload
- a second click reuses the tab and shows the banner; Continue keeps progress and removes the capture
- a third click and Re-slice reset progress; `?reslice=1` re-slices without asking and leaves the address
- the Library lists the training with "1 of 3 done" above an older Confluence training written into storage by the test, a row opens its training, and Delete (after Cancel once) removes the training and its waiting capture
- a `chrome://` page opens the unsupported message, which names the pages that cannot be read, with a link back to the Library
- the reader logs no console errors It needs network access to github.com. It is not run in CI.

```bash
npm run build
npm run smoke
```

Playwright is not a dependency of this package. If `playwright` does not resolve from `extension/`, point at an install:

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright/index.mjs \
CHROMIUM_PATH="/path/to/Google Chrome for Testing" \
npm run smoke
```

Set `HEADED=1` to watch it and `SMOKE_URL` to capture another page.

`scripts/e2e-github.mjs` (`npm run e2e:github`, same environment variables) captures one public page of each GitHub kind (blob, repo README, wiki, issue, PR) and checks the stored training's kind, title, segment count and, for the repo README and the issue, that images were inlined. `E2E_ONLY=issue,pr` runs a subset. Playwright cannot click the toolbar button, and a click driven from the service worker does not grant `activeTab`, so the script loads a temporary copy of `dist/` whose manifest adds host access to `https://github.com/*` on top of the manifest's own. The build in `dist/` is not changed.

`scripts/e2e-confluence-mock.mjs` (`npm run e2e:confluence`, same environment variables) needs no network. It starts a local mock Confluence (rendered page, v2 page endpoint, v1 content search, attachment downloads, all but the page behind a mock session cookie) and routes `https://mock.atlassian.net/*` to it with Playwright. It captures three pages, one per route (`api-v2`, `api-v1`, `dom`), and checks kind, route, title, segment count, inlined images, the storage key and that no macro markup is left.

`scripts/e2e-live-update.mjs` (`npm run e2e:live`, same environment variables) needs no network and takes about two minutes, because one step waits for the one-minute timer. Playwright answers a made-up GitHub file page in four versions. It checks that a change is taken in when the reader comes back to the tab, with the paragraph being read at the same height, the finished segment still finished and **Show** going to the first change; the same for a full page through the check button; that a change found while the tab stays in view waits behind **Update**; that a sign-in redirect is reported and changes nothing; and that a site without access shows **Keep up to date** and is not fetched. The GitHub and Confluence e2e scripts also wait for the live check on every page and expect "Up to date", so a page read again by fetch must come out the same as the one captured from its tab.

`scripts/e2e-live-signed-in.mjs` (`npm run e2e:live-login`, same environment variables) checks live updates on a page behind a login. It starts a real local site instead of answering through Playwright, because Playwright's interception leaves SameSite cookies out of what it reports for a fetch from an extension page. The site only shows its page to a browser holding a `SameSite=Lax; HttpOnly` session cookie and sends everyone else to a sign-in page. The script checks that the reader's check arrives with the cookie, that a change is taken in with the reader's place kept, and that after signing out the check is reported as failed and the saved copy is left alone.

`scripts/e2e-article-mock.mjs` (`npm run e2e:article`, same environment variables) needs no network. Playwright answers `https://example-article.test/learning/dns/dns-caching/` with `fixtures/article/learning-page.html`, its images with a 1x1 PNG, and aborts every other request; like the GitHub e2e it loads a temporary copy of `dist/` with host access to the fake site. It clicks a same-page link in the sliced training and checks the reader moves to the segment with that section. It also runs Read without slicing on the same page, from an address with an anchor, and checks the reader opens at that section and that a same-page link scrolls to it. It and checks the one-segment training under `<key>#full`, the reader without section navigation, the Library row, the menu item and the command. It checks the stored training (kind `article`, title, at least two segments, no banner, navigation, sidebar or footer text, the table, the code block's `language-bash` class, the image inlined, the storage key), the reader's "Web article" line, that the live page was not changed, that a `chrome://` URL and a tab the capture script cannot be injected into both open the unsupported message, and that a capture which fails part way (the test makes storage refuse the write) opens the reader with the reason. It never loads a real site: bot-protected sites such as Cloudflare's block automated browsers, which is the reason the extension reads pages from your own tab. `SCREENSHOT_DIR=<dir>` keeps `article-reader.png`.

`scripts/e2e-mermaid.mjs` (`npm run e2e:mermaid`, same environment variables) needs no network. Playwright answers the mermaid README URL with `fixtures/github/blob-mermaid.html` and aborts every other request. The script opens each segment with a Mermaid block and checks that the reader drew at least one `figure.mermaid-diagram svg`, left no `code.language-mermaid`, kept a source disclosure per figure, redrew the figures for the dark scheme, fits them in the normal and wide layouts, and logged no CSP or eval error. `SCREENSHOT_DIR=<dir>` keeps `mermaid-reader.png` and `mermaid-reader-dark.png`.

## Keeping a page up to date

When the original page changes while you are reading it (you merge a pull request that edits the README you have open, for example), the reader brings the new version in and leaves you where you were. Code: `src/liveUpdate.js`, `client/src/hooks/useLiveUpdates.js`, `client/src/utils/readingPosition.js`.

**Turning it on.** The sidebar shows **Keep up to date** the first time you read a page from a site. One click, and Chrome asks whether the extension may read that site (`optional_host_permissions`; nothing is granted until you ask). After that every page from the site is watched, with no further prompt. Access is per site and can be withdrawn under the extension's details in `chrome://extensions`.

**When it looks.** The reader fetches the page address itself, with your login, and runs the same extractor and cleaning as a capture:

| When | A change is |
|---|---|
| The training opens | taken in at once |
| You come back to the reader tab (after pushing or merging elsewhere) | taken in at once. A look that finds nothing is repeated about 8, 23 and 53 seconds later, because a site can take a while to serve what was just pushed (GitHub kept the old page for over ten seconds in a real run) |
| Once a minute while the tab stays in view | announced as "The page has changed", with an **Update** button, so the text does not move while you read |
| You press the round **Check for changes now** button | taken in at once |

Pages read with Readability or the generic capture (kinds `article` and `generic`) are only checked when you press the button: their text often differs on every load. A new version with less than half the words is always announced first. After a failed look the once-a-minute ones wait five minutes, or as long as the site asks with HTTP 429; coming back to the tab waits one minute at most, and the button always looks.

**Your place.** Both versions are compared block by block (paragraphs, list items, headings, code blocks, table rows), by their text:

- The block at the top of the window stays at the same height. If that block was rewritten, the nearest block around it that still exists is used, and failing that the same share of the way through.
- In a sliced training the new text is sliced again, so a section may move to another segment. You land in the segment that holds your block. A segment counts as finished when most of its blocks that already existed came from segments you had finished; a segment of all-new text is unfinished.
- Blocks that are new or were rewritten are marked in the text until you leave the training. A notice at the bottom of the window says how many, and **Show** goes to the first one.

**What is never taken as an update.** A redirect (a sign-in page answers at another address), an error status, a page the extractor reads as another kind, or a Confluence page that could only be read by another route than the saved copy (`extraction.via`). The status line then reads "Could not check", with the reason on hover, and the saved copy is left alone.

**How "changed" is decided.** `training.liveSignature` is a fingerprint of the cleaned page (structure, text, link targets, image addresses without their query) from the last look. A training that has none yet, such as one just captured from the toolbar, is compared by its text instead and takes the fingerprint when the text matches.

## Storage layout

All data lives in `chrome.storage.local`. `<key>` is the page URL normalised by `src/urlKey.js`: hash removed, GitHub `?plain=1` removed, and the Confluence title slug after the page id removed.

| Key | Value | Written by | Removed |
|---|---|---|---|
| `capture:<key>` | `{ title, html, sourceUrl, capturedAt, kind, stats, extraction, fullPage, anchor }` | service worker, on each click | by the reader once it slices the capture, on Continue, or with the training on Delete |
| `training:<key>` | `{ payload, progress, capturedAt, progressUpdatedAt, stats, extraction, liveSignature }` | reader, after slicing; progress on every move; a live update replaces `payload` and carries `progress` over | Delete in the Library |

`payload` has the shape the server returns from `POST /api/process` (`type`, `title`, `sourceUrl`, `segmentMinutes`, `totalSegments`, `totalWords`, `segments[]`), plus `sourceKind`, the extractor's page kind (`confluence` for Confluence pages, `article` for other sites read with Readability). `extraction` is `{ via, format, apiErrors }` for Confluence (`format` is `export_view` or `view`, `apiErrors` lists why the API routes failed on a `dom` capture) and `null` elsewhere. `type` is always `"article"`. `progress` is `{ completed: boolean[], activeIndex }`. `progressUpdatedAt` is the ISO time of the last progress save (the capture time until then) and orders the Library.

A page read without slicing uses `<key>#full` for both entries. Its `payload.unsliced` is `true` and `segments` holds one segment with the whole page (`sliceHtml` with `maxWordsPerSegment: Infinity`).

When `training:<key>` and a newer `capture:<key>` both exist, the reader asks whether to continue or re-slice (see above).

## Source layout

| File | Role |
|---|---|
| `src/manifest.json` | Manifest V3 |
| `src/background.js` | Toolbar click, and the Read without slicing menu items and shortcut: capturable check, capture (unsupported reader when injection is refused, a reader message with the reason when the capture fails), store, open or focus the reader; image fetches the page cannot make |
| `src/capture.js` | Injected capture: extract, clean, inline images |
| `src/extractors/index.js` | Picks the extractor by host: GitHub, Confluence, else article; generic as the fallback |
| `src/extractors/github.js` | GitHub page kinds, body selectors and titles |
| `src/extractors/confluence.js` | Confluence page id, REST API routes, DOM fallback and titles |
| `src/extractors/cleanConfluence.js` | Turns Confluence macros into plain HTML, resolves attachment URLs |
| `src/extractors/article.js` | Readability article capture for sites without their own extractor |
| `src/extractors/generic.js` | Fallback capture when no extractor finds a body |
| `src/extractors/clean.js` | Strips GitHub UI, keeps heading anchors, replaces diagrams, absolutises URLs |
| `src/extractors/inlineImages.js` | Inlines images as data URLs within the caps |
| `src/imageFetch.js` | Page fetch with the service worker fallback |
| `src/liveUpdate.js` | Live updates: site access, reading the page again by fetch, what counts as the same page |
| `src/pageSignature.js` | Fingerprint of a cleaned page, to tell whether it changed |
| `src/reader.html`, `src/reader.jsx` | Reader page entry, mounts `createReaderApp` from `client/src/ReaderRoot.jsx` |
| `src/reader.css` | Undoes Chrome's default extension page font |
| `src/extensionTrainingSource.js` | Training source backed by `chrome.storage.local`; slices with `shared/slice.js`, lists and deletes trainings, continue or re-slice |
| `src/sourceKinds.js` | Labels for page kinds and sites, the skipped images note, byte formatting |
| `src/storage.js` | Storage keys and helpers |
| `../client/src/components/Library.jsx` | The Library, shown when a training source has `capabilities.library` |
| `src/urlKey.js` | URL normalisation into storage keys |
| `src/sites.js` | Capturable-page check (any http or https page but the Web Store) and the GitHub and Confluence host checks |
| `vite.reader.config.js` | App build for the reader |
| `vite.scripts.config.js` | IIFE builds for `background.js` and `capture.js` |
