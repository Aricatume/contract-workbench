#!/usr/bin/env python3
"""Deterministic synthetic PDF fixtures. No network, model, or private input.

Use the Codex bundled Python and pdftoppm when available. The expected JSON is
fixture ground truth, not an assertion about any extractor's output quality.
"""
import argparse
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image
from pypdf import PdfReader
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'output/ingestion/fixtures'
EXPECTED = ROOT / 'test/fixtures/ingestion'
BUNDLED = Path.home() / '.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/pdftoppm'
PAGE_W, PAGE_H = A4
WIDTHS = [32, 210, 48, 40, 95, 90]
ITEMS = [
    {'id': 'item-a', 'sku': 'V-101', 'description': 'Steel valve', 'quantity': '10', 'unit': 'pcs', 'unitPrice': '12.50', 'amount': '125.00', 'currency': 'USD'},
    {'id': 'item-b', 'sku': 'S-202', 'description': 'Rubber seal kit', 'quantity': '5', 'unit': 'set', 'unitPrice': '25.00', 'amount': '125.00', 'currency': 'USD'},
    {'id': 'item-c', 'sku': 'B-303', 'description': 'Stainless bolt', 'quantity': '8', 'unit': 'pcs', 'unitPrice': '3.75', 'amount': '30.00', 'currency': 'USD'},
]


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def cell(row, column, text, *, row_span=1, column_span=1, role='data', item=None, field=None):
    return {'row': row, 'column': column, 'rowSpan': row_span, 'columnSpan': column_span,
            'text': text, 'role': role, 'itemId': item, 'field': field}


def base_cells():
    headers = ['Line', 'Item / description', 'Qty', 'Unit', 'Unit price\n(USD)', 'Amount\n(USD)']
    result = [cell(1, i + 1, value, role='header') for i, value in enumerate(headers)]
    for row, item in enumerate(ITEMS, 2):
        values = [str(row - 1), item['sku'] + ' - ' + item['description'], item['quantity'], item['unit'], item['unitPrice'], item['amount']]
        fields = ['lineNumber', 'description', 'quantity', 'unit', 'unitPrice', 'amount']
        result.extend(cell(row, col + 1, value, item=item['id'], field=fields[col]) for col, value in enumerate(values))
    return result


def start_pdf(path):
    c = canvas.Canvas(str(path), pagesize=A4, invariant=1, pageCompression=1)
    c.setTitle('Synthetic invoice extraction fixture')
    c.setAuthor('Contract Workbench synthetic test generator')
    return c


def page_header(c, page, total_pages, *, subtitle='Three-line invoice', font='Helvetica'):
    c.setFillColor(HexColor('#18314B'))
    c.setFont(font, 19)
    c.drawString(40, PAGE_H - 49, 'SYNTHETIC INVOICE')
    c.setFont(font, 10)
    c.drawString(40, PAGE_H - 68, subtitle)
    c.setFillColor(HexColor('#253547'))
    c.setFont(font, 9)
    for n, line in enumerate([
        'Invoice: SYN-2026-001     Date: 2026-11-30',
        'Seller: Example Test Components Ltd.',
        'Buyer: Example Fixture Imports LLC',
        'Currency of line prices and amounts: USD',
    ]):
        c.drawString(40, PAGE_H - 99 - n * 15, line)
    c.setStrokeColor(HexColor('#C1CDD7'))
    c.line(40, 45, PAGE_W - 40, 45)
    c.setFont('Helvetica', 8)
    c.drawString(40, 31, 'SYNTHETIC TEST DATA - NOT FOR PAYMENT')
    c.drawRightString(PAGE_W - 40, 31, f'Page {page} of {total_pages}')


def draw_table(c, cells, heights, *, table_id, page, top=650, order='row-major', font='Helvetica'):
    """Same geometry, independently selectable PDF text-paint order."""
    xs = [40]
    for width in WIDTHS:
        xs.append(xs[-1] + width)
    ys = [top]
    for height in heights:
        ys.append(ys[-1] - height)
    result = []
    for source in cells:
        row, col = source['row'] - 1, source['column'] - 1
        left, right = xs[col], xs[col + source['columnSpan']]
        upper, lower = ys[row], ys[row + source['rowSpan']]
        entry = {**source, 'id': f"{table_id}-r{source['row']}-c{source['column']}", 'page': page,
                 'bbox': [round(left, 4), round(PAGE_H - upper, 4), round(right, 4), round(PAGE_H - lower, 4)]}
        result.append(entry)
        c.setFillColor(HexColor('#E8EEF4') if source['role'] == 'header' else HexColor('#FFFFFF'))
        c.setStrokeColor(HexColor('#6E8192'))
        c.setLineWidth(0.6)
        c.rect(left, lower, right - left, upper - lower, stroke=1, fill=1)
    ordered = sorted(result, key=lambda e: (e['column'], e['row'])) if order == 'column-major' else sorted(result, key=lambda e: (e['row'], e['column']))
    c.setFillColor(HexColor('#142536'))
    for entry in ordered:
        x0, y0, x1, y1 = entry['bbox']
        size = 8.5 if entry['role'] == 'header' else 9
        c.setFont(font, size)
        lines = entry['text'].split('\n')
        if entry['text']:
            assert len(lines) * 12 + 8 <= y1 - y0, ('text height', entry)
            for n, line in enumerate(lines):
                assert pdfmetrics.stringWidth(line, font, size) <= x1 - x0 - 10, ('text width', entry, line)
                c.drawString(x0 + 5, PAGE_H - y0 - 15 - n * 12, line)
    return {'id': table_id, 'page': page, 'rowCount': len(heights), 'columnCount': len(WIDTHS),
            'bbox': [40, round(PAGE_H - top, 4), sum(WIDTHS) + 40, round(PAGE_H - ys[-1], 4)],
            'coordinateSystem': 'points_top_left', 'cells': result, 'textPaintOrder': order}


def totals(c, y=445, *, font='Helvetica'):
    c.setFillColor(HexColor('#18314B'))
    c.setFont(font, 11)
    c.drawRightString(PAGE_W - 40, y, 'AMOUNT DUE: USD 280.00')
    c.setFont(font, 9)
    c.drawString(40, y - 27, 'Two different items intentionally share the same amount: 125.00.')
    c.drawString(40, y - 42, 'Tax and freight amounts are not stated. Blank cells do not mean zero.')


def expected(name, tables, *, pages=1, notes=None):
    return {'schemaVersion': 'synthetic-invoice-ground-truth/1', 'fixtureId': name, 'synthetic': True,
            'documentClass': 'invoice', 'legalContractStatus': 'not_assessed',
            'pageCount': pages, 'pageDimensionsPoints': [round(PAGE_W, 4), round(PAGE_H, 4)],
            'tables': tables, 'expectedLogicalItems': ITEMS,
            'declaredTotals': {'amountDue': {'raw': 'USD 280.00', 'amount': '280.00', 'currency': 'USD'}, 'tax': None, 'freight': None},
            'arithmeticControlOnly': {'lineProducts': ['125.00', '125.00', '30.00'], 'sum': '280.00', 'currency': 'USD', 'notAnExtractorAcceptance': True},
            'notes': notes or [], 'extractionAcceptance': 'not_run', 'visualAcceptance': 'requires_manual_PNG_inspection'}


def save(c, name, data):
    c.save()
    path = OUT / (name + '.pdf')
    reader = PdfReader(path)
    assert len(reader.pages) == data['pageCount']
    data['pdfSha256'] = sha(path)
    data['pdfBytes'] = path.stat().st_size
    data['pdfFile'] = 'output/ingestion/fixtures/' + path.name
    data['extractableTextCharacters'] = [len(page.extract_text() or '') for page in reader.pages]
    dump(EXPECTED / (name + '.expected.json'), data)
    return data


def ordinary(name='01-ordinary-invoice', order='row-major'):
    c = start_pdf(OUT / (name + '.pdf'))
    page_header(c, 1, 1)
    table = draw_table(c, base_cells(), [38, 36, 36, 36], table_id='table-1', page=1, order=order)
    totals(c)
    return save(c, name, expected(name, [table], notes=['All values are invented synthetic test data.', 'Repeated 125.00 amounts belong to different line items.']))


def merged():
    name = '03-merged-multiline-blank'
    c = start_pdf(OUT / (name + '.pdf'))
    page_header(c, 1, 1, subtitle='Merged headers, multirow description, explicit empty cell')
    cells = [cell(1, 1, 'Line', row_span=2, role='header'), cell(1, 2, 'Goods / description', row_span=2, role='header'),
             cell(1, 3, 'Quantity', column_span=2, role='header'), cell(1, 5, 'Price and value - USD', column_span=2, role='header'),
             cell(2, 3, 'Qty', role='header'), cell(2, 4, 'Unit', role='header'), cell(2, 5, 'Per unit\nUSD', role='header'), cell(2, 6, 'Line amount\nUSD', role='header')]
    for col, value, field in [(1, '1', 'lineNumber'), (3, '10', 'quantity'), (4, 'pcs', 'unit'), (5, '12.50', 'unitPrice'), (6, '125.00', 'amount')]:
        cells.append(cell(3, col, value, row_span=2, item='item-a', field=field))
    cells += [cell(3, 2, 'V-101 - Steel valve\nBody: stainless steel', item='item-a', field='description'), cell(4, 2, 'Continuation: size DN15', item='item-a', field='description')]
    for row, item in [(5, ITEMS[1]), (6, ITEMS[2])]:
        values = [str(row - 3), item['sku'] + ' - ' + item['description'], item['quantity'], '' if row == 5 else item['unit'], item['unitPrice'], item['amount']]
        cells.extend(cell(row, col + 1, value, item=item['id'], field=['lineNumber', 'description', 'quantity', 'unit', 'unitPrice', 'amount'][col]) for col, value in enumerate(values))
    table = draw_table(c, cells, [30, 38, 42, 30, 36, 36], table_id='table-1', page=1)
    totals(c, 390)
    data = expected(name, [table], notes=['The item-a description spans physical rows 3 and 4; do not duplicate its quantity or amount.', 'Item-b unit is deliberately blank and unknown.'])
    data['expectedLogicalItems'] = [dict(item) for item in ITEMS]
    data['expectedLogicalItems'][0]['description'] = 'Steel valve\nBody: stainless steel\nContinuation: size DN15'
    data['expectedLogicalItems'][1]['unit'] = None
    return save(c, name, data)


def multipage():
    name = '04-two-page-continued-row'
    c = start_pdf(OUT / (name + '.pdf'))
    page_header(c, 1, 2, subtitle='Invoice table continues on the next page')
    cells = base_cells()[:12]  # Header plus item-a.
    cells += [cell(3, 1, '2', item='item-b', field='lineNumber'), cell(3, 2, 'S-202 - Rubber seal kit\nDescription continues on page 2', item='item-b', field='description')]
    cells += [cell(3, col, '', item='item-b', field=field) for col, field in [(3, 'quantity'), (4, 'unit'), (5, 'unitPrice'), (6, 'amount')]]
    table1 = draw_table(c, cells, [38, 36, 42], table_id='table-p1', page=1, top=230)
    c.setFont('Helvetica', 9)
    c.drawString(40, 275, 'This sparse page break is intentional test layout, not omitted content.')
    c.showPage()
    page_header(c, 2, 2, subtitle='Continued invoice - repeated table header')
    cells = base_cells()[:6]
    vals = ['', 'Continuation of S-202:\nMaterial: nitrile; size 20 mm', '5', 'set', '25.00', '125.00']
    cells += [cell(2, i + 1, value, item='item-b', field=['lineNumber', 'description', 'quantity', 'unit', 'unitPrice', 'amount'][i]) for i, value in enumerate(vals)]
    for entry in base_cells()[18:24]:
        cells.append({**entry, 'row': 3})
    table2 = draw_table(c, cells, [38, 42, 36], table_id='table-p2', page=2)
    totals(c, 480)
    data = expected(name, [table1, table2], pages=2, notes=['Repeated page-2 header is not a line item.', 'Item-b occupies two physical page rows, but is one logical item. Blank page-1 numerics are unknown, not zero.'])
    data['expectedLogicalItems'] = [dict(item) for item in ITEMS]
    data['expectedLogicalItems'][1]['description'] = 'Rubber seal kit\nMaterial: nitrile; size 20 mm'
    data['crossPageContinuations'] = [{'itemId': 'item-b', 'from': {'tableId': 'table-p1', 'row': 3}, 'to': {'tableId': 'table-p2', 'row': 2}, 'sourceEvidence': ['Description continues on page 2', 'Continuation of S-202:']}]
    return save(c, name, data)


def render(pdf, renderer):
    folder = OUT / 'renders' / pdf.stem
    folder.mkdir(parents=True, exist_ok=True)
    subprocess.run([renderer, '-r', '120', '-png', str(pdf), str(folder / 'page')], check=True, timeout=90, capture_output=True)
    return sorted(folder.glob('page-*.png'))


def scan(renderer, baseline):
    name = '05-image-only-scan'
    image = render(OUT / '01-ordinary-invoice.pdf', renderer)[0]
    c = start_pdf(OUT / (name + '.pdf'))
    c.drawImage(str(image), 0, 0, width=PAGE_W, height=PAGE_H)
    data = json.loads(json.dumps(baseline))
    data.update(fixtureId=name, notes=['Raster derived from baseline at 120 dpi; no OCR/text layer.', 'This is a clean synthetic scan, not proof of noisy real-world OCR quality.'])
    data['derivedFrom'] = {'fixtureId': '01-ordinary-invoice', 'pdfSha256': baseline['pdfSha256'], 'imageSha256': sha(image), 'dpi': 120}
    result = save(c, name, data)
    assert result['extractableTextCharacters'] == [0]
    return result


def multilingual(font_path):
    name = '06-ru-en-zh-invoice'
    pdfmetrics.registerFont(TTFont('FixtureUnicode', str(font_path)))
    c = start_pdf(OUT / (name + '.pdf'))
    page_header(c, 1, 1, subtitle='RU / EN / ZH descriptions in one invoice', font='FixtureUnicode')
    cells = base_cells()
    headers = ['№', 'Товар / Goods / 货物', 'Кол-во\nQty / 数量', 'Ед.\nUnit', 'Цена / Price\n单价 USD', 'Сумма\n金额 USD']
    for entry, label in zip(cells[:6], headers):
        entry['text'] = label
    descriptions = ['V-101 - Клапан / Steel valve / 钢阀', 'S-202 - Уплотнения / Seal kit / 密封套件', 'B-303 - Болт / Steel bolt / 螺栓']
    # Separate description lines keep mixed-script glyphs comfortably inside cells.
    descriptions = [text.replace(' / ', '\n') for text in descriptions]
    for n, description in enumerate(descriptions):
        cells[6 + n * 6 + 1]['text'] = description
    table = draw_table(c, cells, [40, 50, 50, 50], table_id='table-1', page=1, font='FixtureUnicode')
    totals(c, 420, font='FixtureUnicode')
    data = expected(name, [table], notes=['Language labels describe the synthetic fixture; no translations are inferred by the parser.', 'Exact Unicode glyphs must be visually reviewed, not accepted from text extraction alone.'])
    data['font'] = {'family': 'Arial Unicode MS', 'fileSha256': sha(font_path), 'embedded': True}
    data['expectedLogicalItems'] = [dict(item, description=description) for item, description in zip(ITEMS, descriptions)]
    return save(c, name, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline-only', action='store_true')
    parser.add_argument('--pdftoppm', default=str(BUNDLED) if BUNDLED.exists() else shutil.which('pdftoppm'))
    parser.add_argument('--unicode-font', default='/System/Library/Fonts/Supplemental/Arial Unicode.ttf')
    args = parser.parse_args()
    if not args.pdftoppm:
        raise SystemExit('pdftoppm is required to render and derive the scan fixture.')
    OUT.mkdir(parents=True, exist_ok=True)
    outputs = [ordinary()]
    if not args.baseline_only:
        outputs += [ordinary('02-column-major-identical', 'column-major'), merged(), multipage(), scan(args.pdftoppm, outputs[0])]
        if Path(args.unicode_font).is_file():
            outputs.append(multilingual(Path(args.unicode_font)))
    manifest = {'synthetic': True, 'generator': 'scripts/generate-invoice-fixtures.py', 'generatorSha256': sha(__file__), 'fixtures': []}
    for item in outputs:
        pngs = render(OUT / (item['fixtureId'] + '.pdf'), args.pdftoppm)
        manifest['fixtures'].append({'id': item['fixtureId'], 'sha256': item['pdfSha256'], 'pages': item['pageCount'], 'bytes': item['pdfBytes'],
                                    'images': [{'file': str(p.relative_to(ROOT)), 'sha256': sha(p), 'pixels': list(Image.open(p).size)} for p in pngs]})
    if not args.baseline_only:
        a = Image.open(OUT / 'renders/01-ordinary-invoice/page-1.png').convert('RGB')
        b = Image.open(OUT / 'renders/02-column-major-identical/page-1.png').convert('RGB')
        assert a.size == b.size and a.tobytes() == b.tobytes(), 'Column-major fixture must be visually identical.'
        manifest['baselineAndColumnMajorPixelsIdentical'] = True
    dump(OUT / 'manifest.json', manifest)
    print(json.dumps({'fixtures': [{'id': r['fixtureId'], 'pages': r['pageCount'], 'sha256': r['pdfSha256']} for r in outputs]}, ensure_ascii=False))


if __name__ == '__main__':
    main()
