// Offline checks for reading Excel files into slides: the XML reader, number formats, colours, and the sample workbook read end
// to end (cells, sizes, merged ranges, charts, pictures, shapes, hidden sheets, a chart sheet). Also a file whose charts have
// no saved numbers, small hand-made workbooks for the less common parts, and files that are not workbooks at all.
// No browser. Run: node scripts/check-sheet.mts
import { readFileSync } from 'node:fs';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { applyTint, cellColor, formatColor, themeColor, DEFAULT_THEME } from '../src/sheet/color.ts';
import { formatColorFor, formatValue, sanitizeFormat, sectionFor } from '../src/sheet/numfmt.ts';
import { columnPixels, parseRange, parseRef, readWorkbook, splitSheetRef, WorkbookError } from '../src/sheet/read.ts';
import { readPresentation } from '../src/sheet/pptx.ts';
import { readOfficeFile } from '../src/sheet/open.ts';
import type { Cell, Deck, Drawing, Slide } from '../src/sheet/types.ts';
import { attr, parseXml, relId } from '../src/sheet/xml.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};
const throwsWith = (fn: () => unknown, re: RegExp): boolean => {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof WorkbookError && re.test(e.message);
  }
};

// ---- the XML reader
const x = parseXml(`<?xml version="1.0"?><!-- a note --><root xmlns:r="urn:r" a="1 &amp; 2"><r:item r:id="rId7" id="plain"/><t xml:space="preserve">  a &lt;b&gt; &#x41;&#66; </t><![CDATA[<raw>]]><e/></root>`);
check('xml: elements, prefixes, entities, numeric references, CDATA and comments are read', x.local === 'root' && attr(x, 'a') === '1 & 2' && x.children[0].local === 'item' && x.children[1].text === '  a <b> AB ' && x.text === '<raw>');
check('xml: "id" finds the plain attribute, and relId finds the prefixed one, when both are there', attr(x.children[0], 'id') === 'plain' && relId(x.children[0]) === 'rId7');
check('xml: a tag that is not closed is an error, not a silent half-read', (() => {
  try {
    parseXml('<a><b></a>');
    return false;
  } catch {
    return true;
  }
})());

// ---- number formats, as Excel shows them
const fmt: [string, number | string, string][] = [
  ['$#,##0.0,,"M"', 12_400_000, '$12.4M'],
  ['0.0%', 0.41274, '41.3%'],
  ['#,##0', 1284, '1,284'],
  ['[Color10]▲ 0.0%" vs Q2";[Red]▼ 0.0%" vs Q2";0.0%" vs Q2"', 0.029, '▲ 2.9% vs Q2'],
  ['[Color10]▲ 0.0%" vs Q2";[Red]▼ 0.0%" vs Q2";0.0%" vs Q2"', -0.0027, '▼ 0.3% vs Q2'],
  ['#,##0;(#,##0)', -500, '(500)'],
  ['mmm yyyy', 46023, 'Jan 2026'],
  ['[$₹-4009] #,##0.00', 1234567.891, '₹ 1,234,567.89'],
  ['[>=1000000]0.0,,"M";[>=1000]0.0,"K";0', 4500, '4.5K'],
  ['General', 0.41273951612903226, '0.412739516'],
  ['General', 123456789012, '1.23457E+11'],
  ['@', 'text', 'text'],
  ['0.00', 'text', 'text'],
  ['this is [not a format', 3.5, '3.5'],
];
const bad = fmt.filter(([f, v, want]) => formatValue(f, v) !== want);
check('formats: currency in millions, percentages, coloured arrows, brackets, dates, rupees, conditions, General, text', bad.length === 0, bad.map(([f, v]) => `${f} ${v} -> ${formatValue(f, v)}`).join(' | '));
check('formats: symbols Excel accepts without quotes (▲) are made literal for the formatter, quoted text is left alone', sanitizeFormat('▲ 0.0%" ▼"') === '\\▲ 0.0%" ▼"');
check('formats: the section is picked by sign, and by [conditions] when there are some', sectionFor('a;b;c', 1) === 'a' && sectionFor('a;b;c', -1) === 'b' && sectionFor('a;b;c', 0) === 'c' && sectionFor('[<0]x;y', -2) === '[<0]x');
check('formats: the colour comes from the section used ([Color10] is green, [Red] red), and none when the section has none', formatColorFor('[Color10]0;[Red]-0;0', 2) === '#008000' && formatColorFor('[Color10]0;[Red]-0;0', -2) === '#FF0000' && formatColorFor('[Color10]0;[Red]-0;0', 0) === undefined);
check('formats: true and false read as Excel writes them', formatValue('General', true) === 'TRUE' && formatValue('General', false) === 'FALSE');

// ---- colours
check("colours: Excel's tint lightens and darkens (accent 1 at +40% and -25%, as Excel's palette shows them)", applyTint('#4472C4', 0.3999755851924192) === '#8FAADC' && applyTint('#4472C4', -0.249977111117893) === '#2F5597', `${applyTint('#4472C4', 0.3999755851924192)} ${applyTint('#4472C4', -0.249977111117893)}`);
check('colours: theme 0 is the background (lt1) and theme 1 the text (dk1), the other way round from the file', themeColor(DEFAULT_THEME, 0) === '#FFFFFF' && themeColor(DEFAULT_THEME, 1) === '#000000' && themeColor(DEFAULT_THEME, 4) === '#4472C4');
check('colours: [Color10] is the old palette\'s green, and an indexed 64 is "automatic"', formatColor('Color10') === '#008000' && cellColor(parseXml('<color indexed="64"/>'), DEFAULT_THEME) === undefined);

// ---- cell references and widths
check('refs: A1 references and ranges, with and without $', JSON.stringify(parseRef('$AB$12')) === '[11,27]' && JSON.stringify(parseRange('B2:P2')) === JSON.stringify({ r0: 1, c0: 1, r1: 1, c1: 15 }));
check("refs: sheet names in quotes, with an apostrophe doubled", JSON.stringify(splitSheetRef("='Q3 ''26'!$A$1:$B$2")) === JSON.stringify({ sheet: "Q3 '26", range: '$A$1:$B$2' }));
check('widths: Excel turns a stored width into pixels as Excel does (10.29 -> 72 px; 9.14, shown as 8.43, -> 64 px for Calibri 11)', columnPixels(10.28515625, 7) === 72 && columnPixels(9.140625, 7) === 64);

// ---- the sample workbook
const sampleBytes = new Uint8Array(readFileSync(new URL('../public/sample-dashboard.xlsx', import.meta.url)));
const deck = readWorkbook(sampleBytes);
const slide = (name: string): Slide => deck.slides.find((s) => s.name === name)!;
const cellAt = (s: Slide, ref: string): Cell | undefined => {
  const rc = parseRef(ref)!;
  return s.cells.find((c) => c.row === rc[0] && c.col === rc[1]);
};
check('sample: one slide per visible sheet, in the order of the tabs; the hidden sheet is left out and named', JSON.stringify(deck.slides.map((s) => s.name)) === JSON.stringify(['Dashboard', 'Regions', 'Monthly', 'Revenue trend']) && deck.skipped.length === 1 && deck.skipped[0].name === 'Lists' && /hidden/.test(deck.skipped[0].why));
const dash = slide('Dashboard');
check('sample: the KPI cards show what Excel shows ($12.4M, 41.3%, 1,284, 2.1%, $9,650)', ['B6', 'E6', 'H6', 'K6', 'N6'].map((r) => cellAt(dash, r)?.text).join(' ') === '$12.4M 41.3% 1,284 2.1% $9,650', ['B6', 'E6', 'H6', 'K6', 'N6'].map((r) => cellAt(dash, r)?.text).join(' '));
check('sample: a good change is green and a bad one red, from the number format (churn going down is good)', cellAt(dash, 'B7')?.text === '▲ 2.9% vs Q2' && cellAt(dash, 'B7')?.color === '#008000' && cellAt(dash, 'K7')?.text === '▼ 0.3% vs Q2' && cellAt(dash, 'K7')?.color === '#008000', `${cellAt(dash, 'K7')?.text} ${cellAt(dash, 'K7')?.color}`);
check("sample: an empty cell takes its fill from its column's style (the page grey round the dashboard)", dash.backgrounds[0][0] === '#F3F5F9' && dash.backgrounds[40][16] === '#F3F5F9');
check('sample: column widths and row heights in pixels (B is 72, A is 19; row 2 is 36 pt = 48 px)', dash.colX[1] === 19 && dash.colX[2] - dash.colX[1] === 72 && Math.abs(dash.rowY[2] - dash.rowY[1] - 48) < 0.01);
check('sample: merged ranges are read (the title across B2:P2, and three rows per KPI card)', dash.merges.some((m) => m.r0 === 1 && m.c0 === 1 && m.r1 === 1 && m.c1 === 15) && dash.merges.length === 17);
check('sample: the slide stops a little after the last thing on the sheet, without gridlines (the sheet hides them)', dash.width === dash.colX[dash.colX.length - 1] && dash.rowY.length - 1 === 44 && !dash.gridLines && !dash.truncated, `${dash.width} x ${dash.height}, ${dash.rowY.length - 1} rows`);
const kinds = (s: Slide): string => s.drawings.map((d) => d.kind).join(',');
check('sample: on the dashboard, four charts, the logo picture and the text box', kinds(dash) === 'picture,chart,chart,chart,chart,shape', kinds(dash));
const charts = dash.drawings.filter((d): d is Extract<Drawing, { kind: 'chart' }> => d.kind === 'chart');
check('sample: each chart is named by the heading above it, and its zoom area takes that heading in', JSON.stringify(charts.map((c) => c.label)) === JSON.stringify(['Revenue and margin by month', 'Revenue by region, Q3', 'Top products by revenue, Q3', 'New and returning customers']) && charts.every((c) => c.focus.y < c.rect.y && c.focus.y + c.focus.h === c.rect.y + c.rect.h));
const combo = charts[0].chart;
check('sample: the combination chart has revenue columns, a target line, and a margin line on a second axis on the right', combo.plots.map((p) => p.type).join(',') === 'bar,line,line' && combo.plots[2].series[0].name === 'Gross margin' && combo.axes.find((a) => a.id === combo.plots[2].valAx)?.pos === 'r' && combo.axes.find((a) => a.id === combo.plots[2].valAx)?.min === 0.3);
check('sample: chart numbers come from the numbers saved in the chart, and month labels use the axis format ("Jan")', combo.plots[0].series[0].values.join(',') === '3620000,3750000,4010000,3880000,4050000,4120000,4020000,4150000,4230000' && combo.plots[0].series[0].categories.slice(0, 3).join(',') === 'Jan,Feb,Mar');
const dough = charts[1].chart.plots[0];
check('sample: the doughnut keeps the colours set on its slices, its hole, and its percentage labels', dough.type === 'doughnut' && dough.holeSize === 55 && dough.series[0].points[0] === '#2F6FDE' && dough.series[0].points[4] === '#C8423B' && !!dough.series[0].labels?.percent);
const bars = charts[2].chart;
check('sample: the bar chart lies down, top to bottom (category axis reversed), takes its numbers from a hidden sheet, and labels its bars', bars.plots[0].dir === 'bar' && bars.axes.find((a) => a.kind === 'cat')?.reversed === true && bars.plots[0].series[0].categories[0] === 'Analytics Suite' && bars.plots[0].series[0].labels?.format === '$#,##0.0,,"M"');
check('sample: the stacked chart is stacked', charts[3].chart.plots[0].grouping === 'stacked' && charts[3].chart.plots[0].series.length === 2);
const logo = dash.drawings[0];
check('sample: the picture is a PNG, placed at column O of the title row', logo.kind === 'picture' && logo.image.type === 'image/png' && logo.rect.x > dash.colX[14] && logo.rect.y > dash.rowY[1] && logo.rect.y + logo.rect.h < dash.rowY[2] + 1);
const box = dash.drawings[5];
check('sample: the text box has its words, size, italic and centring', box.kind === 'shape' && box.text?.paragraphs[0]?.runs[0]?.text === 'Sample data: not real' && box.text.paragraphs[0].runs[0].italic && box.text.paragraphs[0].runs[0].size === 9 && box.text.paragraphs[0].align === 'ctr' && box.text.anchor === 'ctr');
const regions = slide('Regions');
check('sample: totals made by formulas show the results Excel saved, and data bars are said to be left out', cellAt(regions, 'C11')?.text === '$12,400,000' && cellAt(regions, 'E11')?.text === '-0.8%' && cellAt(regions, 'E11')?.color === '#FF0000' && regions.missing.some((m) => /conditional formatting/.test(m)));
const monthly = slide('Monthly');
check('sample: dates show in their format, and a sheet that shows gridlines keeps them', cellAt(monthly, 'A2')?.text === 'Jan 2026' && monthly.gridLines);
const trend = slide('Revenue trend');
check('sample: the chart sheet is one slide holding its chart, with its title', trend.kind === 'chartsheet' && trend.drawings.length === 1 && trend.drawings[0].kind === 'chart' && trend.drawings[0].chart.title?.text === 'Revenue against target, January to September 2026' && trend.drawings[0].chart.plots[0].type === 'area');

// ---- a chart without saved numbers: they come from the cells it points at
const files = unzipSync(sampleBytes);
const dec = new TextDecoder();
const noCache = { ...files };
for (const k of Object.keys(noCache)) {
  if (!k.startsWith('xl/charts/')) continue;
  noCache[k] = strToU8(dec.decode(noCache[k]).replace(/<c:numCache>.*?<\/c:numCache>/gs, '').replace(/<c:strCache>.*?<\/c:strCache>/gs, ''));
}
const stripped = readWorkbook(zipSync(noCache));
const c0 = (stripped.slides[0].drawings.find((d) => d.kind === 'chart') as Extract<Drawing, { kind: 'chart' }>).chart;
check('no saved numbers: the chart reads its numbers, month labels and series name from the cells instead', c0.plots[0].series[0].values.join(',') === combo.plots[0].series[0].values.join(',') && c0.plots[0].series[0].categories[0] === 'Jan' && c0.plots[0].series[0].name === 'Revenue', `${c0.plots[0].series[0].values.slice(0, 3)} ${c0.plots[0].series[0].categories.slice(0, 2)} ${c0.plots[0].series[0].name}`);

// ---- small hand-made workbooks for what the sample does not have
function book(sheetXml: string, extra: Record<string, string> = {}, sheetRels = ''): Uint8Array {
  const parts: Record<string, string> = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="One" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="veryHidden" r:id="rId1"/></sheets><definedNames>${extra['names'] ?? ''}</definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="/xl/styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="20"/><color theme="4" tint="-0.249977111117893"/><name val="Calibri"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.7999816888943144"/></patternFill></fill></fills><borders><border/></borders><cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="10" fontId="1" fillId="2" borderId="0"><alignment horizontal="center" wrapText="1"/></xf></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><r><t>Rich </t></r><r><rPr><b/></rPr><t>text</t></r><rPh><t>ignored</t></rPh></si></sst>`,
    'xl/worksheets/sheet1.xml': sheetXml,
  };
  for (const [k, v] of Object.entries(extra)) if (k !== 'names') parts[k] = v;
  if (sheetRels) parts['xl/worksheets/_rels/sheet1.xml.rels'] = sheetRels;
  return zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])));
}
const ws = (inner: string, before = ''): string => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${before}<sheetData>${inner}</sheetData>`;
const small = readWorkbook(book(ws(`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>inline</t></is></c><c r="C1" t="b"><v>1</v></c><c r="D1" t="e"><v>#DIV/0!</v></c><c r="E1" s="1"><v>0.256</v></c></row><row r="3" hidden="1"><c r="A3"><v>5</v></c></row>`, '<cols><col min="2" max="2" width="20" hidden="1" customWidth="1"/></cols>') + '</worksheet>'));
const s1 = small.slides[0];
check('hand-made: rich text is joined (phonetic runs left out), inline strings, TRUE, errors, and a built-in format (10: 0.00%)', s1 && ['A1', 'B1', 'C1', 'D1', 'E1'].map((r) => cellAt(s1, r)?.text).join('|') === 'Rich text|inline|TRUE|#DIV/0!|25.60%', s1 ? ['A1', 'B1', 'C1', 'D1', 'E1'].map((r) => cellAt(s1, r)?.text).join('|') : 'no slide');
check('hand-made: a very hidden sheet is left out like a hidden one', small.slides.length === 1 && small.skipped[0]?.name === 'Secret');
check('hand-made: a hidden column and a hidden row take no room; a column with no width set is 64 px, as in Excel', s1.colX[2] - s1.colX[1] === 0 && s1.rowY[3] - s1.rowY[2] === 0 && s1.colX[1] === 64);
check('hand-made: theme colours with tints for fills and fonts (accent 1 lightened 80%, and darkened 25%)', cellAt(s1, 'E1')?.style.fill === applyTint('#4472C4', 0.7999816888943144) && cellAt(s1, 'E1')?.style.font.color === '#2F5597' && cellAt(s1, 'E1')?.style.h === 'center' && cellAt(s1, 'E1')?.style.wrap === true);
const printed = readWorkbook(book(ws('<row r="1"><c r="A1"><v>1</v></c><c r="Z40"><v>2</v></c></row>') + '</worksheet>', { names: '<definedName name="_xlnm.Print_Area" localSheetId="0">One!$A$1:$C$5</definedName>' }));
check('hand-made: a print area, when the sheet has one, is the slide', printed.slides[0].colX.length - 1 === 3 && printed.slides[0].rowY.length - 1 === 5);
const big = readWorkbook(book(ws(Array.from({ length: 400 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c><c r="BZ${i + 1}"><v>1</v></c></row>`).join('')) + '</worksheet>'));
check('hand-made: a big data sheet is cut to fit a slide, and says so', big.slides[0].truncated && big.slides[0].rowY.length - 1 <= 300 && big.slides[0].colX.length - 1 <= 60);
const tableBook = readWorkbook(book(ws('<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="B2"><v>1</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>y</t></is></c><c r="B3"><v>2</v></c></row>') + '<tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>', { 'xl/tables/table1.xml': '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ref="A1:B3" headerRowCount="1"><tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>' }, '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>'));
const tb = tableBook.slides[0];
check('hand-made: a table (Insert > Table) gets its style: accent-coloured header in white bold, banded rows', tb.backgrounds[0][0] === DEFAULT_THEME[4] && cellAt(tb, 'A1')?.style.font.bold === true && cellAt(tb, 'A1')?.style.font.color === '#FFFFFF' && tb.backgrounds[1][0] !== undefined && tb.backgrounds[2][0] === undefined, `${tb.backgrounds[0][0]} ${tb.backgrounds[1][0]} ${tb.backgrounds[2][0]}`);

// ---- files that are not workbooks
check('not a workbook: plain text is refused with a plain reason', throwsWith(() => readWorkbook(strToU8('hello')), /not a \.pptx or \.xlsx file/));
check('not a workbook: an old .xls or .ppt (or a password-protected file) says to save it as .pptx or .xlsx', throwsWith(() => readWorkbook(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), /save it as \.pptx or \.xlsx/));
check('not a workbook: a zip without a workbook in it says so', throwsWith(() => readWorkbook(zipSync({ 'word/document.xml': strToU8('<w/>') })), /no workbook/));
check('not a workbook: a damaged zip is refused, not crashed on', throwsWith(() => readWorkbook(sampleBytes.slice(0, 4000)), /could not be opened|no workbook/));

// ---- PowerPoint: the sample deck (public/sample-deck.pptx, made by scripts/build-sample-deck.py)
const deckBytes = new Uint8Array(readFileSync(new URL('../public/sample-deck.pptx', import.meta.url)));
const pres = readPresentation(deckBytes);
check('pptx: one slide per slide that is not hidden, named by its title; the hidden one is left out and named', pres.slides.length === 8 && pres.slides[1].name === 'What shipped this quarter' && pres.skipped.length === 1 && /hidden/.test(pres.skipped[0].why), `${pres.slides.length}: ${pres.slides.map((x) => x.name).join(' | ')}`);
check('pptx: the slide size comes from the file (16:9, 13.33 x 7.5 inches = 1280 x 720 pixels)', Math.round(pres.slides[0].width) === 1280 && Math.round(pres.slides[0].height) === 720);
// placeholder inheritance: slide 2's title has no position of its own; the layout's has none either; the master's does
const pz = unzipSync(deckBytes);
const px = (xml: string): string => dec.decode(pz[xml]);
const slide2 = px('ppt/slides/slide2.xml');
const masterXml = px('ppt/slideMasters/slideMaster1.xml');
const titleSp = /<p:sp>(?:(?!<\/p:sp>).)*?type="title"(?:(?!<\/p:sp>).)*?<\/p:sp>/s.exec(masterXml)?.[0] ?? '';
const off = /<a:off x="(\d+)" y="(\d+)"\/>/.exec(titleSp);
const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(titleSp);
const titleSize = Number(/<p:titleStyle>.*?sz="(\d+)"/s.exec(masterXml)?.[1] ?? 0) / 100;
const t2 = pres.slides[1].drawings.find((x) => x.name === 'Title 1');
check("pptx: a title placeholder with no position of its own takes the master's position (through its layout)", !/<p:sp>(?:(?!<\/p:sp>).)*type="title"(?:(?!<\/p:sp>).)*<a:xfrm/s.test(slide2) && !!off && !!ext && t2?.kind === 'shape' && Math.abs(t2.rect.x - Number(off![1]) / 9525) < 0.5 && Math.abs(t2.rect.y - Number(off![2]) / 9525) < 0.5 && Math.abs(t2.rect.w - Number(ext![1]) / 9525) < 0.5, t2 ? JSON.stringify(t2.rect) : 'no title');
check("pptx: and the master's title style: its size and centring", t2?.kind === 'shape' && t2.text?.paragraphs[0].runs[0].size === titleSize && titleSize === 44 && t2.text?.paragraphs[0].align === 'ctr');
const body2 = pres.slides[1].drawings.find((x) => x.kind === 'shape' && x.name.startsWith('Content'));
const bp = body2?.kind === 'shape' ? body2.text?.paragraphs ?? [] : [];
check("pptx: body text takes the master's bullets and sizes by level (• 32 pt, then – 28 pt, indented further)", bp.length === 5 && bp[0].bullet?.char === '•' && bp[1].bullet?.char === '–' && bp[0].runs[0].size === 32 && bp[1].runs[0].size === 28 && bp[1].marL > bp[0].marL, JSON.stringify(bp.map((p) => [p.bullet?.char, p.runs[0]?.size, Math.round(p.marL)])));
const s3 = pres.slides[2].drawings;
const tile = s3.find((x) => x.name === 'Rounded Rectangle 2');
check('pptx: a KPI tile: a rounded box with its fill, outline and centred text (48 pt bold number, 16 pt label)', tile?.kind === 'shape' && tile.geometry === 'roundRect' && tile.paint.color === '#FFFFFF' && tile.line?.color === '#D9DEE7' && tile.text?.paragraphs[0].runs[0].text === '14' && tile.text?.paragraphs[0].runs[0].size === 48 && tile.text.paragraphs[0].runs[0].bold && tile.text.paragraphs[1].runs[0].size === 16 && tile.text.paragraphs[0].align === 'ctr');
const ch3 = s3.find((x) => x.kind === 'chart');
check("pptx: a native chart: bars, both teams with their colours and numbers, and the chart's own text size", ch3?.kind === 'chart' && ch3.chart.plots[0].dir === 'bar' && ch3.chart.plots[0].series.map((x) => `${x.name}:${x.color}:${x.values.join('|')}`).join(' ') === 'Team A:#2F6FDE:8|12|5 Team B:#F28C28:6|9.2|4' && ch3.chart.textSize === 14);
const ch5 = pres.slides[4].drawings.find((x) => x.kind === 'chart');
check('pptx: bars sorted high to low read top to bottom (the category axis is reversed)', ch5?.kind === 'chart' && ch5.chart.axes.find((a) => a.kind === 'cat')?.reversed === true && ch5.chart.plots[0].series[0].categories[0] === 'Search');
const grad = pres.slides[4].drawings.find((x) => x.name === 'Rounded Rectangle 3');
check('pptx: a gradient fill keeps its colours and direction', grad?.kind === 'shape' && grad.paint.gradient?.stops.map((g) => g.color).join(' ') === '#E8F0FD #C7D8F7' && grad.paint.gradient.angle === 270);
const tbl = pres.slides[5].drawings.find((x) => x.kind === 'table');
check("pptx: a table: its grid, and the default style's look (accent header in white bold, banded rows)", tbl?.kind === 'table' && tbl.rows.length === 5 && tbl.cols.length === 3 && tbl.rows[0].cells[0].fill === '#4F81BD' && tbl.rows[0].cells[0].text.paragraphs[0].runs[0].color === '#FFFFFF' && tbl.rows[0].cells[0].text.paragraphs[0].runs[0].bold && tbl.rows[1].cells[0].fill !== tbl.rows[2].cells[0].fill && tbl.rows[3].cells[2].text.paragraphs[0].runs[0].text === 'December');
const s7 = pres.slides[6].drawings;
const pic = s7.find((x) => x.kind === 'picture');
check('pptx: a picture cropped in PowerPoint keeps its crop (80 of 1200 and 80 of 800 pixels off each side)', pic?.kind === 'picture' && !!pic.crop && Math.abs(pic.crop[0] - 80 / 1200) < 1e-4 && Math.abs(pic.crop[1] - 0.1) < 1e-4 && pic.image.type === 'image/png');
const tag = s7.find((x) => x.name === 'Rounded Rectangle 3');
check('pptx: a rotated shape keeps its turn (8 degrees)', tag?.kind === 'shape' && tag.turn.rotation === 8);
const ovals = s7.filter((x) => x.kind === 'shape' && x.geometry === 'ellipse');
check("pptx: shapes in a group are placed through the group's own coordinates", ovals.length === 2 && ovals.every((o) => Math.abs(o.rect.x - 844.8) < 0.5) && Math.abs(ovals[1].rect.y - ovals[0].rect.y - 96) < 0.5);
const s8 = pres.slides[7].drawings;
const arrows = s8.filter((x) => x.kind === 'shape' && x.geometry === 'line');
check('pptx: connectors are lines with an arrowhead at the end', arrows.length === 2 && arrows.every((a) => a.kind === 'shape' && a.line?.tail === 'triangle' && a.line.color === '#5C6475'));
const list = s8.find((x) => x.kind === 'shape' && x.text?.paragraphs[0].bullet?.char === '1.');
check('pptx: a numbered list counts 1. 2. 3. with a hanging indent', list?.kind === 'shape' && list.text?.paragraphs.map((p) => p.bullet?.char).join(' ') === '1. 2. 3.' && list.text.paragraphs[0].indent < 0);
check('pptx: nothing on the sample is listed as not drawn', pres.slides.every((x) => x.missing.length === 0), pres.slides.map((x) => x.missing.join(',')).join(' / '));
// a chart with no text settings takes PowerPoint's default size (18 pt), not Excel's (10 pt)
const plain = { ...pz };
for (const k of Object.keys(plain)) if (k.startsWith('ppt/charts/')) plain[k] = strToU8(dec.decode(plain[k]).replace(/<c:txPr>.*?<\/c:txPr>/gs, ''));
const plainCh = readPresentation(zipSync(plain)).slides[2].drawings.find((x) => x.kind === 'chart');
check("pptx: a chart with no text settings uses PowerPoint's default size (18 pt)", plainCh?.kind === 'chart' && plainCh.chart.textSize === 18, String(plainCh?.kind === 'chart' && plainCh.chart.textSize));
// a dark design: the master's colour map swaps background and text
const dark = { ...pz };
dark['ppt/slideMasters/slideMaster1.xml'] = strToU8(masterXml.replace(/<p:clrMap [^>]*\/>/, '<p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'));
const darkPres = readPresentation(zipSync(dark));
const darkTitle = darkPres.slides[1].drawings.find((x) => x.name === 'Title 1');
check("pptx: the master's colour map is followed (a dark design: dark background, light default text)", darkPres.slides[1].background?.color === '#000000' && darkTitle?.kind === 'shape' && darkTitle.text?.paragraphs[0].runs[0].color === '#FFFFFF', `${darkPres.slides[1].background?.color} ${darkTitle?.kind === 'shape' && darkTitle.text?.paragraphs[0].runs[0].color}`);
// one reader for both kinds
check('open: a .pptx is read as a presentation and an .xlsx as a workbook', readOfficeFile(deckBytes).kind === 'pptx' && readOfficeFile(sampleBytes).kind === 'xlsx');
check('open: a zip that is neither says so', throwsWith(() => readOfficeFile(zipSync({ 'word/document.xml': strToU8('<w/>') })), /no slides or sheets/));
check('pptx: a file with no presentation in it says so', throwsWith(() => readPresentation(zipSync({ 'xl/x.xml': strToU8('<x/>') })), /no presentation/));

const all: Deck[] = [deck, stripped, small, printed, big, tableBook, pres];
check('nothing read says undefined or NaN anywhere', all.every((d) => !/undefined|NaN/.test(JSON.stringify(d.slides.map((s) => s.cells.map((c) => c.text))))));

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
