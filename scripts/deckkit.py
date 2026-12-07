"""Small helpers for building test decks with python-pptx: a 16:9 deck whose layouts and master are resized to match (so slide
placeholders keep taking their position from the layout, as in real decks), text boxes, KPI tiles, native charts, arrows and
numbered lists. Used by build-sample-deck.py (the public, made-up sample) and by local, git-ignored scripts for private decks.
"""

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION, XL_LEGEND_POSITION, XL_MARKER_STYLE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt
from lxml import etree

WIDE = Inches(13.333)
TALL = Inches(7.5)


def rgb(hex_colour: str) -> RGBColor:
    return RGBColor.from_string(hex_colour.lstrip('#'))


def new_deck() -> Presentation:
    """A 16:9 deck from python-pptx's default (4:3) template, with the master's and layouts' shapes widened to match."""
    prs = Presentation()
    factor = WIDE / prs.slide_width
    prs.slide_width = WIDE
    prs.slide_height = TALL
    def own_xfrm(shape) -> bool:
        # a layout placeholder without a position of its own takes the master's (already widened); give it none
        return bool(shape._element.xpath('./p:spPr/a:xfrm') or shape._element.xpath('./p:xfrm'))

    for master in prs.slide_masters:
        for shape in master.shapes:
            if own_xfrm(shape):
                shape.left = Emu(int(shape.left * factor))
                shape.width = Emu(int(shape.width * factor))
        for layout in master.slide_layouts:
            for shape in layout.shapes:
                if own_xfrm(shape):
                    shape.left = Emu(int(shape.left * factor))
                    shape.width = Emu(int(shape.width * factor))
    return prs


def layout(prs: Presentation, name: str):
    return next(l for l in prs.slide_layouts if l.name == name)


def style_title(slide, colour: str, size: int = 34) -> None:
    """Colours and sizes the title placeholder's text, leaving its position to the layout."""
    for p in slide.shapes.title.text_frame.paragraphs:
        p.alignment = PP_ALIGN.LEFT
        for r in p.runs:
            r.font.size = Pt(size)
            r.font.bold = True
            r.font.color.rgb = rgb(colour)


def text(slide, x, y, w, h, words: str, size: float = 18, colour: str = '#1D2433', bold: bool = False, italic: bool = False, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, wrap: bool = True):
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame
    tf.word_wrap = wrap
    tf.vertical_anchor = anchor
    lines = words.split('\n')
    for i, line in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        r = p.add_run()
        r.text = line
        r.font.size = Pt(size)
        r.font.bold = bold
        r.font.italic = italic
        r.font.color.rgb = rgb(colour)
    return box


def kpi_tile(slide, x, y, w, h, value: str, label: str, accent: str, ink: str = '#1D2433', muted: str = '#5C6475'):
    """A rounded tile with a big number and a label under it."""
    tile = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, x, y, w, h)
    tile.adjustments[0] = 0.08
    tile.fill.solid()
    tile.fill.fore_color.rgb = rgb('#FFFFFF')
    tile.line.color.rgb = rgb('#D9DEE7')
    tile.line.width = Pt(1.25)
    tile.shadow.inherit = False
    tf = tile.text_frame
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.CENTER
    r = p.add_run()
    r.text = value
    r.font.size = Pt(48)
    r.font.bold = True
    r.font.color.rgb = rgb(accent)
    p2 = tf.add_paragraph()
    p2.alignment = PP_ALIGN.CENTER
    r2 = p2.add_run()
    r2.text = label
    r2.font.size = Pt(16)
    r2.font.color.rgb = rgb(muted)
    # a coloured band along the top
    band = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, x + Inches(0.25), y, w - Inches(0.5), Inches(0.08))
    band.fill.solid()
    band.fill.fore_color.rgb = rgb(accent)
    band.line.fill.background()
    band.shadow.inherit = False
    return tile


def bar_chart(slide, x, y, w, h, categories, series, kind='column', number_format='0', labels=True, font_size=14, legend=True, reverse=False, gap=60, axis_max=None):
    """A native chart. `series` is a list of (name, values, colour). kind: column, bar or line."""
    data = CategoryChartData()
    data.categories = categories
    for name, values, _ in series:
        data.add_series(name, values, number_format=number_format)
    chart_type = {'column': XL_CHART_TYPE.COLUMN_CLUSTERED, 'bar': XL_CHART_TYPE.BAR_CLUSTERED, 'line': XL_CHART_TYPE.LINE_MARKERS}[kind]
    chart = slide.shapes.add_chart(chart_type, x, y, w, h, data).chart
    chart.font.size = Pt(font_size)
    chart.font.color.rgb = rgb('#3B4252')
    chart.has_legend = legend and len(series) > 1
    if chart.has_legend:
        chart.legend.position = XL_LEGEND_POSITION.BOTTOM
        chart.legend.include_in_layout = False
    plot = chart.plots[0]
    if kind != 'line':
        plot.gap_width = gap
        plot.overlap = -10 if len(series) > 1 else 0
    for s, (_, _, colour) in zip(plot.series, series):
        if kind == 'line':
            s.format.line.color.rgb = rgb(colour)
            s.format.line.width = Pt(3)
            s.smooth = False
            s.marker.style = XL_MARKER_STYLE.CIRCLE
            s.marker.size = 9
            s.marker.format.fill.solid()
            s.marker.format.fill.fore_color.rgb = rgb(colour)
        else:
            s.format.fill.solid()
            s.format.fill.fore_color.rgb = rgb(colour)
    if labels:
        plot.has_data_labels = True
        dl = plot.data_labels
        dl.number_format = number_format
        dl.number_format_is_linked = False
        dl.font.size = Pt(font_size)
        dl.position = XL_LABEL_POSITION.ABOVE if kind == 'line' else XL_LABEL_POSITION.OUTSIDE_END
    va = chart.value_axis
    va.has_major_gridlines = True
    va.major_gridlines.format.line.color.rgb = rgb('#E5E9F0')
    va.format.line.fill.background()
    va.tick_labels.font.size = Pt(font_size - 2)
    va.minimum_scale = 0
    if axis_max is not None:
        va.maximum_scale = axis_max
    ca = chart.category_axis
    ca.tick_labels.font.size = Pt(font_size)
    ca.format.line.color.rgb = rgb('#C9D0DC')
    if reverse:
        ca.reverse_order = True
    return chart


def arrow(slide, x1, y1, x2, y2, colour: str, width: float = 2.5):
    line = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, x1, y1, x2, y2)
    line.line.color.rgb = rgb(colour)
    line.line.width = Pt(width)
    ln = line.line._get_or_add_ln()
    tail = etree.SubElement(ln, qn('a:tailEnd'))
    tail.set('type', 'triangle')
    tail.set('w', 'med')
    tail.set('len', 'med')
    return line


def numbered(slide, x, y, w, h, items, size: float = 20, colour: str = '#1D2433'):
    """A numbered list (1. 2. 3.) as PowerPoint numbers it, with a hanging indent."""
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame
    tf.word_wrap = True
    for i, item in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        pPr = p._p.get_or_add_pPr()
        pPr.set('marL', str(Inches(0.45)))
        pPr.set('indent', str(-Inches(0.45)))
        num = etree.SubElement(pPr, qn('a:buAutoNum'))
        num.set('type', 'arabicPeriod')
        p.space_after = Pt(8)
        r = p.add_run()
        r.text = item
        r.font.size = Pt(size)
        r.font.color.rgb = rgb(colour)
    return box


def flow_box(slide, x, y, w, h, words: str, fill: str, ink: str = '#FFFFFF', size: float = 20):
    box = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, x, y, w, h)
    box.adjustments[0] = 0.12
    box.fill.solid()
    box.fill.fore_color.rgb = rgb(fill)
    box.line.fill.background()
    box.shadow.inherit = False
    tf = box.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.CENTER
    r = p.add_run()
    r.text = words
    r.font.size = Pt(size)
    r.font.bold = True
    r.font.color.rgb = rgb(ink)
    return box


def hide(slide) -> None:
    slide._element.set('show', '0')
