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
they come near the viewport, at the screen's pixel density.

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

**Finding the reference** (`src/citations/bibliography.ts`). LaTeX with
hyperref, which covers nearly every arXiv PDF, links each citation to a named
destination `cite.<key>` placed just above the bibliography entry. The entry
is the text in that column between its destination and the next one.

**Resolving it to arXiv** (`src/citations/resolve.ts`), cheapest first:

1. an arXiv id in the entry text (new and old style)
2. an arxiv.org link inside the entry
3. a DOI, looked up on Semantic Scholar
4. a title guessed from the entry, searched with the arXiv API

Title matches must be exact, or the cited title a prefix of the arXiv title
(bibliographies shorten titles), and the preprint may not be more than a year
newer than the cited year. Loose matching picked the wrong paper ("Long
short-term memory" → "Associative Long Short-Term Memory"). Unresolved
entries show the reference with Google Scholar and arXiv search links.

### Measured on real papers

Every citation link was followed in five arXiv papers (December 2026):

| Paper | Citations | Entries read | arXiv id in entry | Has DOI | Title only | Nothing usable |
| --- | --- | --- | --- | --- | --- | --- |
| Attention (1706.03762) | 40 | 40 | 22 | 0 | 18 | 0 |
| BERT (1810.04805) | 56 | 56 | 10 | 1 | 44 | 1 |
| LoRA (2106.09685) | 62 | 62 | 25 | 5 | 32 | 0 |
| ResNet (1512.03385) | 50 | 50 | 9 | 0 | 38 | 3 |
| GPT-3 (2005.14165) | 144 | 144 | 77 | 0 | 63 | 4 |

Title search, run end to end: Attention resolved 9 of 18 title-only entries,
BERT 23 of 44, every match checked correct. Most misses are papers that are
not on arXiv (LSTM, GloVe, ImageNet, Penn Treebank, SemEval tasks).

**Server** (`server/api.ts`, mounted by `vite.config.ts`). arXiv sends no CORS
headers, so PDFs and lookups go through the dev server:

| Route | Purpose |
| --- | --- |
| `GET /api/arxiv/<id>.pdf` | serves `fixtures/arxiv/`, then `.cache/arxiv/`, then downloads from arxiv.org and caches |
| `GET /api/resolve/title?q=` | arXiv API title search, rate-limited to one call per 3 s |
| `GET /api/resolve/doi?doi=` | Semantic Scholar DOI lookup |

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

## Known limits and next steps

- Citations are found only through hyperref's `cite.*` destinations. PDFs
  without them (Word, some publishers) need text matching of `[12]` or
  `(Author, 2020)` against the bibliography.
- A bibliography entry continuing into the next column or page is truncated.
- Titles with hyphenated words ("Pre-training") can miss in arXiv search;
  a phrase query would fix that.
- Semantic Scholar rate-limits unauthenticated clients, so DOI lookups can fail
  under load.
- Every page keeps its canvas once rendered; very long documents will want
  far-away pages released.
