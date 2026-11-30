#!/usr/bin/env python3
"""Score saved synthetic invoice Docling JSON, offline. Never calls a service.

PASS is limited to the physical tables/printed totals in the named fixture.
Semantic joining of a continued invoice item is assessed separately and is not
inferred from a successful conversion, confidence score, or matching grand total.
Python JSON integers preserve Docling's UInt64 origin hash without JS rounding.
"""
import argparse
import copy
import hashlib
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def layout_text(value):
    # Only layout whitespace; no case, punctuation, CJK-space, decimal, currency,
    # Unicode compatibility, or number normalization can repair a wrong value.
    return re.sub(r'[ \t\r\n]+', ' ', value).strip(' \t\r\n') if isinstance(value, str) else None


def integer(value):
    return isinstance(value, int) and not isinstance(value, bool)


def top_left(box, height):
    if not isinstance(box, dict) or not all(isinstance(box.get(k), (int, float)) and math.isfinite(box[k]) for k in ['l', 't', 'r', 'b']):
        return None
    if box.get('coord_origin') == 'TOPLEFT':
        result = [box['l'], box['t'], box['r'], box['b']]
    elif box.get('coord_origin') == 'BOTTOMLEFT':
        result = [box['l'], height - box['t'], box['r'], height - box['b']]
    else:
        return None
    return result if result[0] <= result[2] and result[1] <= result[3] else None


def inside(box, container, tolerance=2):
    return box[0] >= container[0] - tolerance and box[1] >= container[1] - tolerance and box[2] <= container[2] + tolerance and box[3] <= container[3] + tolerance


def iou(a, b):
    overlap = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    area = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap
    return overlap / area if area else 0


def score(expected, raw):
    issues, details, table_reports, unsupported = [], [], [], []
    geo_warnings, representation_notes = [], []
    def issue(code, **data):
        issues.append({'code': code, **data})
    doc = raw.get('document', {}).get('json_content') if isinstance(raw, dict) else None
    physical_item_rows = {}
    for table in expected['tables']:
        for cell in table['cells']:
            if cell['itemId']:
                physical_item_rows.setdefault(cell['itemId'], set()).add((table['id'], table['page'], cell['row']))
    needs_item_join = any(len(rows) > 1 for rows in physical_item_rows.values())
    base = {'schemaVersion': 'invoice-extraction-score/1', 'fixtureId': expected['fixtureId'],
            'scope': 'physical_table_cells_and_explicit_printed_total',
            'serviceStatus': raw.get('status') if isinstance(raw, dict) else None,
            'confidenceUsedForAcceptance': False, 'textComparison': 'exact_or_ASCII_layout_whitespace_only',
            'bboxPolicy': 'additional containment check; expected full-cell bbox vs extracted text bbox; 2pt tolerance',
            'semanticItemJoining': {'status': 'NOT_ASSESSED' if needs_item_join else 'NOT_REQUIRED_FOR_SINGLE_PHYSICAL_ROW',
                                    'expectedContinuations': expected.get('crossPageContinuations', []),
                                    'expectedPhysicalRows': {item: [{'tableId': row[0], 'page': row[1], 'row': row[2]} for row in sorted(rows)] for item, rows in physical_item_rows.items()},
                                    'claim': 'Physical matches do not establish a semantic cross-page item join.'},
            'issues': issues, 'unsupported': unsupported, 'geometryWarnings': geo_warnings, 'representationNotes': representation_notes, 'tables': table_reports, 'cells': details}
    if not isinstance(doc, dict) or not isinstance(doc.get('tables'), list):
        unsupported.append({'code': 'missing_docling_document_or_tables'})
        return {**base, 'classification': 'UNSUPPORTED', 'physicalTablesStatus': 'UNSUPPORTED'}
    base['doclingSchema'] = {'name': doc.get('schema_name'), 'version': doc.get('version')}
    base['doclingOrigin'] = {**doc.get('origin', {}), 'binary_hash': str(doc.get('origin', {}).get('binary_hash'))}
    if raw.get('status') != 'success' or raw.get('errors'):
        issue('service_not_complete', status=raw.get('status'), errors=raw.get('errors'))
    pages = doc.get('pages', {})
    if not isinstance(pages, dict):
        unsupported.append({'code': 'unsupported_pages_schema'})
        return {**base, 'classification': 'UNSUPPORTED', 'physicalTablesStatus': 'UNSUPPORTED'}
    if len(pages) != expected['pageCount']:
        issue('page_count', expected=expected['pageCount'], actual=len(pages))
    for page_number in range(1, expected['pageCount'] + 1):
        page = pages.get(str(page_number), {})
        size = page.get('size', {})
        if any(not isinstance(size.get(key), (int, float)) or abs(size[key] - expected['pageDimensionsPoints'][i]) > 0.1 for i, key in enumerate(['width', 'height'])):
            issue('page_dimensions', page=page_number, expected=expected['pageDimensionsPoints'], actual=size)
    actual_tables = doc['tables']
    if len(actual_tables) != len(expected['tables']):
        issue('table_count', expected=len(expected['tables']), actual=len(actual_tables))
    used_tables = set()
    for target in expected['tables']:
        # Corpus has one physical table per page. Matching by page cannot use
        # convenient cell texts to rescue a swapped row or a missing table.
        candidates = []
        for index, table in enumerate(actual_tables):
            if not isinstance(table, dict):
                issue('invalid_table', index=index)
                continue
            table_pages = {p.get('page_no') for p in table.get('prov', []) if isinstance(p, dict)}
            if table_pages == {target['page']} and index not in used_tables:
                candidates.append((index, table))
            elif target['page'] in table_pages and len(table_pages) > 1:
                unsupported.append({'code': 'multipage_table_requires_per_cell_page_binding', 'tableRef': table.get('self_ref'), 'pages': sorted(table_pages)})
        if len(candidates) != 1:
            issue('table_page_binding', tableId=target['id'], page=target['page'], candidates=len(candidates))
            continue
        index, table = candidates[0]
        used_tables.add(index)
        actual = table.get('data', {})
        raw_cells = actual.get('table_cells')
        table_report = {'expectedTableId': target['id'], 'actualTableRef': table.get('self_ref'), 'page': target['page'],
                        'expectedRows': target['rowCount'], 'actualRows': actual.get('num_rows'),
                        'expectedColumns': target['columnCount'], 'actualColumns': actual.get('num_cols'),
                        'expectedCellCount': len(target['cells']), 'actualCellCount': len(raw_cells) if isinstance(raw_cells, list) else None}
        table_reports.append(table_report)
        if actual.get('num_rows') != target['rowCount'] or actual.get('num_cols') != target['columnCount']:
            issue('table_dimensions', tableId=target['id'], expected=[target['rowCount'], target['columnCount']], actual=[actual.get('num_rows'), actual.get('num_cols')])
        if not isinstance(raw_cells, list):
            unsupported.append({'code': 'missing_table_cells', 'tableId': target['id']})
            continue
        height = pages.get(str(target['page']), {}).get('size', {}).get('height')
        table_box = top_left(table.get('prov', [{}])[0].get('bbox'), height) if isinstance(height, (int, float)) else None
        table_report['tableBboxTopLeft'] = table_box
        table_report['tableBboxIoU'] = iou(table_box, target['bbox']) if table_box else None
        if not table_box:
            geo_warnings.append({'code': 'table_bbox_unavailable', 'tableId': target['id']})
        elif table_report['tableBboxIoU'] < 0.8:
            geo_warnings.append({'code': 'table_bbox_misaligned', 'tableId': target['id'], 'iou': table_report['tableBboxIoU']})
        keyed, occupied = {}, {}
        for cell_index, value in enumerate(raw_cells):
            if not isinstance(value, dict):
                issue('invalid_cell', tableId=target['id'], cellIndex=cell_index)
                continue
            keys = ['start_row_offset_idx', 'end_row_offset_idx', 'start_col_offset_idx', 'end_col_offset_idx']
            bounds = [value.get(k) for k in keys]
            if not all(integer(v) for v in bounds):
                issue('invalid_cell_bounds', tableId=target['id'], cellIndex=cell_index, bounds=bounds)
                continue
            r0, r1, c0, c1 = bounds
            if not (0 <= r0 < r1 <= target['rowCount'] and 0 <= c0 < c1 <= target['columnCount']) or value.get('row_span') != r1 - r0 or value.get('col_span') != c1 - c0:
                issue('invalid_cell_span', tableId=target['id'], cellIndex=cell_index, bounds=bounds)
            key = (r0, c0)
            if key in keyed:
                issue('duplicate_cell_start', tableId=target['id'], row=r0 + 1, column=c0 + 1)
            keyed.setdefault(key, []).append((cell_index, value))
            # Bound iteration to the expected fixture grid even for malformed JSON.
            for row in range(max(0, r0), min(target['rowCount'], r1)):
                for col in range(max(0, c0), min(target['columnCount'], c1)):
                    if (row, col) in occupied:
                        issue('overlapping_cell_slots', tableId=target['id'], row=row + 1, column=col + 1)
                    occupied[row, col] = cell_index
        # Docling table_cells is sparse: its computed grid may preserve explicit
        # empty slots. Do not mistake that representation for a missing number,
        # and do not use grid-only NONEMPTY content to hide a table_cells loss.
        grid, empty_slots = actual.get('grid'), {}
        valid_grid_shape = isinstance(grid, list) and len(grid) == target['rowCount'] and all(isinstance(row, list) and len(row) == target['columnCount'] for row in grid)
        if valid_grid_shape:
            for row, values in enumerate(grid):
                for col, value in enumerate(values):
                    if not isinstance(value, dict):
                        issue('invalid_grid_cell', tableId=target['id'], row=row + 1, column=col + 1)
                        continue
                    bounds = [value.get(k) for k in ['start_row_offset_idx', 'end_row_offset_idx', 'start_col_offset_idx', 'end_col_offset_idx']]
                    if not all(integer(v) for v in bounds):
                        issue('invalid_grid_bounds', tableId=target['id'], row=row + 1, column=col + 1)
                        continue
                    r0, r1, c0, c1 = bounds
                    if not (r0 <= row < r1 and c0 <= col < c1) or value.get('row_span') != r1 - r0 or value.get('col_span') != c1 - c0:
                        issue('grid_slot_binding', tableId=target['id'], row=row + 1, column=col + 1, bounds=bounds)
                        continue
                    refs = keyed.get((r0, c0), [])
                    if refs:
                        if len(refs) != 1 or any(refs[0][1].get(k) != value.get(k) for k in ['text', 'row_span', 'col_span', 'end_row_offset_idx', 'end_col_offset_idx', 'column_header']):
                            issue('grid_raw_cell_disagreement', tableId=target['id'], row=row + 1, column=col + 1)
                    elif value.get('text') == '' and [r0, r1, c0, c1] == [row, row + 1, col, col + 1]:
                        empty_slots[(row, col)] = value
                    else:
                        issue('nonempty_grid_cell_absent_from_raw_cells', tableId=target['id'], row=row + 1, column=col + 1, actual=value.get('text'))
        else:
            representation_notes.append({'code': 'computed_grid_unavailable_or_wrong_shape', 'tableId': target['id']})
        full_slots = set(occupied) | set(empty_slots)
        table_report['rawOccupiedSlots'] = len(occupied)
        table_report['computedEmptySlots'] = [{'row': r + 1, 'column': c + 1} for r, c in sorted(empty_slots)]
        table_report['fullGridSlots'] = len(full_slots)
        if len(full_slots) != target['rowCount'] * target['columnCount']:
            issue('missing_grid_slots', tableId=target['id'], expected=target['rowCount'] * target['columnCount'], actual=len(full_slots))
        expected_empty_starts = {(c['row'] - 1, c['column'] - 1) for c in target['cells'] if c['text'] == '' and c['rowSpan'] == c['columnSpan'] == 1}
        accepted_sparse = set(empty_slots) & expected_empty_starts
        if len(raw_cells) + len(accepted_sparse) != len(target['cells']):
            issue('cell_count', tableId=target['id'], expected=len(target['cells']), actualRaw=len(raw_cells), expectedEmptyInGridOnly=len(accepted_sparse))
        if accepted_sparse:
            representation_notes.append({'code': 'expected_blank_cells_in_grid_only', 'tableId': target['id'], 'positions': [{'row': r + 1, 'column': c + 1} for r, c in sorted(accepted_sparse)], 'meaning': 'Explicit computed empty slots, not extracted text or verified blank-page imagery.'})
        expected_starts = {(c['row'] - 1, c['column'] - 1) for c in target['cells']}
        for start in keyed.keys() - expected_starts:
            issue('unexpected_cell_start', tableId=target['id'], row=start[0] + 1, column=start[1] + 1)
        for cell in target['cells']:
            at = (cell['row'] - 1, cell['column'] - 1)
            record = {'expectedCellId': cell['id'], 'tableId': target['id'], 'page': target['page'], 'row': cell['row'], 'column': cell['column'],
                      'itemId': cell['itemId'], 'field': cell['field'], 'expectedText': cell['text'], 'expectedSpan': [cell['rowSpan'], cell['columnSpan']]}
            matches = keyed.get(at, [])
            record['representation'] = 'table_cells'
            if not matches and at in accepted_sparse:
                matches = [(None, empty_slots[at])]
                record['representation'] = 'data.grid_empty_slot'
            if len(matches) != 1:
                issue('missing_or_duplicate_expected_cell', cellId=cell['id'], matches=len(matches))
                details.append({**record, 'textStatus': 'MISSING_OR_DUPLICATE'})
                continue
            cell_index, value = matches[0]
            raw_text = value.get('text')
            text_status = 'EXACT' if raw_text == cell['text'] else 'LAYOUT_WHITESPACE_ONLY' if layout_text(raw_text) == layout_text(cell['text']) else 'WRONG'
            span = [value.get('row_span'), value.get('col_span')]
            expected_header = cell['role'] == 'header'
            record.update(actualIndex=cell_index, actualText=raw_text, textStatus=text_status, actualSpan=span,
                          expectedColumnHeader=expected_header, actualColumnHeader=value.get('column_header'))
            if text_status == 'WRONG':
                issue('wrong_cell_text', cellId=cell['id'], itemId=cell['itemId'], field=cell['field'], expected=cell['text'], actual=raw_text)
            if span != record['expectedSpan']:
                issue('wrong_merged_range', cellId=cell['id'], expected=record['expectedSpan'], actual=span)
            if value.get('column_header') is not expected_header:
                issue('wrong_header_role', cellId=cell['id'], expected=expected_header, actual=value.get('column_header'))
            box = top_left(value.get('bbox'), height) if isinstance(height, (int, float)) else None
            record['bboxTopLeft'] = box
            record['bboxInsideExpectedCell'] = inside(box, cell['bbox']) if box else None
            if layout_text(cell['text']) and box is None:
                geo_warnings.append({'code': 'cell_bbox_unavailable', 'cellId': cell['id']})
            elif box and not record['bboxInsideExpectedCell']:
                geo_warnings.append({'code': 'cell_bbox_outside_expected_cell', 'cellId': cell['id'], 'expected': cell['bbox'], 'actual': box})
            details.append(record)
    if len(used_tables) != len(actual_tables):
        issue('unmatched_extracted_tables', count=len(actual_tables) - len(used_tables))
    texts = doc.get('texts', [])
    total_label = 'AMOUNT DUE: ' + expected['declaredTotals']['amountDue']['raw']
    total_matches = [t for t in texts if isinstance(t, dict) and layout_text(t.get('text')) == total_label]
    fragments = []
    if not total_matches:
        for first, second in zip(texts, texts[1:]):
            if not isinstance(first, dict) or not isinstance(second, dict) or layout_text(str(first.get('text', '')) + ' ' + str(second.get('text', ''))) != total_label:
                continue
            a, b = first.get('prov', []), second.get('prov', [])
            if len(a) != 1 or len(b) != 1 or a[0].get('page_no') != b[0].get('page_no'):
                continue
            height = pages.get(str(a[0]['page_no']), {}).get('size', {}).get('height')
            if not isinstance(height, (int, float)):
                continue
            ax, bx = top_left(a[0].get('bbox'), height), top_left(b[0].get('bbox'), height)
            if not ax or not bx:
                continue
            vertical_overlap = max(0, min(ax[3], bx[3]) - max(ax[1], bx[1]))
            aligned = vertical_overlap >= .7 * min(ax[3] - ax[1], bx[3] - bx[1])
            if aligned and bx[0] >= ax[0] and -20 <= bx[0] - ax[2] <= 30:
                fragments.append({'parts': [{'ref': t.get('self_ref'), 'text': t.get('text'), 'prov': t.get('prov')} for t in [first, second]], 'status': 'PARTIAL', 'reason': 'Exact label/currency and digits survived as separate adjacent aligned blocks; no single quoted total field.'})
    base['printedTotal'] = {'expected': total_label, 'matches': [{'ref': t.get('self_ref'), 'text': t.get('text'), 'prov': t.get('prov')} for t in total_matches], 'fragmentedCandidates': fragments, 'status': 'PASS' if len(total_matches) == 1 else 'PARTIAL' if len(fragments) == 1 else 'FAIL'}
    if len(total_matches) != 1 and len(fragments) != 1:
        issue('explicit_total_missing_or_duplicated', expected=total_label, count=len(total_matches))
    # Field bindings come from fixture coordinates, never global string lookup.
    base['itemFieldBindings'] = [{k: c[k] for k in ['itemId', 'field', 'expectedCellId', 'page', 'row', 'column', 'expectedText', 'actualText', 'textStatus'] if k in c}
                                for c in details if c['itemId']]
    physical_issues = [x for x in issues if x['code'] != 'explicit_total_missing_or_duplicated']
    physical = 'FAIL' if physical_issues else 'UNSUPPORTED' if unsupported else 'PASS'
    base.update(physicalTablesStatus=physical, classification='FAIL' if issues else 'UNSUPPORTED' if unsupported else 'PARTIAL' if geo_warnings or fragments or needs_item_join else 'PASS',
                summary={'expectedCells': sum(len(t['cells']) for t in expected['tables']), 'matchedCells': sum(c['textStatus'] in ['EXACT', 'LAYOUT_WHITESPACE_ONLY'] for c in details),
                         'exactTextCells': sum(c['textStatus'] == 'EXACT' for c in details), 'layoutWhitespaceOnlyCells': sum(c['textStatus'] == 'LAYOUT_WHITESPACE_ONLY' for c in details),
                         'issues': len(issues), 'geometryWarnings': len(geo_warnings), 'unsupported': len(unsupported)})
    return base


def self_test(expected, raw):
    """Adversarial oracle checks on a copy; never mutate saved service output."""
    passed = []
    assert score(expected, raw)['classification'] == 'PASS', 'Self-test requires the passing baseline fixture.'
    def probe(name, edit, code, classification='FAIL'):
        altered = copy.deepcopy(raw)
        edit(altered)
        result = score(expected, altered)
        assert result['classification'] == classification, (name, result['classification'])
        assert any(x['code'] == code for x in result['issues'] + result['geometryWarnings']), name
        passed.append(name)
    cells = lambda r: r['document']['json_content']['tables'][0]['data']['table_cells']
    def swap_prices(r):
        a, b = cells(r)[10], cells(r)[16]
        a['text'], b['text'] = b['text'], a['text']
    probe('duplicate_amount_does_not_hide_swapped_unit_prices', swap_prices, 'wrong_cell_text')
    probe('dropped_cell', lambda r: cells(r).pop(), 'cell_count')
    probe('duplicate_cell', lambda r: cells(r).append(copy.deepcopy(cells(r)[0])), 'duplicate_cell_start')
    probe('header_reclassified_data', lambda r: cells(r)[0].update(column_header=False), 'wrong_header_role')
    probe('false_merged_range', lambda r: cells(r)[0].update(col_span=2, end_col_offset_idx=2), 'overlapping_cell_slots')
    probe('number_changed', lambda r: cells(r)[8].update(text='100'), 'wrong_cell_text')
    probe('currency_changed', lambda r: cells(r)[4].update(text='Unit price EUR'), 'wrong_cell_text')
    probe('bbox_wrong_row', lambda r: cells(r)[8]['bbox'].update(t=310, b=319), 'cell_bbox_outside_expected_cell', 'PARTIAL')
    probe('missing_explicit_total', lambda r: r['document']['json_content']['texts'].__setitem__(6, {'text': '280.00'}), 'explicit_total_missing_or_duplicated')
    # Roundtrip preserves the actual unsigned 64-bit origin integer exactly.
    value = raw['document']['json_content']['origin']['binary_hash']
    assert json.loads(json.dumps(raw))['document']['json_content']['origin']['binary_hash'] == value
    passed.append('python_uint64_exact_roundtrip')
    return {'status': 'PASS', 'count': len(passed), 'checks': passed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected', required=True, type=Path)
    parser.add_argument('--result', required=True, type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    expected = json.loads(args.expected.read_text(encoding='utf-8'))
    raw = json.loads(args.result.read_text(encoding='utf-8'))
    report = score(expected, raw)
    input_path = args.result.parent / 'input.json'
    recorded = json.loads(input_path.read_text(encoding='utf-8')) if input_path.exists() else None
    original = ROOT / expected['pdfFile']
    binding = {'originalPdfSha256': sha(original) if original.is_file() else None, 'expectedPdfSha256': expected['pdfSha256'],
               'recordedRequestSha256': recorded.get('sha256') if isinstance(recorded, dict) else None,
               'recordedFilename': recorded.get('filename') if isinstance(recorded, dict) else None,
               'returnedFilename': raw.get('document', {}).get('filename'), 'status': 'PASS'}
    if not (binding['originalPdfSha256'] == binding['expectedPdfSha256'] == binding['recordedRequestSha256'] and binding['recordedFilename'] == original.name and binding['returnedFilename'] == original.name and raw.get('document', {}).get('json_content', {}).get('origin', {}).get('filename') == original.name):
        binding['status'] = 'FAIL'
        report['classification'] = 'FAIL'
        report['issues'].append({'code': 'fixture_request_hash_binding', **binding})
    report['sourceBinding'] = binding
    report['provenance'] = {'resultFile': str(args.result.resolve()), 'resultSha256': sha(args.result), 'expectedFile': str(args.expected.resolve()),
                            'expectedSha256': sha(args.expected), 'scorerSha256': sha(__file__), 'networkCalls': 0, 'modelCalls': 0}
    if args.self_test:
        report['scorerSelfTest'] = self_test(expected, raw)
    destination = args.output or ROOT / 'output/ingestion/verification' / (args.result.parent.name + '.json')
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'fixtureId': report['fixtureId'], 'classification': report['classification'], 'summary': report.get('summary'),
                      'semanticItemJoining': report['semanticItemJoining']['status'], 'report': str(destination), 'sha256': sha(destination)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
