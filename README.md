# inline

Read cited papers without leaving the one you are reading. Click a citation
and the page splits open below that line, showing the cited paper inline, in
the spirit of Adobe Brackets' inline editors. Citations inside the inline
paper open the same way, so panels nest. Figures, equations and sections the
text refers to open inline too.

The cited paper sits in the page at full width, marked by a coloured bar that
runs down from the citation, so you can tell where it begins and ends. Each
open panel is a shade of purple, light outside to darkest inside, and
a panel opened inside another makes the panels around it grow to give it
room, shrinking back when it closes. Each
paper you open gets its own contour map behind its pages, drawn from its
arXiv id.

Hovering a citation previews the reference and the paper it resolves to, and
starts downloading that paper, so it opens at once when clicked; papers are
kept in the browser (up to 400 MB) and open instantly the next time.
Hovering "Fig. 3", "Table 1" or "Eq. (2)" shows a snapshot of it. The ☰
button opens a sidebar with the paper's contents (its PDF bookmarks, the
current section marked), the papers citing it, the history of papers you
opened, and Settings.

![A citation opened inline](docs/screenshot.png)

## Running it

### As a browser extension (for everyday reading)

```bash
npm install
```

```bash
npm run extension
```

In Chrome (or Edge, Brave), open `chrome://extensions`, turn on Developer
mode, choose "Load unpacked" and pick the `dist-extension` folder.

In Firefox (128 or later), open `about:debugging#/runtime/this-firefox`,
choose "Load Temporary Add-on…" and pick `dist-extension/manifest.json`. A
temporary add-on lasts until Firefox restarts; keeping it installed needs it
signed by Mozilla (`web-ext sign`, with an addons.mozilla.org account).
Firefox may leave site access to you: if Inline shows "Allow access", click
it, or grant it in the add-on's Permissions tab. The same build serves both
browsers. From then
on, any arxiv.org PDF link (`arxiv.org/pdf/…`) opens in Inline; the toolbar
button opens it empty. No server is needed: the extension's pages call arXiv,
INSPIRE-HEP and NASA ADS themselves, and keep lookups in local storage. The
"PDF ↗" link in Inline's toolbar opens arXiv's own PDF, without redirecting.

### As a local web app (for development)

```bash
npm install
```

```bash
npm run dev
```

Open the printed URL: it opens on the paper listing. You can also:

- type an arXiv id (`1706.03762`, `hep-th/9711200`) or a PDF URL into the toolbar
- open a local file, or drop one onto the page
- link to `?arxiv=<id>` or `?url=<pdf-url>`, or `?demo` for the demo paper
- on a phone on the same network: `npm run dev -- --host`, then open the
  printed network address

### On your phone, and in sync across devices (Firebase, no server code)

`npm run web` builds a static site (`dist-web/`) that needs no server: arXiv
PDFs, INSPIRE and Semantic Scholar are called straight from the page. (The
arXiv API cannot be, so on the site the listing and lookups use INSPIRE,
which holds all of astro-ph.CO, hep and gr-qc but not the rest of astro-ph,
and references known only to ADS get an unchecked ADS link.) Host it
anywhere; Firebase Hosting fits, since sync uses Firebase too, all on the
free Spark plan: no Cloud Functions.

1. In the [Firebase console](https://console.firebase.google.com), create a
   project (or use an existing one, such as swipe's: see below).
2. **Authentication → Sign-in method**: enable *Anonymous* (devices sign
   in without accounts; see pairing below).
3. **Firestore Database → Create database** (production mode).
4. **Project settings → Your apps → Web app**: register one and copy its
   `firebaseConfig`.
5. Deploy the site and the security rules:

   ```bash
   npm run web
   ```

   ```bash
   npx firebase-tools login
   ```

   ```bash
   npx firebase-tools use --add
   ```

   ```bash
   npx firebase-tools deploy --only hosting,firestore:rules
   ```

6. On one device, open the site's sidebar, **Settings** tab, and click **Start
   syncing**. (On Firebase Hosting the site reads the project's config
   itself, from `/__/firebase/init.json`; hosted elsewhere, paste it there.) To add another device, scan the QR code it shows
   with that device's camera (or with **Scan QR code** in its Settings tab), or
   open its link there (on a computer or in the
   extension: **Copy link**, then paste it under **Join**). To skip pasting
   the config elsewhere, bake it into the build with a `.env.local` file in
   the repository's root (not committed): `VITE_FIREBASE_CONFIG={"apiKey":…}`.

**As an app on your phone.** The site installs as an app: **⤓ Install app**
on the Papers page where the browser offers it (Chrome, Edge, Android), or
in Safari Share → Add to Home Screen. Installed, it opens full screen, starts
offline, and keeps the PDFs of papers you opened or saved for reading
offline. On an iPhone the installed app has its own storage, apart from
Safari's: pair it with **Scan QR code** in its own Sync tab.

**Deploying on every push to `main`.** `.github/workflows/deploy.yml` tests,
builds and deploys the site whenever `main` changes (or from the Actions
tab). It needs a service account allowed to deploy, stored as the GitHub
secret `FIREBASE_SERVICE_ACCOUNT_INLINE_BE09E`; Firebase's CLI makes both:

```bash
npx firebase-tools init hosting:github
```

Choose this repository; it creates the service account and uploads the
secret. Answer **No** when it offers to write workflows (this one does the
job), and delete any `.github/workflows/firebase-hosting-*.yml` it wrote all
the same. For another project, change `projectId` and the secret's name in
the workflow.

No accounts or passwords: the first device makes a random sync key, and the
QR code or link carries it, with the project's config, to the others. The
link is the key, so share it only with your own devices, and keep a copy
(**Email it to me**): if you lose every device, it brings your papers back.

Synced, under `syncs/<key>/` in Firestore: each paper's folder (Inbox, Saved,
Dismissed) with its record, the papers you opened, and your arXiv
categories. Each device fetches new papers itself when you open the listing;
a move made on one device wins over the other's inbox, and the latest move
wins between devices.

**Sharing swipe's project** (react-papers): its hosting site serves swipe, so
create a second site, `npx firebase-tools hosting:sites:create inline-<you>`,
add `"site": "inline-<you>"` to the `hosting` block of
`firebase.json`, and deploy with `--only hosting`. Do not deploy
`firestore.rules` over swipe's: add its `match /syncs/{key}/…` block to
swipe's rules instead, and enable Anonymous sign-in. Inline's data stays
under `syncs/`, apart from swipe's.

### Using it

- **Papers** (the home view, or click *inline*). New submissions in your
  arXiv categories (astro-ph.CO unless you change it in the sidebar's
  **Settings**) as cards, to triage
  the way [swipe](https://github.com/otavioalonso/swipe) does: swipe or drag
  a card right to save it, left to dismiss it; on a keyboard <kbd>j</kbd> /
  <kbd>k</kbd> to move, <kbd>s</kbd> / <kbd>d</kbd> to save or dismiss,
  <kbd>o</kbd> to open, <kbd>u</kbd> to undo. arXiv is checked when you open
  the Inbox; <kbd>r</kbd>, or pulling down at the top on a phone, checks now.
  **Read** opens the paper here, citations inline; **☆ Save** in the toolbar
  saves the paper you are reading. Your papers stay in this browser, or
  follow you across devices once you set up sync in **Settings** (see above).
- **The Inbox, by day.** Papers come under a heading per submission day
  ("Fri, Dec 18"), and a line marks where your last visit left off: above
  it, what is new since. The line follows you across devices (whichever
  you used last). Papers cross-listed from other categories are marked
  "cross-list"; **Settings** can hide them.
- **Curated** (formerly "For you"). The inbox ranked by what you saved and read: abstracts like
  your saved papers', authors you saved more than once, papers citing ones
  you saved (asked of INSPIRE once a day), less of what you dismissed. Each
  card says why ("Like: …", "Author: …", "Cites your saved papers"). It is a
  view of the inbox: a paper swiped there leaves both. The four boxes,
  ✕ Dismissed · Inbox · Curated · ★ Saved, stay in a bar at the top while the
  rest of the toolbar scrolls away; ☰ joins them there.
- **Tags.** In Saved, "+ tag" on a card ("H0 tension", "review"; the tags
  in use are offered). The chips above the cards filter by tag (the address
  keeps it), and **BibTeX** fetches the shown papers' entries to download as
  a .bib or copy. Tags sync.
- **Saved papers' news.** Once a day Inline checks your saved papers for a
  new arXiv version or a journal reference (INSPIRE's) and notes it on the
  card ("New version: v3", "Published: MNRAS 530, 12"); those papers come
  first in Saved, and the Saved box gets a dot. Opening the paper, or ×,
  clears the note. (About 60 papers a day are checked, the least recently
  checked first.)
- **`\cite`.** On every card, and beside Save while reading: copies
  `\cite{Riess:2021jrx}` with INSPIRE's key, the one in the BibTeX Inline
  exports.
- **Search.** The toolbar's one field takes an arXiv id or a PDF link to
  open (the folder in it opens a PDF from your device), or words: those
  search INSPIRE: by author (`a Riess`, or `author: Riess`), by words
  (`hubble tension cepheids`), by arXiv id, or in INSPIRE's own syntax
  (`t median statistics and a Ratra`). Most relevant first, 25 at a time as
  you scroll. Results are cards like the boxes': swipe or click to save or
  dismiss; the card stays, marked "★ Saved" or "✕ Dismissed", and papers
  already in your library show where they are. Only papers on arXiv are
  listed. It works on the web version too (no server needed).
- **Cited by** (sidebar): the papers citing the one you read (INSPIRE,
  else Semantic Scholar), newest first; a panel's **Cited by** shows those
  of the paper in it. The sidebar shows only the tabs that apply: on the
  papers page, History and Settings; Cited by only for a paper that has
  citations.
- **Highlights and notes.** Select text on a page (of the main paper or one
  in a panel): **Highlight** or **Note…**. Click a highlight (anywhere on it, or its
  marker, ✎ for a note) to write a note or **Remove highlight**. Notes show on the pages, at the top of the
  sidebar's Contents, and on the paper's card in Saved; they sync with the
  rest.
- **Where the citation points.** When the sentence citing a paper matches a
  passage of it clearly (a quoted number, a phrase), the panel offers
  **Match ↓**: it goes there, highlighted, and steps on through the other
  likely places (**Match 1/3 ›**); **Top ↑** goes back to the start. The paper
  itself always opens at its start. Citations "e.g." or in a group get no
  match.
- **Citations.** Click one to open the cited paper under the line. Panel
  actions: **Open ↗** makes it the main document (Back returns to the citing
  paper, at the same place), **BibTeX** copies its BibTeX (INSPIRE's when
  INSPIRE has the paper), **abs ↗** and **ADS ↗** link out. **‹ 2 of 5 ›**
  steps through the other places in the paper citing the same reference.
- **Hover** a citation for a card: the reference as printed, then the paper
  it resolves to (title, authors, year, journal, citations, arXiv id and
  abstract) and whether you saved or opened it before. Astronomy
  references often give only journal, volume and page, so this is the quick
  way to know what is cited. The lookup is kept: clicking afterwards is instant.
- **Figures, equations, sections.** "Fig. 3", "Eq. (12)", "Section 4.2" open
  a panel onto that place of the same paper: an equation in a small panel, a
  figure with its caption in a tall one. **Go to ↓** jumps there instead.
- **Find**: <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>F</kbd>, then <kbd>Enter</kbd> /
  <kbd>Shift</kbd>+<kbd>Enter</kbd>; searches all pages.
- **Back and forward** (toolbar ‹ ›, or the browser's) return to the exact
  place, also after "Open ↗" and "Go to ↓", and after reloading.
- <kbd>Esc</kbd> closes the innermost panel, <kbd>+</kbd> / <kbd>−</kbd> zoom,
  <kbd>0</kbd> fits the width; on a touch screen, pinch. The grip at a panel's bottom edge resizes it.
- A reference published but not on arXiv links to its NASA ADS page.

## How it works

**Rendering** (`src/viewer/PageView.ts`). Each page is its own element holding
a canvas, a pdf.js text layer (for selection) and our own link layer. pdf.js's
stock viewer is not used, as it owns the page DOM. Pages render lazily, when
they come near the viewport, at the screen's pixel density, and give their
bitmaps back once more than two screens away (a page is about 20 MB at 2x).

**Splitting** (`PageView.split`). The page becomes two clipped windows, above
and below the cut, onto two copies of its layers, with the panel between them.
The bitmap is rendered once and copied. The cut is kept in PDF coordinates, so
it follows zoom. It falls in the gap under the citation's line
(`src/viewer/cut.ts`) and runs across the full page width, so in two-column
papers it also cuts the other column.

**Panels** (`src/viewer/DocumentView.ts`, `InlinePanel.ts`). One panel per
document at a time; each panel holds a full `DocumentView`, hence nesting.
Opening animates the height while scrolling just enough to show the panel,
without moving the citation's line off screen. Switching to another citation
keeps the clicked citation still wherever the scroll position allows.

**Reading the reference list** (`src/citations/layout.ts`, `references.ts`).
Each page's text becomes lines in reading order. A page is two-column when
both halves carry text and the middle is a gutter: rarely crossed, crossed
only in a block (a wide table or figure), or with many rows starting at the
right column's margin. Full-width text and blank stretches across both
columns split a page into bands, read top to bottom. The list starts after the
last "References"-like heading (including letter-spaced small capitals);
revtex prints none, so failing that it starts at the last "[1]" followed by a
"[2]", or at the first line a citation link points to. It runs across columns
and pages until something ends it: a heading such as "Appendix", an all-capitals or
larger-font heading, or a blank of several lines. Running heads and page
numbers are skipped. Entries are split by their labels ("[12]", "12."), else by
hanging indent, else by the extra space between them. Each entry records its
first author's surname and year.

**Finding citations** (`src/citations/bibliography.ts`). Two kinds of PDF:

- *With citation links.* LaTeX with hyperref links each citation to a named
  destination `cite.<key>` a little above its entry. Anchors are matched to
  the parsed entry starting below them, at the distance most common in the
  document; some classes give every anchor the same x, so the column is only a
  tie-breaker. If the list cannot be parsed, the entry is cut out around the
  anchor instead.
- *Without links.* Word exports, converted PDFs and LaTeX without hyperref:
  6 of 12 arXiv papers from January 2024. Citations are found in the text:
  `[3]`, `[2, 5]` and `[4–6]` (each number its own link), and author-year
  forms such as `(Hebb, 1949)`, `Kingma and Ba (2015)`, `Parr, Pezzulo, &
  Friston, 2022` or `Friston et al., 2017`, including ones that wrap onto the
  next line. Only matches naming a real entry become links.

**Resolving it to arXiv** (`src/citations/resolve.ts`), cheapest first:

1. an arXiv id in the entry text: new and old style, with or without an
   "arXiv:" prefix (bare ids count when valid for their date)
2. an arxiv.org link inside the entry
3. a DOI, looked up on INSPIRE-HEP, then Semantic Scholar
4. a journal reference (`src/citations/journal.ts`): "ApJ, 648, 956",
   "Phys. Rev. D 112, 103514 (2025)", "JCAP 09 (2025) 057", "ApJ 1997, 490,
   493" and the like, in about 50 astronomy and physics journals, names
   abbreviated or written out in any case. JCAP and JHEP references giving a
   year instead of the month ("JCAP 2021, 020") are found by asking for all
   twelve months and matching the first author. Looked up with INSPIRE-HEP's
   journal search; failing that, as NASA ADS bibcodes built from year,
   journal, volume, page and first-author initial ("2022ApJ...934L...7R"),
   which ADS's public link gateway maps to arXiv without a token.
5. a title guessed from the entry, searched with the arXiv API

Astronomy references (AAS, MNRAS, A&A) seldom carry a title or an arXiv id,
so step 4 is what resolves most of them.

Titles are guessed after stripping the author list in its usual forms
("Hu, B., …, and Liu, B.", "D. P. Kingma and J. Ba.", "Tononi G.", full names)
and any year, up to the end of the sentence or the venue; quoted titles and
"Title // Venue" are taken directly. Title matches must be exact, or the cited title a prefix of the arXiv title
(bibliographies shorten titles), and the preprint may not be more than a year
newer than the cited year. Loose matching picked the wrong paper ("Long
short-term memory" → "Associative Long Short-Term Memory"). Unresolved
entries show the reference with Google Scholar and arXiv search links.

### Measured on real papers

**astro-ph.CO**, every cited entry looked up end to end (December 2026):

| Paper | Style | Cited | Resolved to arXiv | Mostly via |
| --- | --- | --- | --- | --- |
| 2612.27103 (X-ray clusters, A&A) | author-year | 56 | 52 | journal |
| 2612.26889 (cluster simulations, A&A) | author-year | 74 | 69 | journal |
| 2612.26464 (Weyl potential, revtex) | [n] | 69 | 64 | id |
| 2612.25803 (He reionization, revtex) | [n] | 54 | 51 | id |
| 2612.25715 (velocity aberration, AAS) | author-year | 77 | 57 | DOI |
| 2112.04510 (Riess et al. 2022, AAS) | author-year | 170 | 134 | journal |
| astro-ph/0501171 (Eisenstein et al. 2005, no links) | author-year | 123 | 93 | journal |

What remains is mostly not on arXiv: papers before 1992 (Leavitt 1912,
Einstein 1916, Sunyaev & Zeldovich 1972), books, software, conference
proceedings, "in preparation".

The papers above were used to develop the reader. Twelve further
astro-ph.CO papers, measured first untouched and then after fixing what they
showed (an MDPI list, plainly numbered revtex lists, lower-case journal
names, JCAP by year):

| | Cited references | Resolved to arXiv |
| --- | --- | --- |
| Before | 925 | 745 (81%) |
| After | 925 | 811 (88%) |

Every reference list of 36 papers now parses completely: 24 astro-ph.CO
(the 19 above, Planck 2018, DESI DR2 and three more) and 12 others (five
well-known machine-learning papers, seven from a January 2024 sample across
arXiv). Below, how the cited entries of twelve of them could be looked up
without the network. "How found" is links for hyperref PDFs, text for the
others.

| Paper | How found | List style | Cited entries | arXiv id | DOI | Title | Nothing usable |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Attention (1706.03762) | links | [n] | 40 | 22 | 0 | 18 | 0 |
| BERT (1810.04805) | links | hanging | 56 | 9 | 1 | 46 | 0 |
| LoRA (2106.09685) | links | hanging | 62 | 25 | 5 | 32 | 0 |
| ResNet (1512.03385) | links | [n] | 50 | 9 | 0 | 41 | 0 |
| GPT-3 (2005.14165) | links | spacing | 144 | 78 | 0 | 64 | 2 |
| 2401.00006 (ICML) | links | hanging | 41 | 11 | 0 | 30 | 0 |
| 2401.00002 (astronomy) | links | hanging | 21 | 1 | 0 | 2 | 18 |
| 2401.00004 (Word) | text | n. | 31 | 0 | 0 | 31 | 0 |
| 2401.00005 (Word) | text | n. | 24 | 0 | 0 | 24 | 0 |
| 2401.00007 (Word, APA) | text | hanging | 36 | 0 | 30 | 6 | 0 |
| 2401.00008 (IEEE) | text | [n] | 15 | 0 | 0 | 15 | 0 |
| 2401.00012 (Word) | text | [n] | 12 | 0 | 0 | 9 | 3 |

The astronomy paper's references ("Simpson, J. 2000, Space Sci. Rev., 93,
285") carry no title; journal lookups (above) now resolve them.

Title search, run end to end: Attention resolved 9 of 18 title-only entries,
BERT 23 of 44, every match checked correct. Most misses are papers that are
not on arXiv (LSTM, GloVe, ImageNet, Penn Treebank, SemEval tasks).

**Lookups** (`src/backend/lookup.ts`): the arXiv, INSPIRE-HEP, ADS and
Semantic Scholar calls, rate-limited per service, behind an injected fetch
and cache. `src/backend/index.ts` picks how they run. In the extension, in
the page itself. On the dev server, behind these routes (`server/api.ts`),
since a web page may not call services without CORS headers:

| Route | Purpose |
| --- | --- |
| `GET /api/arxiv/<id>.pdf` | serves `fixtures/arxiv/`, then `.cache/arxiv/`, then downloads from arxiv.org and caches |
| `GET /api/resolve/title?q=` | arXiv API title search, rate-limited to one call per 3 s |
| `GET /api/resolve/doi?doi=` | DOI lookup: INSPIRE-HEP, then Semantic Scholar |
| `GET /api/resolve/journal?j=&v=&p=&y=&b=&s=` | journal reference: INSPIRE-HEP, then the ADS link gateway for candidate bibcodes |
| `GET /api/paper?arxiv=` | title, first author, year, journal and citation count, for hover previews (INSPIRE-HEP, then the arXiv API) |
| `GET /api/bibtex?arxiv=` | BibTeX (INSPIRE-HEP, else built from arXiv's record) |

The dev server caches lookups in `.cache/resolve.json`. `npm run build`
produces a static site without these routes; the extension is the way to use
Inline without a server.

**Inline figures and equations** (`DocumentView.fillInternal`). An internal
link opens a panel holding a second view of the same document (sharing the
loaded PDF), scrolled to the target: equations centred; figures and tables
above their caption when hyperref put the target at the caption (no hypcap),
else from the top. Titles use the number under the link, which can differ
from hyperref's counter ("equation.2.1" printed "(1)").

## Test documents

`fixtures/src/` holds LaTeX sources; `npm run fixtures` rebuilds them with
`pdflatex` (the built PDFs are committed).

- `public/samples/demo.pdf`: a two-column paper whose seven references each
  resolve a different way, including one that cannot be resolved.
- `fixtures/arxiv/9912.00001.pdf` and `9912.00002.pdf`: papers served as if
  they were on arXiv, citing each other so panels can nest offline. `9912.*`
  ids cannot exist on arXiv (new-style ids start in 2007), so they never
  shadow real papers.
- `fixtures/test/`: papers without citation links (numeric and author-year)
  for the unit tests.

`npm test` runs the unit tests (vitest): title guessing and id extraction on
entries taken from real papers, and the reference reader on the fixtures.

## Known limits and next steps

- Superscript citations (common in Word and in medicine) are not detected.
- Character positions inside a text run (search highlights, text-mode link
  boxes) are measured in a generic serif font, so they can be slightly off in
  other fonts.
- Figure and equation references in PDFs without links ("Fig. 3" in a Word
  paper) are not detected.
- Citation counts are INSPIRE's, which counts citations from the literature it
  indexes (thorough for cosmology, partial for astronomy at large).
- The extension is tested in Chromium. Firefox support (the same build) is
  checked with `web-ext lint` (no errors) but has not been run in Firefox.
- ADS bibcodes need the right first-author initial; references starting with
  a collaboration member rather than the collaboration can miss.
- Titles with hyphenated words ("Pre-training") can miss in arXiv search;
  a phrase query would fix that.
- DOIs that INSPIRE lacks fall back to Semantic Scholar, which rate-limits
  unauthenticated clients; a refusal there counts as "not found".
- A panel opened before its lookup finishes starts at full height, and shrinks
  if the reference turns out not to be on arXiv. After a hover preview it opens
  at the right size.
- Search finds what INSPIRE holds: thorough for cosmology, hep and gr-qc,
  partial for astronomy at large. Undoing a save or dismiss of a paper that
  was not in your library leaves it dismissed (the library has no "delete",
  so a later sync cannot bring it back by mistake); dismissed papers are
  forgotten after 60 days.
