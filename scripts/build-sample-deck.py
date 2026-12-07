"""Builds public/sample-deck.pptx: a made-up deck for the "Try the sample deck" button and the checks.

Run: python3 scripts/build-sample-deck.py   (needs python-pptx and Pillow; the built file is committed, so the checks do not)

Every name and number is invented. The deck is made the way real decks are: titles and bodies are layout placeholders with no
position of their own, so the reader has to take positions and text styles from the layout and the master. It also has KPI
tiles, native charts (columns, bars sorted high to low, a line), a table, arrows, a numbered list, a picture cropped in
PowerPoint, a rotated shape, a gradient, a group, and a hidden slide.
"""

import io
import os
import sys

from PIL import Image, ImageDraw
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN
from pptx.util import Inches, Pt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deckkit as dk  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'sample-deck.pptx')
ACCENT = '#1F3A5F'
TEAM_A = '#2F6FDE'
TEAM_B = '#F28C28'
INK = '#1D2433'
MUTED = '#5C6475'


def picture() -> io.BytesIO:
    """A made-up photo: a sky, hills and a sun, with a frame of colour that the slide crops away."""
    w, h = 1200, 800
    img = Image.new('RGB', (w, h), (230, 60, 90))
    d = ImageDraw.Draw(img)
    for y in range(80, h - 80):
        t = (y - 80) / (h - 160)
        d.line([(80, y), (w - 80, y)], fill=(int(120 + 80 * t), int(170 + 50 * t), int(235 - 20 * t)))
    d.ellipse((820, 150, 960, 290), fill=(255, 214, 102))
    d.polygon([(80, 620), (380, 380), (700, 620)], fill=(60, 140, 90))
    d.polygon([(450, 620), (800, 420), (1120, 620)], fill=(40, 110, 75))
    d.rectangle((80, 620, 1120, 720), fill=(70, 160, 100))
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    buf.seek(0)
    return buf


def main() -> None:
    prs = dk.new_deck()
    W = prs.slide_width

    # 1. title slide: the title and subtitle placeholders, positioned by the layout
    s = prs.slides.add_slide(dk.layout(prs, 'Title Slide'))
    s.shapes.title.text = 'Quarterly product review'
    s.placeholders[1].text = 'Q3 2026 · made-up numbers for testing'
    dk.text(s, Inches(0.6), Inches(6.7), Inches(8), Inches(0.4), 'Sample deck for the presentation tool', size=12, colour=MUTED)

    # 2. title and content: bullets at two levels, in the layout's body placeholder
    s = prs.slides.add_slide(dk.layout(prs, 'Title and Content'))
    s.shapes.title.text = 'What shipped this quarter'
    body = s.placeholders[1].text_frame
    items = [
        (0, 'Faster search across all workspaces'),
        (1, 'Results in under 300 ms for 95% of queries'),
        (0, 'New onboarding checklist'),
        (1, 'Completion up from 41% to 63%'),
        (0, 'Offline mode for the mobile app'),
    ]
    for i, (level, words) in enumerate(items):
        p = body.paragraphs[0] if i == 0 else body.add_paragraph()
        p.text = words
        p.level = level

    # 3. the numbers at a glance: KPI tiles and a small comparison
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = '14 releases, 212 fixes, 9 new features'
    dk.style_title(s, ACCENT)
    tiles = [('14', 'Releases'), ('212', 'Fixes'), ('9', 'New features'), ('4', 'Teams')]
    tw, gap = Inches(2.8), Inches(0.33)
    x0 = (W - (tw * 4 + gap * 3)) // 2
    for i, (value, label) in enumerate(tiles):
        dk.kpi_tile(s, x0 + i * (tw + gap), Inches(1.75), tw, Inches(1.7), value, label, ACCENT)
    dk.bar_chart(s, Inches(1.4), Inches(3.8), Inches(10.5), Inches(2.7), ['Releases', 'Fixes ÷ 10', 'Features'], [('Team A', (8, 12, 5), TEAM_A), ('Team B', (6, 9.2, 4), TEAM_B)], kind='bar', number_format='General', font_size=14, gap=40)
    dk.text(s, Inches(0.6), Inches(6.6), Inches(12), Inches(0.5), 'Team A shipped more of everything, with fewer people.', size=18, colour=INK)

    # 4. activity by month: clustered columns
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'Activity peaked in August'
    dk.style_title(s, ACCENT)
    dk.bar_chart(s, Inches(0.8), Inches(1.5), Inches(11.7), Inches(4.6), ['Jul', 'Aug', 'Sep'], [('Fixes', (61, 88, 63), ACCENT), ('Features', (2, 5, 2), '#8FB3E8')], kind='column', font_size=16)
    dk.text(s, Inches(0.6), Inches(6.3), Inches(12), Inches(0.5), 'August had 42% of the quarter’s fixes.', size=18, colour=INK)

    # 5. sorted bars, high to low, and a gradient band
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'Where the time went'
    dk.style_title(s, ACCENT)
    themes = [('Search', 31), ('Mobile', 24), ('Onboarding', 19), ('Billing', 12), ('Admin tools', 9)]
    dk.bar_chart(s, Inches(0.8), Inches(1.5), Inches(8.2), Inches(5.0), [t for t, _ in themes], [('Share of effort (%)', [v for _, v in themes], ACCENT)], kind='bar', font_size=16, reverse=True, gap=45)
    band = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(9.4), Inches(1.6), Inches(3.4), Inches(4.8))
    band.fill.gradient()
    band.fill.gradient_angle = 90
    band.fill.gradient_stops[0].color.rgb = dk.rgb('#E8F0FD')
    band.fill.gradient_stops[1].color.rgb = dk.rgb('#C7D8F7')
    band.line.fill.background()
    band.shadow.inherit = False
    tf = band.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.CENTER
    r = p.add_run()
    r.text = 'Search and mobile took more than half of the quarter.'
    r.font.size = Pt(20)
    r.font.bold = True
    r.font.color.rgb = dk.rgb(ACCENT)

    # 6. a table
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'Plan for next quarter'
    dk.style_title(s, ACCENT)
    rows = [('Work', 'Owner', 'Target'), ('Search filters', 'Team A', 'October'), ('Mobile sync', 'Team B', 'November'), ('Billing rework', 'Team C', 'December'), ('Admin audit log', 'Team D', 'December')]
    tbl = s.shapes.add_table(len(rows), 3, Inches(1.2), Inches(1.7), Inches(10.9), Inches(3.6)).table
    for ri, row in enumerate(rows):
        for ci, value in enumerate(row):
            cell = tbl.cell(ri, ci)
            cell.text = value
            for p in cell.text_frame.paragraphs:
                for r in p.runs:
                    r.font.size = Pt(20)
    tbl.columns[0].width = Inches(5.3)
    tbl.columns[1].width = Inches(2.8)
    tbl.columns[2].width = Inches(2.8)

    # 7. a picture cropped in PowerPoint, a rotated label, and a group
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'Field trip, September'
    dk.style_title(s, ACCENT)
    pic = s.shapes.add_picture(picture(), Inches(0.8), Inches(1.5), Inches(7.2), Inches(4.8))
    pic.crop_left = pic.crop_right = 80 / 1200
    pic.crop_top = pic.crop_bottom = 80 / 800
    tag = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(6.4), Inches(1.3), Inches(2.0), Inches(0.6))
    tag.rotation = 8
    tag.fill.solid()
    tag.fill.fore_color.rgb = dk.rgb(TEAM_B)
    tag.line.fill.background()
    tag.shadow.inherit = False
    tag.text_frame.paragraphs[0].alignment = PP_ALIGN.CENTER
    tr = tag.text_frame.paragraphs[0].add_run()
    tr.text = 'Day 2'
    tr.font.size = Pt(18)
    tr.font.bold = True
    tr.font.color.rgb = dk.rgb('#FFFFFF')
    group = s.shapes.add_group_shape()
    for i, (words, colour) in enumerate([('Team A', TEAM_A), ('Team B', TEAM_B)]):
        dot = group.shapes.add_shape(MSO_SHAPE.OVAL, Inches(8.8), Inches(2.0 + i * 1.0), Inches(0.5), Inches(0.5))
        dot.fill.solid()
        dot.fill.fore_color.rgb = dk.rgb(colour)
        dot.line.fill.background()
        dot.shadow.inherit = False
        label = group.shapes.add_textbox(Inches(9.5), Inches(1.95 + i * 1.0), Inches(3), Inches(0.6))
        lr = label.text_frame.paragraphs[0].add_run()
        lr.text = words
        lr.font.size = Pt(20)
        lr.font.color.rgb = dk.rgb(INK)

    # 8. a flow with arrows and a numbered list
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'How we will work next quarter'
    dk.style_title(s, ACCENT)
    bw, bh, by = Inches(3.3), Inches(1.3), Inches(1.8)
    xs = [Inches(0.8), Inches(5.0), Inches(9.2)]
    for x, words, fill in zip(xs, ['Weekly goals', 'Ship small changes', 'Review on Friday'], [ACCENT, TEAM_A, TEAM_B]):
        dk.flow_box(s, x, by, bw, bh, words, fill)
    for a, b in zip(xs, xs[1:]):
        dk.arrow(s, a + bw + Inches(0.1), by + bh // 2, b - Inches(0.1), by + bh // 2, MUTED)
    dk.numbered(s, Inches(1.0), Inches(3.7), Inches(11), Inches(2.6), ['Is a weekly goal the right size?', 'Should reviews include the customer team?', 'Do we keep the Friday slot?'], size=22)

    # 9. a hidden slide: not shown when presenting
    s = prs.slides.add_slide(dk.layout(prs, 'Title Only'))
    s.shapes.title.text = 'Backup: raw numbers (hidden)'
    dk.hide(s)

    prs.save(OUT)
    print('wrote', os.path.relpath(OUT))


if __name__ == '__main__':
    main()
