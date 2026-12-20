# inline

Read cited papers without leaving the one you are reading. Click a citation
and the page splits open below that line, showing the cited paper inline, in
the spirit of Adobe Brackets' inline editors. Citations inside the inline
paper open the same way, so panels nest.

![A citation opened inline](docs/screenshot.png)

## Running it

```bash
npm install
```

```bash
npm run dev
```

Open the printed URL. The demo paper loads by default. You can also:

- type an arXiv id (`1706.03762`, `hep-th/9711200`) or a PDF URL into the toolbar
- open a local file, or drop one onto the page
- link to `?arxiv=<id>` or `?url=<pdf-url>`

Keys: <kbd>Esc</kbd> closes the innermost panel, <kbd>+</kbd> / <kbd>−</kbd>
zoom, <kbd>0</kbd> fits the width. Hovering a citation previews its entry;
the grip at a panel's bottom edge resizes it.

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
   "Phys. Rev. D 112, 103514 (2025)", "JCAP 09 (2025) 057" and the like, in
   about 45 astronomy and physics journals. Looked up with INSPIRE-HEP's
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
| 2112.04510 (Riess et al. 2022, AAS) | author-year | 170 | 114 | journal |
| astro-ph/0501171 (Eisenstein et al. 2005, no links) | author-year | 123 | 93 | journal |

What remains is mostly not on arXiv: papers before 1992 (Leavitt 1912,
Einstein 1916, Sunyaev & Zeldovich 1972), books, software, conference
proceedings, "in preparation".

Every reference list of 24 papers (the above, eight more astro-ph.CO
including Planck 2018 and DESI DR2, and ten from other fields) now parses
completely. Below, how the cited entries of twelve of them could be looked up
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

**Server** (`server/api.ts`, mounted by `vite.config.ts`). arXiv sends no CORS
headers, so PDFs and lookups go through the dev server:

| Route | Purpose |
| --- | --- |
| `GET /api/arxiv/<id>.pdf` | serves `fixtures/arxiv/`, then `.cache/arxiv/`, then downloads from arxiv.org and caches |
| `GET /api/resolve/title?q=` | arXiv API title search, rate-limited to one call per 3 s |
| `GET /api/resolve/doi?doi=` | DOI lookup: INSPIRE-HEP, then Semantic Scholar |
| `GET /api/resolve/journal?j=&v=&p=&y=&b=` | journal reference: INSPIRE-HEP, then the ADS link gateway for candidate bibcodes |

Lookups are cached in `.cache/resolve.json`. `npm run build` produces a static
site without these routes; deploying needs an equivalent proxy (for example a
small worker).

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
- In text mode, link boxes are placed by character count within each text
  run, so they can be a few pixels off.
- JCAP references giving a year instead of the month volume ("JCAP 2021,
  020") cannot be looked up by journal.
- ADS bibcodes need the right first-author initial; references starting with
  a collaboration member rather than the collaboration can miss.
- Titles with hyphenated words ("Pre-training") can miss in arXiv search;
  a phrase query would fix that.
- DOIs that INSPIRE lacks fall back to Semantic Scholar, which rate-limits
  unauthenticated clients.
- Opening a panel scrolls for a full-height panel even when lookup fails and
  the panel then shrinks to a short message.
