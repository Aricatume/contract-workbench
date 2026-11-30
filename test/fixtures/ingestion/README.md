# Synthetic invoice ground truth

These fixtures contain invented parties, goods and amounts. They are not user
documents, payable invoices, legal classifications, or evidence of extraction
accuracy. PDFs and page PNGs are generated into ignored
`output/ingestion/fixtures/`; the expected JSON files here are reproducible test
inputs and contain the PDF hashes.

Generate all six fixtures with the bundled Python:

```sh
/Users/aricatume/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3 scripts/generate-invoice-fixtures.py
```

The generator uses ReportLab, pypdf and Pillow, and renders with bundled
`pdftoppm` when available. `--pdftoppm PATH` selects another explicit renderer.
`--baseline-only` creates and renders just the ordinary invoice. The optional
RU/EN/ZH fixture embeds the existing Arial Unicode font; `--unicode-font PATH`
can select that font explicitly. No dependency installation or network call is
performed. Missing Unicode font skips only fixture 06, not the English corpus.

| Fixture | Distinguishing condition |
| --- | --- |
| 01 | Ordinary three-line invoice, six columns |
| 02 | Pixel-identical to 01; PDF text drawing order is column-major |
| 03 | Horizontal and vertical merged cells, multiline headers, description across two physical rows, an intentionally blank unit |
| 04 | Two pages; repeated header and one logical item continued on page 2 |
| 05 | Clean 120 dpi raster derived from 01; deliberately no text layer |
| 06 | RU/EN/ZH description cells with embedded Unicode font |

Each `tables[].cells[]` record identifies the physical row, column, spans, text,
page and bbox. Coordinates are PDF points with the origin at the top left;
row/column indexes are one-based. The `itemId` and `field` are fixture-authored
associations for evaluation, not model prompts. `expectedLogicalItems` separates
logical goods from repeated headings and continuation rows. Preserve empty
cells: `null` means unknown and is not zero. The duplicated amount 125.00 belongs
to two different products and must not make their other values interchangeable.

The total of 280.00 USD is explicitly printed. Tax and freight are not stated;
do not fill them with zero. `arithmeticControlOnly` is a check on this synthetic
data and does not establish the meaning of another document's prices or taxes.

The generator checks page counts, bounded text fit, an empty scan text layer,
and equality of the rendered RGB pixels for 01/02. Manual review of all final
page images is recorded separately in ignored output, never claimed from these
structural checks alone. A successful result must preserve row/value/header
associations, merged ranges and continuation provenance, not merely the same
grand total. The clean synthetic scan does not cover noisy-camera OCR quality.
