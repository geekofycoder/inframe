# InFrame

Present PowerPoint and Excel slides **inside your own Google Meet video**, on a card beside you, so everyone in the call sees you
and the slide together. Show whole slides, or snapshots of just the part you are talking about. Move the card with your hand;
everything else is the mouse and the keyboard. It runs from a **bookmark**, in your browser: the file and the video are not sent
anywhere.

This is a working version. It was checked in Chrome against a stand-in page that sends Meet's security rules, with a test camera
and scripted hands; real calls and real hands are the user's tests. Expect to adjust things.

## Use it

Open the site (`index.html`) and drag the **InFrame** button to your bookmarks bar. Then, in a Google Meet call:

1. Click the bookmark. A panel appears at the top left of Meet. Drag its title bar to move it (arrow keys on the title bar move it
   too); click the title bar to fold it. It remembers where you left it.
2. Turn your camera off and on once with Meet's camera button. The bookmark can only see a camera that Meet starts after it ran.
3. Drop a `.pptx` or `.xlsx` on the panel, choose one, or press **Sample deck** / **Sample dashboard**. Each slide that is not
   hidden (each visible sheet of a workbook) is a slide here. Hidden ones are left out, and the panel names them.
4. Press **Show in my video**. The slide appears on a card beside you, with its name and number above it.
5. **What others see** shows your video as the call sees it, the right way round (your own Meet preview is a mirror, so writing
   in it looks backwards to you only). It is shown while a slide is, and folds away.
6. **×** at the right of the title bar closes it: the slide leaves your video at once, and the file, the pictures drawn from it,
   the hand model and the panel are let go. Your video keeps running untouched. Click the bookmark again for a fresh panel (no
   need to turn the camera off and on again). Snapshots saved for a file stay in this browser and come back with that file.

On any other site the bookmark only says that it works in Google Meet.

### Entire presentation, or a specific part

- **Entire presentation**: whole slides; ‹ › change slide. You can zoom in: drag the box on the small picture of the slide,
  scroll on it, or use the Zoom slider.
- **Specific part**: snapshots. **Take a snapshot** opens the slide large over Meet (only you see it); drag a box round the part
  you want (drag inside the box to move it), then **Present this part** (shown at once) or **Save for later**. The snapshots sit
  in a strip; click one to show it, × to delete it. Prepare them before the meeting, or take one on the spot. They are remembered
  for that file (by name, size and slide count) in this browser.

### Text and pictures

The panel has four tabs, and opens on the first: **Text**, **Screen**, **Picture** and **Slides**. The main card shows slides, a picture or a shared window, whatever you last
pressed **Show in my video** for; it keeps its place. **Text** is its own card, alone or beside the slide or picture; a tab's name
turns blue while what it holds is in your video (so up to two tabs).

- **Text**: paste or type in the box, choose a font (Arial, Verdana, Trebuchet MS, Georgia, Times New Roman, Courier New, Comic
  Sans MS: those this browser has), a size and an alignment, then **Show in my video**. It shows on its own card beside the
  slide or picture (or alone), starting at the bottom in the middle like a caption; **Left / Centre / Right** and **Top /
  Middle / Bottom** pin it, and you can drag it or move it with your hand. A white card with dark writing; it changes as you
  change it. The size is pixels on a video 720 pixels tall (40 by default), so it reads the same in any window; lines wrap at
  about 60% of the video's width; long text is made smaller to fit, and past the smallest size only its start is shown. Plain
  text only (line breaks kept).
- **Picture**: copy a screenshot (Mac ⌘⌃⇧4, Windows Windows key+Shift+S) or any picture, click the panel and paste, or drop or
  choose one, then **Show in my video**. Zoom into part of it as with slides. PNG, JPEG, WebP, GIF (first frame) and BMP; not
  iPhone HEIC photos or SVG drawings.
- **Screen**: **Share a window** opens Chrome's own picker (a window or a browser tab; whole screens and the Meet tab itself are
  left out, and no sound). The window's live picture shows in the panel with a box round the part that is in the video (drag it,
  scroll or use + − 0 to zoom, because small text is soft at video size); **Show in my video** puts it on the card beside you.
  Nothing reaches the call until you press Show. **Share something else** (while sharing) opens the picker again without stopping
  first: the shared window stays in your video until you choose another, and closing the picker changes nothing. **Stop sharing**,
  or Chrome's own "Stop sharing" bar, ends it and the card
  leaves the video; × lets go of it too. Do not pick the browser window that holds the call: it shows the video inside itself.
  Not known until tried on a real call: whether Meet's page lets a bookmark ask for a window (the panel says so if not).
- A paste on the panel goes to Text when the clipboard has words, else to Picture when it has a picture; a dropped picture goes
  to Picture, a dropped .pptx or .xlsx to Slides. Nothing pasted goes into the video until you press Show (a clipboard can hold
  something private): pasted into a tab that is in the video, the card leaves the video until you press Show again. Typing in
  the box changes the video as you type. Nothing pasted is saved: × or a reload clears it. Pastes outside the panel (Meet's chat) are left
  alone.

### Keys, mouse and hands

- **Keys**, only while the panel has focus (click on it; its edge lights up blue while the keys are on), so typing in Meet's chat never
  changes a slide: ← → next and previous slide (in Specific mode, snapshot), ↑ ↓ card bigger and smaller, + − zoom, 0 the whole
  slide, P show or hide, S take a snapshot, E switch Entire and Specific. On the Text tab ↑ ↓ change the text's size; on the
  Picture tab + − 0 zoom it. Typing in the text box only types. In the picker: ← → slide, Enter present, Escape cancel.
- **Mouse**: drag the card on **What others see** to put it anywhere; scroll on it to resize it, or drag the dots on its corners
  (bigger or smaller, same shape) and sides (wider, narrower, taller or shorter: a new shape). **Left / Centre / Right** put it
  at a side (as you see yourself). The Size slider sets its height.
- **Shape** (Slides, Picture and Screen): the card keeps the picture's own shape (**same shape as the picture**) or becomes
  **Landscape** (16:9), **Portrait** (9:16) or **Square**. What it shows is then a part of the picture, the box on the thumbnail,
  which you move by dragging it and zoom by dragging a corner of it (the opposite corner stays put), scrolling, or the Zoom slider.
  A snapshot (Specific part) is always its own shape.
- **Hands**: hold up two fingers (index and middle) and move your hand; the card (slide, text or picture) follows, as far as
  your hand goes. With text in the video too, your hand takes the card nearest it (the text where they overlap), and
  keeps that one until you let go; the two-hand pinch resizes the card nearest the middle of your hands. Lower the fingers to let go. Pinch with both hands and spread them to make the card bigger, or bring them
  together to make it smaller (text: the text's size); a small wobble is ignored. **Lock my gestures** (or L) stops the hands
  doing anything, so talking with your hands never moves the card; **Unlock my gestures** gives them back. The hand model is
  only run while something is showing and the gestures are unlocked.

## What a slide shows

**PowerPoint**: the slide's background; text boxes and placeholders, with positions and text styles taken from the layout and the
master when the slide does not give its own (sizes, fonts, colours, bold and italic, alignment, bullets and numbering by level,
spacing, PowerPoint's shrink-to-fit); shapes (boxes, rounded boxes, ellipses, triangles, diamonds, arrows, chevrons), with solid or
gradient fills, outlines, dashes, rotation and mirroring; lines and connectors with arrowheads; groups; pictures (PNG, JPEG, GIF),
cropped as in PowerPoint; tables with the default table style's look; native charts (columns, bars, lines, areas, pies, doughnuts,
combinations with a second axis), drawn from the numbers saved in the chart; dark designs (the master's colour map).

**Excel**: the values Excel saved, formatted as Excel formats them; fonts, fills, borders, merged cells, column widths and row
heights; pictures, text boxes and charts; table styles; the print area when there is one.

**Not yet**: animations and transitions (everything on a slide is shown at once), SmartArt, video and sound (their picture is
shown), embedded objects other than their picture, special text effects (shadows, glow, 3D), EMF and WMF pictures, Excel's
conditional formatting and sparklines. The panel lists what a slide has that is not drawn. Fonts the browser does not have
(Calibri on a Mac) are drawn in a common font narrowed to the same width. Nothing is recalculated.

## How it works

The bookmark downloads `meet.js` from the site as text and runs it from a `blob:` address through a Trusted Types policy, which is
what Meet's security rules (a `script-src` with a nonce and `'strict-dynamic'`, and `require-trusted-types-for 'script'`) allow.
`meet.js` wraps `getUserMedia`, so Meet is handed a stand-in camera track whose frames pass through it; while a slide is showing, the
slide is drawn onto each frame before it goes on to Meet. Everyone in the call sees it because it is part of your video.

The file is read in the page (`src/sheet/`): unzipped with fflate, its XML read by a small reader of its own (Meet's rules refuse
the browser's `DOMParser`), and each slide drawn once into a picture (and halved copies of it), so each camera frame only copies the
part being shown. The hands are found with MediaPipe on the page's own thread (Meet's rules refuse a worker made from a downloaded
script), a few times a second.

The video that is sent is not mirrored, but your own preview in Meet is. The hand is read in what you see, so the card follows it
there; in the sent video the card is on the other side, and its writing reads the right way for everyone else.

## Run it yourself

```
npm install
npm run dev            # http://localhost:5173/  (and /dev/slides.html draws every slide of a file, for checking rendering)
npm run build          # the page, then meet.js
npm test               # offline: the hands, the bookmark, reading Excel and PowerPoint
npm run test:browser   # Chrome with a test camera: the page, and the whole tool on a stand-in for Meet
npm run test:live      # the same against the published site
npm run sample         # rebuild the two samples (Python with XlsxWriter, python-pptx and Pillow; the built files are committed)
npm run deploy         # build, then publish dist/ to GitHub Pages
```

## What was tested

`npm test`: the pose reading at six angles; the two-finger move (as far as the hand moves, at 15, 10 and 8 readings a second, through
flickers and a third of a second without the pose, letting go when the fingers drop), both hands pinched resizing it (bigger, smaller, at 10
readings a second, a small wobble ignored), and that the removed gestures (two-hand open, one-hand resize, swipe) do nothing; the bookmark's text (valid, small enough, Meet loader, a note elsewhere, no
`eval` or `innerHTML`); reading Excel (formats and colours, theme tints, widths, the sample end to end, charts with and without saved
numbers, hand-made workbooks, files that are not workbooks) and PowerPoint (the sample deck: slide order and the hidden slide, a title
with no position of its own taking the master's position and title style, bullets and sizes by level, KPI tiles, charts and their
colours, bars sorted top to bottom, a gradient, a table's style, a crop, a rotation, a group, arrowheads, numbering; a chart with no
text settings at PowerPoint's 18 pt; a dark colour map; telling .pptx from .xlsx).

`npm run test:browser`: the page and its bookmark; the bookmark's note on an ordinary site; that the private test deck is not in the
build; that `meet.js` has nothing Meet's rules refuse; and on the Meet stand-in: the panel (drag, fold, edges, keys lighting the panel's edge,
position after a reload), the camera stand-in and MediaPipe on the page's thread, the sample deck in the sent video (its shape, the
right way round), the keys only with the panel focused (→ ← ↑ ↓ P + 0), the slide's small picture (no chart buttons), zooming, a snapshot drawn in the picker and
presented at once (its part and its shape in the video; also when the card was hidden), another saved for later, stepping through them, Escape, deleting, the two
modes, the snapshots remembered after a reload, closing with × (the slide leaves the video, the panel goes, the video keeps
running), the card's shape (Landscape, Portrait, Square, and back), the handles on the preview and the corners of the thumbnail box, the tab order, sharing a window (a stand-in for Chrome's picker, including Share something else with the picker held open: cancel, share, the card's shape and colours the right way round, zoom, Chrome's Stop sharing, ending it from the panel, × letting go), the text card beside a slide (both in the video; bottom-centre at first; two fingers on it move only it; Lock; Top/Bottom; a drag on the preview; a paste into its box goes in at the cursor), the Text and Picture tabs (typing only types and Meet's page hears no keys; nothing shown until Show; the text's size
sets its height; a bigger size and another font change the video; a long text shrinks to fit; real keyboard pastes of words, of a picture, and of
both at once (words win); a paste into the tab in the video takes the card out until Show; the picture the right way round; zoom; moved by two fingers; a dropped picture; an SVG refused; a paste outside
the panel left alone; nothing pasted in the browser's storage after ×), and the bookmark opening it afresh, 20 times (past the 16 graphics contexts Chrome allows; none is dropped), Lock my gestures (the hands then do nothing), the two-hand resize, the two-finger move (and that a swipe and a pinch change nothing), dragging and
scrolling on the preview, a wrong file refused, an Excel file, a dropped file, the cost per frame, hiding, and no security-policy
complaints.

**Not tested**: real hands in front of a real webcam (the thresholds are first guesses), a live Google Meet call with these changes,
decks made in PowerPoint itself (the samples are made with python-pptx), Meet's background effects, CPU over a long call, touch
screens, other browsers.

## Layout

- `index.html`, `src/page.ts`, `src/instructions-page.ts`, `src/style.css`: the site's page
- `src/brand.ts`: the name, in one place
- `src/bookmarklet.ts`: the bookmark (the Meet loader)
- `src/meet/`: `main.ts` (the tool in Meet), `camera.ts` (wrapping the camera), `hand-model.ts` (MediaPipe on the page's thread),
  `deck.ts` (slides, modes, snapshots, the card), `deck-gestures.ts` (the two-finger move), `panel.ts` and `deck-panel.ts` (the panel
  and the snapshot picker)
- `src/sheet/`: reading and drawing: `open.ts` (which kind), `zip.ts`, `pptx.ts` (PowerPoint), `read.ts` and `chart.ts` (Excel, and
  charts in both), `drawingml.ts` (fills, lines, text), `xml.ts`, `numfmt.ts`, `color.ts`, `types.ts`, `draw-sheet.ts`,
  `draw-shapes.ts`, `draw-chart.ts`, `fonts.ts`
- `src/hands/`, `src/common/`: the hand rig, pose, scripted hands, and shared hand maths
- `scripts/`: the checks, the sample builders (`deckkit.py` has the deck helpers), the deploy script
- `public/`: the samples, the hand model and MediaPipe, `NOTICE.md` and `LICENSES/` (published with the site)
- `dev/slides.html`: development only: every slide of a file on one page
