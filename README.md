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
   in it looks backwards to you only). It is the picture to go by, so it sits right under the **Show** button on every tab and is open
   at first; it shows while something is in the video, and folds away. Under it the controls are in **folds** that start shut, so the
   panel stays short: **Zoom and move** (the small picture with the box, and the Zoom slider), **Size, shape and place** (Normal mode
   only), and on the Text tab **Font and size** and **Place**; on the You tab **Zoom and move** and **Shape, size and corner**. Press a
   title to open or shut it. Whether one is open is remembered in this browser and is one setting for every tab (Zoom and move open on
   Slides is open on Picture and Screen too). The file's name and Change file stay at the bottom.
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

The panel has five tabs, and opens on the first: **Text**, **Screen**, **Picture**, **Slides** and **Terminal** (the Terminal tab is below). The main card shows slides, a picture, a shared window or the terminal, whatever you last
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
- **An Android phone, on its cable** (dev site): the Screen tab's **Share an Android phone** shows the phone's screen on the same card, with no
  window, no app on the Mac and nothing installed on the phone. Plug the phone in, turn on **USB debugging** once (Settings, Developer
  options), press the button, choose the phone in Chrome's USB box and tap **Allow** on the phone (tick Always allow to stop it asking).
  From there it is a window: the live copy in the panel, zoom, **Show in my video**, shape, presentation mode, Hide, Stop sharing. A
  phone is tall, so use the Portrait shape or presentation mode (it fits the whole phone, with you in the bubble). **Share a phone** switches
  to a phone while another share runs; the old one stays until the phone has a picture. Unplugging the phone takes the card out of the video
  and the panel says why. Notifications on the phone would be in the video: turn on Do Not Disturb first. How it works: Chrome's USB feature
  (WebUSB) talks to the phone with a browser version of Android's debug bridge (Tango, MIT, built into `phone-usb.mjs`, downloaded only
  when you press the button, 61 KB), and the phone's own screen recorder (`screenrecord`, part of Android) writes H.264 video that
  Chrome's video decoder (WebCodecs) draws. No file is sent to the phone. **Limits**: the recorder stops after three minutes and is started
  again (the picture may pause for a second); it sends nothing while the screen does not change, so touch the phone if no picture comes;
  the recorder is asked for the screen's own shape with the long side at most 1280 (a tall phone screen can be more than its encoder takes);
  if it stops at once it is asked again smaller (1024, then 720), after stopping any `screenrecord` left running on the phone by an earlier share,
  and after four stops the panel says which phone it is and quotes what the phone said (the same text is in the browser's console);
  a program like `adb`, Android Studio or scrcpy that already holds the phone blocks it (run `adb kill-server`); apps that hide their
  screen (some banking and video apps) show black; a recent Android; Chrome or Edge only (no iPhone: Apple gives a browser no way
  in; use QuickTime's New Movie Recording with the iPhone as the camera and share that window). The phone's key is kept in this
  browser's storage for meet.google.com, so the phone knows this computer next time. **Not tried with a real phone**: the checks use a
  stand-in that writes real H.264, so the USB box, the "Allow USB debugging" step and the phone's recorder are untried.
- A paste on the panel goes to Text when the clipboard has words, else to Picture when it has a picture; a dropped picture goes
  to Picture, a dropped .pptx or .xlsx to Slides. Nothing pasted goes into the video until you press Show (a clipboard can hold
  something private): pasted into a tab that is in the video, the card leaves the video until you press Show again. Typing in
  the box changes the video as you type. Nothing pasted is saved: × or a reload clears it. Pastes outside the panel (Meet's chat) are left
  alone.

### Terminal: a terminal in your video

The **Terminal** tab puts a terminal (a shell, or a program such as Claude Code, Codex or Pi) on the card beside you, like slides, so everyone
on the call watches it live in your video. Nobody else connects to anything: there is no link to send and no tunnel to set up. It is not a
picture of a window (that is the Screen tab): the text is drawn from the terminal's own screen, so it is sharp.

- **Start it**: in a terminal on your own computer, in the folder you want to show, run the command the **Terminal** tab shows (it has a
  **Copy command** button). It is `npx` and the address of a package on the site you got the bookmark from (on the dev site: `npx https://geekofycoder.github.io/inframe/dev/inframe-terminal-0.2.0.tgz`); add a program after it
  (for example `claude`) to show that instead of a shell. That is the **helper**: it runs the program in one real terminal, 100 characters
  wide and 30 lines tall (`--cols` and `--rows` change that), starting in the folder you ran it from (`--cwd DIR` chooses another). It needs Node.js
  and nothing else: no copy of this repository and no `npm install`; npm fetches the 85 KB package from this site, and one library (the
  terminal itself) the first time. Without a program it shows your shell, or PowerShell on Windows. Inside this repository, `npm run terminal`
  does the same.
- **Show it**: in Meet open **Terminal** and press **Show in my video**. The tab connects to the helper, and the terminal appears on the card
  (in Presentation mode it fills the video, with you in the bubble). **Hide from my video** takes it out and keeps the session; **Disconnect**
  lets go of the helper, which keeps running. "What others see" shows the video that is sent, and **Size and place** move the card as for the other cards.
  When the program ends or the helper stops, the card leaves the video by itself: a frozen terminal is never left in the call.
- **Type here, not there**: you type in the tab's screen (it takes your keys, and Meet's own shortcuts never see them). The window where you
  ran the command only prints messages: what you type there goes nowhere. **Ctrl+Shift+M** leaves the terminal with the keyboard (Tab is the
  program's), ⌘C copies a selection, and Ctrl+C typed in the tab is the program's. A paste (⌘V, Ctrl+V or Ctrl+Shift+V) goes into the terminal.
- **End it**: press **Ctrl+C in the terminal window where you ran the helper command**. That ends the program and the helper, and the tab
  says so and takes the card out of the video.
- **Updating**: the command carries the helper's version, so running it again gets the helper this page was built for. If the helper
  you have running is another version, the tab says so and what to do.
- **What the call sees**: everything the program shows, from Show until Hide, and in any recording of the call: prompts, file names, tokens
  it prints, whatever you paste. The tab says so, and shows nothing until you press Show. Keep secrets out of the folder and its environment.
- **How it is kept safe**: the helper answers only this computer, and only a page on meet.google.com, on one local port (7682); there is no
  other door, so nothing can reach it from another computer; a changed page gets nowhere else; pastes cannot end their own wrapper early.
  The command runs a small program from this site on your computer, with your permissions: it is one readable file (`scripts/build-helper.mjs`
  builds it from `terminal/`), and its one outside library comes from npm.
- **Not tried**: a real Meet call (does Chrome ask to let the page reach your computer? is a 100-column terminal readable in a small tile?),
  a host on Windows or Linux, and any Node other than 26 (the package says 20 or newer, which is a guess from what it uses).
  `npm run test:helper` runs the real route (npx, a cold cache, an empty folder) against a copy served from this computer.
- **Not built**: letting other people type (it was tried and taken out: it needed a link and a tunnel), scrolling back through earlier output
  (the card shows the screen, as a full-screen program draws it), the mouse, an input method for Chinese, Japanese or Korean, and resizing the
  terminal while it runs.

### Presentation mode

The switch at the top of the panel, **Normal | Presentation**, changes how what you show sits in the video. **Normal** is everything above: a
card beside you. In **Presentation**, what you show (slides, a picture or a shared window) fills the video, fitted and never cut,
on dark where it does not reach, with no card, shadow or label; and you move into a small **circle or rounded square** in a corner,
as an online tutor does. A fifth tab, **You**, appears and opens.

- The bubble shows only while something is in your video; with nothing shown, the video is just your camera. It slides in and out.
- **You** tab: a live copy of your camera with a box on it, the part of you that shows. Drag the box, drag a corner of it (the
  opposite corner stays put) or scroll on the copy to zoom, as with a slide. Then **Shape** (Circle or Rounded), **Size** (a share of
  the video's height, from 18% to 50%; 30% at first) and **Corner** (as the call sees the video; bottom right at first). The edge of
  the bubble is kept 5% of the video's height from the video's edge, as Meet can trim a small tile's edges.
- **Put the bubble anywhere**: drag it on **What others see** (grab the circle or rounded square itself; the panel's picture is the
  video as the call gets it, not Meet's mirror of you). It goes to anywhere in the video, stops at the edge with a 1% gap so its white
  rim is not cut off, and keeps its place when you change its size (it stays inside). Once dragged, no corner is lit; a corner button
  snaps it back to that corner with the usual 5% gap, and it can be picked up again from there. Scrolling over it scrolls the panel as usual.
- **Follow my face** (off at first): the box keeps your head in the bubble when you lean or move. The first time it downloads a
  small face model (BlazeFace, 230 KB) and runs it on the page, on the CPU, about six times a second, and lets it go when you turn it
  off, leave Presentation or close the tool. It ignores small movements, eases to where you are, and holds the box where it was while it cannot
  see you (the tab says "Looking for your face…"). The zoom stays yours. Taking the box with the mouse turns following off.
- **Laser pointer** (a button under Normal | Presentation, off at first): press it and the hands stop moving cards (the other gestures
  are locked while it is on; Lock my gestures is not needed and goes) and a red dot comes up in the video, at the middle first, then on
  **your hand**: the tip of your index finger, whatever the hand is doing (pointing, open, a fist), so there is no pose to hold and
  curling your fingers does not drop it. It keeps up with the hand (the tracker is read as often as the frames come while it is on),
  waits where it was for a few seconds if your hand leaves the picture, then fades out, and comes back on the fingertip when a hand
  does. Pressed again, or leaving Presentation, it goes and the hands move cards again. The dot is drawn in the video that is sent, at
  the fingertip's own place in the camera's picture: Meet shows you a mirror of that, so in Meet's picture of you the dot sits on your
  fingertip, and everyone else sees it on the same part of the slide. One mapping, no setting. Not measured on real hands (the
  tracker's own delay, about 50 to 100 ms, is on top of the dot's own small lag, which the offline checks measure).
- **Phone remote** (dev branch; a button beside Laser pointer, off at first): an Android phone on a USB cable shows the slide and its fingers
  drive it. Press it, choose the phone in Chrome's box (the click is the one that opens it), tap Allow on the phone, and the phone's own
  browser opens a page the tab serves over the cable (`adb reverse` makes a port on the phone lead back to the tab; no server outside the
  two, nothing installed on the phone; the address carries a random token, the Host and Origin must be the phone's own loopback address,
  and one page is served at a time). The page (`remote-page.ts`) shows the part of the slide that is going into the video (the slide's
  picture, a 1600 pixel JPEG, is sent once per slide; the part shown, the slide's number and name are sent when they change). **Fingers**
  (`remote-gestures.ts`, plain maths, checked offline): a quick flick across = next or previous slide; two fingers = pinch to zoom about
  the point between them and drag to move (whole slides only: a saved part from Specific mode does not zoom, and the page says so); two
  quick taps = the whole slide; a finger pressed and held for 0.22 s = the laser (a swipe never shows the dot, because a finger that
  moves before the hold is a swipe), with a ring under the finger on the phone. The dot is where the finger is on the phone's picture,
  mapped onto the slide in the video through the card's drawn box, with the hand laser off and without starting the hand model (`Laser.touch`);
  it stays 2.5 s where it was lifted, like the hand. The phone is used by one thing at a time: Phone remote says so in plain words when the
  Screen tab has it, and the Screen tab says so when the remote has it. Leaving Presentation or closing the tool lets the phone go; Disconnect
  is the same button (it then says Disconnect, and the line under it names the phone: a long phone name would not fit a button; if the
  two buttons cannot both fit whole, as with Meet's wider font, they go one above the other and no label is ever cut). **Not known** (needs a real phone): Chrome's USB box on a real Mac, `adb reverse` on a real
  adbd, which browser `am start` opens (and whether a chooser asks), the screen wake lock, and how fast a flick, a pinch and the dot feel.
- Size, Shape and Place do not apply in Presentation (the picture fills the video), so those rows go; Zoom stays. The card's shape
  you chose in Normal comes back when you do. The hands no longer move the main card (there is none to move); the text card still
  works, over the presentation (unless the laser is on). The Slides, Picture and Screen tabs work as before.
- The camera copy and the bubble are not mirrored, like **What others see** (Meet's own preview of you is the mirror).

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
part being shown. The hands (and, if you ask for it, your face) are found with MediaPipe on the page's own thread (Meet's rules refuse a
worker made from a downloaded script), a few times a second. In presentation mode the picture is drawn over the whole frame and a
square part of the camera picture is drawn into the bubble on top of it (about 0.3 ms a frame here).

The video that is sent is not mirrored, but your own preview in Meet is. The hand is read in what you see, so the card follows it
there; in the sent video the card is on the other side, and its writing reads the right way for everyone else.

## Run it yourself

```
npm install
npm run dev            # http://localhost:5173/  (and /dev/slides.html draws every slide of a file, for checking rendering)
npm run build          # the page, then meet.js, then the helper package (dist/inframe-terminal-<version>.tgz, which the site serves)
npm test               # offline: the hands, the bookmark, reading Excel and PowerPoint, the card's shape, the presenter bubble, the laser, the phone remote (check-remote.mts), the terminal in your video and its helper package
npm run test:browser   # Chrome with a test camera: the page, and the whole tool on a stand-in for Meet
npm run test:live      # the same against the published site
npm run sample         # rebuild the two samples (Python with XlsxWriter, python-pptx and Pillow; the built files are committed)
npm run terminal       # the terminal helper for the Terminal tab, from this repository (npm run terminal -- claude shows that program)
npm run test:helper    # the helper the way a host runs it: npx from a web address, in an empty folder, with a cold npm cache (needs the network)
npm run serve          # serve the built site from this computer, with a bookmark for it, to try a change on a real Meet call before publishing
npm run deploy         # build, then publish dist/ to GitHub Pages
```

## Stable and dev versions

Two sites are published from this repository, both from its `gh-pages` branch:

- **Stable**, built from `main`: https://geekofycoder.github.io/inframe/
- **Dev**, built from `dev`: https://geekofycoder.github.io/inframe/dev/ (features still being tried before they reach stable)

Each site has its own bookmark: drag it from that site's page (the dev page names its bookmark "InFrame dev"). `npm run deploy` publishes the
branch you are on (`main` to the stable site, `dev` to the dev site), replaces only that site and leaves the other as it is; from any other
branch it refuses. `dev` is built on top of `main`: a fix made on `main` reaches it with `git merge main`, and a dev feature that is ready
reaches stable with `git merge dev` (a fast-forward while `main` has nothing new). If InFrame is already open in a Meet tab, reload the tab
before using the other bookmark: a second click only brings back the copy that is running.

## What was tested

`npm test`: the terminal in your video (the key mapping; the screen kept as lines of runs, each with its column, wide characters and box lines on their own; where the painter puts every run, colour, underline and cursor; a real helper with a real program and a real connection: one door that only this computer and meet.google.com can use, typing and pasting, a tab that reloads, the program ending, the helper stopping, the command line and Ctrl+C), the bubble dragged anywhere (it moves by what the mouse moved, adds up, stops at the video's edge with all of it inside, stays inside when the size grows, a corner snaps it back, and it is drawn where it was put); the laser pointer (off at first and nothing drawn even with a hand in view; on, with no hand, a dot at the middle that stays a few seconds and then goes; the dot on the hand as it opens, closes and curls its fingers; a still hand giving a still dot; the tracker going quiet for most of a second, or the hand out of view, leaving it where it was; two hands, the one that had it keeping it; off or leaving Presentation taking it away; reduced motion; the dot on your fingertip in the picture Meet shows you and on the other side of the slide for everyone else; how far it trails at 30 and at 10 tracker readings a second; what is drawn, its size and colour); the presenter bubble (where it sits in each corner and size, the box inside the camera picture at any zoom, moving in and out, nothing stretched on the way, following a face: easing, a wobble ignored, a lost face holding the box, the edge, the zoom staying yours); the pose reading at six angles; the two-finger move (as far as the hand moves, at 15, 10 and 8 readings a second, through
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
modes, the snapshots remembered after a reload, the Terminal tab (a real helper and a program that draws a red and a blue block: Show puts the terminal in the sent video the right way round, typing in the tab reaches the program and its answer is in the video, Hide, Disconnect, presentation mode, a helper that is out of date, a helper that stops or a program that ends taking the card out, keys never reaching Meet's own listeners, a paste into the terminal and not the Text tab), closing with × (the slide leaves the video, the panel goes, the video keeps
running), presentation mode (the panel's six tabs and every row fitting its width, also with the text a third bigger; the panel not scrolling sideways or being pushed out with the camera off or on, the minimise button and the panel going see-through when the pointer is off it; the folds (shut at first, a title opens and shuts one, remembered, one setting across the tabs, the order of the Show button, What others see, the folds and the file, shutting one leaves the picture where it was); the bubble dragged on What others see (a press on the window or on the corner of the circle's square moves nothing, it lands where the mouse let go, stops at the video's edge, no corner lit, a corner button snaps it back, it can be picked up again from there); the Laser pointer button: off at first, no Flip button, a dot at the middle, "Laser on" in the header, Lock hidden while it is on, the dot following an open hand, a fist and two fingers (the hands move no card), drawn where the fingertip is in the sent frame, waiting when the hand leaves and then fading, a hand coming back, off giving Lock back, leaving Presentation turning it off, nothing in Normal; the window fitted to the whole video with dark bars and no card, you in a circle at the bottom right, a rounded square, the size slider, the four corners, the box dragged and zoomed on the camera copy, the real face model loading and running on the page, a scripted face pulling the box, following turned off by the mouse and the model let go, nothing shown meaning no bubble, back to Normal with the card as it was), the card's shape (Landscape, Portrait, Square, and back), the handles on the preview and the corners of the thumbnail box, the tab order, sharing a window (a stand-in for Chrome's picker, including Share something else with the picker held open: cancel, share, the card's shape and colours the right way round, zoom, Chrome's Stop sharing, ending it from the panel, × letting go), the text card beside a slide (both in the video; bottom-centre at first; two fingers on it move only it; Lock; Top/Bottom; a drag on the preview; a paste into its box goes in at the cursor), the Text and Picture tabs (typing only types and Meet's page hears no keys; nothing shown until Show; the text's size
sets its height; a bigger size and another font change the video; a long text shrinks to fit; real keyboard pastes of words, of a picture, and of
both at once (words win); a paste into the tab in the video takes the card out until Show; the picture the right way round; zoom; moved by two fingers; a dropped picture; an SVG refused; a paste outside
the panel left alone; nothing pasted in the browser's storage after ×), and the bookmark opening it afresh, 20 times (past the 16 graphics contexts Chrome allows; none is dropped), Lock my gestures (the hands then do nothing), the two-hand resize, the two-finger move (and that a swipe and a pinch change nothing), dragging and
scrolling on the preview, a wrong file refused, an Excel file, a dropped file, the cost per frame, hiding, and no security-policy
complaints.

**Not tested**: the laser with a real hand on a real Meet call (how closely it keeps up: the tracker's own delay of about 50 to 100 ms is on top of the dot's lag, which the offline checks measure; a finger pointed straight at the camera may read a little off); how the see-through panel feels (its idle see-through level, .34, and its 0.45 s wait are first guesses); the bubble on a real Meet call (whether Meet trims the video's edges, how it looks in a small tile, the cost with a real camera); a face model run on the author's own webcam (it was run on a still portrait photo moved about, and found the face every time, but only that); real hands in front of a real webcam (the thresholds are first guesses), a live Google Meet call with these changes,
decks made in PowerPoint itself (the samples are made with python-pptx), Meet's background effects, CPU over a long call, touch
screens, other browsers.

## Layout

- `index.html`, `src/page.ts`, `src/instructions-page.ts`, `src/style.css`: the site's page
- `src/brand.ts`: the name, in one place
- `src/bookmarklet.ts`: the bookmark (the Meet loader)
- `terminal/`: the helper for the Terminal tab (`host.mjs` the program and the one door, `screen.mjs` the screen kept as coloured runs with their columns, `cli.mjs` the command line), and `scripts/build-helper.mjs` (bundles it into the package the site serves); `src/meet/`: `terminal-panel.ts`, `term-client.ts`, `term-keys.ts` and `term-protocol.ts` (the tab and what it says to the helper), `term-draw.ts` and `terminal-card.ts` (the terminal drawn onto the card), `main.ts` (the tool in Meet), `camera.ts` (wrapping the camera), `hand-model.ts` and `face-model.ts` (MediaPipe's hand and face models on the page's thread, loaded by `vision.ts`), `presenter.ts` (the presentation-mode bubble),
  `deck.ts` (slides, modes, snapshots, the card), `deck-gestures.ts` (the two-finger move), `panel.ts`, `deck-panel.ts` and `presenter-panel.ts` (the panel,
  the snapshot picker and the You tab)
- `src/sheet/`: reading and drawing: `open.ts` (which kind), `zip.ts`, `pptx.ts` (PowerPoint), `read.ts` and `chart.ts` (Excel, and
  charts in both), `drawingml.ts` (fills, lines, text), `xml.ts`, `numfmt.ts`, `color.ts`, `types.ts`, `draw-sheet.ts`,
  `draw-shapes.ts`, `draw-chart.ts`, `fonts.ts`
- `src/hands/`, `src/common/`: the hand rig, pose, scripted hands, and shared hand maths
- `scripts/`: the checks, the sample builders (`deckkit.py` has the deck helpers), the deploy script
- `public/`: the samples, the hand model and MediaPipe, `NOTICE.md` and `LICENSES/` (published with the site)
- `dev/slides.html`: development only: every slide of a file on one page
