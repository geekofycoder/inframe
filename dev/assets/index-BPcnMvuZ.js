(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);new MutationObserver(e=>{for(let t of e)if(t.type===`childList`)for(let e of t.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&n(e)}).observe(document,{childList:!0,subtree:!0});function t(e){let t={};return e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),t.credentials=e.crossOrigin===`use-credentials`?`include`:e.crossOrigin===`anonymous`?`omit`:`same-origin`,t}function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}})();var e={name:`InFrame`,id:`inframe`,tagline:`Your slides in your Google Meet video, beside you.`,repo:`https://github.com/geekofycoder/inframe`},t=`2147483647`;function n(n,r={}){let i=r.meetHosts??[`meet.google.com`],a=e.name;return[`(function(){`,`var U=${JSON.stringify(n)};`,`function note(t){var n=document.createElement('div');n.textContent=t;n.setAttribute('role','status');`,`n.style.cssText='position:fixed;left:50%;top:16px;transform:translateX(-50%);max-width:min(480px,90vw);padding:10px 14px;border-radius:8px;background:#1f1e25;color:#ecebf2;border:1px solid #46c2b4;font:500 14px/1.4 system-ui,sans-serif;z-index:${t}';`,`document.documentElement.appendChild(n);setTimeout(function(){n.remove()},7000)}`,`if(${JSON.stringify(i)}.indexOf(location.hostname)<0){note(${JSON.stringify(`${a} works in Google Meet: open your meeting at meet.google.com and click this bookmark there.`)});return}`,`if(window.__${e.id}){window.__${e.id}.show();return}`,`var B=new URL('./',U).href;`,`fetch(B+'meet.js').then(function(r){if(!r.ok)throw Error('HTTP '+r.status);return r.text()}).then(function(t){`,`var u=URL.createObjectURL(new Blob([t],{type:'text/javascript'}));`,`try{if(window.trustedTypes)u=trustedTypes.createPolicy('${e.id}-loader',{createScriptURL:function(x){return x}}).createScriptURL(u)}catch(e){note(${JSON.stringify(`${a} downloaded, but Meet's security settings would not let it run.`)});return}`,`var s=document.createElement('script');s.dataset.base=B;${r.test?`s.dataset.test='1';`:``}s.src=u;`,`s.onerror=function(){note(${JSON.stringify(`${a} downloaded, but Meet's security settings stopped it from running.`)})};`,`document.head.appendChild(s)}).catch(function(e){note(${JSON.stringify(`${a} could not start (`)}+e.message+'). Your network may block '+B)})`,`})();`].join(``)}function r(e){return`javascript:`+encodeURIComponent(n(e))}function i(t){let n=new URL(location.href);n.search=``,n.hash=``;let i=n.href,a=r(i),o=e.name,s=/\/dev\/(index\.html)?$/.test(n.pathname),c=s?`${o} dev`:o;t.innerHTML=`
    <main class="shell">
      <header class="top">
        <h1>${c}</h1>
        <p>${e.tagline} Open a PowerPoint or Excel file in Google Meet, and its slides appear on a card beside you in your own camera video, so everyone in the call sees you and the slide together. Show whole slides, or snapshots of just the part you are talking about. Move the card with your hand. The file and the video stay in your browser; nothing is uploaded.</p>
      </header>

      <section class="block">
        <h2>Add it to your bookmarks</h2>
        <p>Drag this button to your bookmarks bar.</p>
        <p><a id="bookmarklet" class="btn primary" href="#">${c}</a></p>
        ${s?`<p class="note dev-note">This is the dev version: it has features still being tried, such as the Terminal tab. The <a href="../">stable version</a> has its own bookmark. If ${o} is already open in your Meet tab, reload the tab before you click this bookmark: a second click only brings back the copy that is running.</p>`:``}
        <p class="muted">If you cannot drag it, copy the code and paste it as the address of a new bookmark.</p>
        <p class="note">Had the Hand globe bookmark? ${o} replaces it (the globe was removed). Delete the old bookmark and drag this one.</p>
        <div class="row">
          <button type="button" class="btn" id="copy">Copy the bookmarklet code</button>
          <span class="muted" id="copied" role="status"></span>
        </div>
        <p class="muted">It works on meet.google.com. Elsewhere it only says so.</p>
      </section>

      <section class="block">
        <h2>Present in a Google Meet call</h2>
        <ol>
          <li>Join your call and click the bookmark. A small panel appears at the top left of Meet. Drag its title bar to move it; click the title bar to fold it.</li>
          <li>Turn your camera off and on once with Meet's camera button. The bookmark can only see a camera that Meet starts after the bookmark ran, and the panel reminds you until it can see one.</li>
          <li>Drop a .pptx or .xlsx file on the panel, or choose one. Each slide (each sheet of a workbook) can be shown. Hidden slides are left out.</li>
          <li>Press Show in my video. Use ‹ and › to change slide.</li>
          <li>What others see, right under the Show button, is your video as the call sees it, the right way round. Your own Meet preview is a mirror, so its writing looks backwards to you only. Under it, Zoom and move and Size, shape and place are folded away: press a title to open one.</li>
          <li>When you are done, press × at the right of the panel's title bar. The slide leaves your video at once, the file is let go, and the panel closes. Click the bookmark again for a fresh panel (no need to turn the camera off and on again). Snapshots you saved for a file come back when you open that file again.</li>
        </ol>
      </section>

      <section class="block">
        <h2>Entire presentation, or a specific part</h2>
        <p>The panel has two modes.</p>
        <dl>
          <dt>Entire presentation</dt>
          <dd>Whole slides. You can still zoom in: drag the box on the small picture of the slide, or scroll on it.</dd>
          <dt>Specific part</dt>
          <dd>Snapshots: parts of slides you have boxed. Press Take a snapshot, drag a box round the part you want on the large picture of the slide, then Present this part (or Save for later). Prepare a few before the meeting, then step through them; or take one on the spot when something comes up. Snapshots are remembered for the file in this browser.</dd>
        </dl>
      </section>

      <section class="block">
        <h2>Text and pictures</h2>
        <p>Besides slides, the panel has a Text tab (where it opens), a Screen tab, a Picture tab and a Terminal tab. The main card shows the slide, the picture or a window you share: whatever you last pressed Show in my video for. Text is its own card, beside it or alone. The cards stay where you put them, and a tab turns blue while what it holds is in your video.</p>
        <dl>
          <dt>Text</dt>
          <dd>Paste or type text in the box, choose a font, a size and an alignment, then press Show in my video. It appears on its own white card with dark writing, at the bottom in the middle at first (Left, Centre, Right and Top, Middle, Bottom move it), and changes as you change it. Long text is made smaller to fit the video. Only plain text is kept: bold, colours and bullets are dropped, line breaks are kept.</dd>
          <dt>Picture</dt>
          <dd>Copy a screenshot (on a Mac ⌘⌃⇧4, on Windows Windows key+Shift+S) or any picture, click the panel and paste (⌘V or Ctrl+V), or drop a picture on it. Press Show in my video. You can zoom into part of it, as with slides. PNG, JPEG, WebP and GIF work; iPhone HEIC photos and SVG drawings do not.</dd>
          <dt>Screen</dt>
          <dd>Press Share a window and choose a window or a browser tab in Chrome's box. On the dev site you can also press Share an Android phone: plug the phone in, turn on USB debugging in its Developer options, choose it in Chrome's box and tap Allow on the phone, and its screen goes on the same card (nothing is installed on the phone; turn on Do Not Disturb first). Its live picture shows in the panel; press Show in my video to put it on the card beside you. You can zoom into part of it, as small text is soft at video size. While you share, Share something else opens the picker again without stopping first. Stop sharing, or Chrome's own Stop sharing bar, takes it out of your video. Do not choose the browser window that holds the call: it would show your video back inside itself.</dd>
          <dt>Terminal</dt>
          <dd>Put a terminal in your video. Start the InFrame terminal helper on your own computer with one command, run in the folder you want to show (the tab shows it with a Copy command button; it needs Node.js, and nothing else to install). Then press Show in my video: the terminal appears on the card beside you, or fills the video in presentation mode, and everyone on the call watches it live. You type in the tab, not in the helper's window. Nobody else needs a link, a tunnel or the helper. Hide from my video takes it out; the card also leaves by itself if the program ends. To end everything, press Ctrl+C in the window where you ran the command. Everything on the terminal is in your video and in any recording while it is shown.</dd>
        </dl>
        <p>A paste anywhere on the panel goes to Text when you copied words, and to Picture when you copied a picture. It is never shown until you press Show, as a clipboard can hold something private: if that tab is in your video when you paste, the card leaves the video until you press Show again. Typing in the text box changes the video as you type. Nothing you paste is saved: closing with × or reloading Meet clears it. A paste into Meet's chat is left alone.</p>
      </section>

      <section class="block">
        <h2>Presentation mode</h2>
        <p>At the top of the panel, Normal is what you have been using: a card beside you. Presentation makes what you show (slides, a picture or a shared window) fill your video, with you in a small circle or rounded square in a corner, as online tutors do.</p>
        <ul>
          <li>Press Presentation, then Show in my video on the Slides, Picture or Screen tab. The bubble slides in; with nothing shown, your video is just your camera.</li>
          <li>The You tab (it appears with Presentation) shows your camera with a box on it: the part of you in the bubble. Drag the box, or drag a corner of it or scroll to zoom. Choose Circle or Rounded, a size, and a corner (bottom right at first). To put the bubble anywhere else, drag it on the What others see picture; a corner button snaps it back.</li>
          <li>Follow my face (off at first) keeps your head in the bubble when you lean or move. It downloads a small face model (230 KB) the first time. Taking the box with the mouse turns it off.</li>
          <li>Laser pointer (a button under the Normal | Presentation switch, off at first): press it and a red dot comes up in your video, then follows your hand (the tip of your index finger, whatever the hand is doing). While it is on, the hands move no cards. Meet shows you a mirror of your video, so the dot sits on your fingertip in your own picture, and everyone else sees it on the same part of the slide. Press it again to put it away.</li>
          <li>Phone remote (dev site; the button beside Laser pointer): use an Android phone, on a USB cable, as a remote for your slides. Turn on USB debugging on the phone, press Phone remote, choose the phone in Chrome's box and tap Allow on the phone; its browser opens a page that shows your slide. A quick flick across it changes the slide, two fingers pinch to zoom and drag to move the zoomed part, two quick taps show the whole slide again, and a finger pressed and held (for about a quarter of a second) is the laser: a red dot in your video at the same place of the slide. It works for slides (not for a picture, a window or the terminal) and zooms whole slides, not a saved part. Everything goes over the cable, nothing is installed on the phone, and a random code in the page's address keeps other apps on the phone out. The phone cannot be on the Screen tab at the same time. Press the button again (it then says Disconnect, and the line under it names your phone) or go back to Normal to let the phone go.</li>
          <li>Size, Shape and Place do not apply, as the picture fills the video. Text still shows on its own card, on top.</li>
        </ul>
      </section>

      <section class="block">
        <h2>Mouse, keys and hands</h2>
        <ul>
          <li>Keys work when you have clicked on the panel (its edge lights up blue while the keys are on), so typing in Meet's chat never changes a slide: ← → change slide (or snapshot), ↑ ↓ make the card bigger or smaller (on the Text tab, the text), + − zoom, 0 the whole slide or picture, P show or hide, S take a snapshot, E switch between Entire and Specific. Typing in the Text tab's box only types.</li>
          <li>The mouse: drag the slide on the What others see picture to put it anywhere, and scroll on it to resize it, or drag the dots on its corners and sides to resize it or change its shape. Left, Centre and Right put it at a side. Shape makes the card Landscape, Portrait or Square: it then shows a part of the picture, which you move and zoom with the box on the thumbnail.</li>
          <li>Your hand: hold up two fingers (index and middle) and move your hand; the card follows, whether it shows a slide, text or a picture; with text in the video too, your hand takes the card nearest it. Lower the fingers to let go. Pinch with both hands and spread them apart to make the card bigger, or bring them together to make it smaller (with text, the text gets bigger or smaller).</li>
          <li>Lock my gestures, on the panel (or L), stops your hands moving or resizing the card, so talking with your hands never shifts it. Press Unlock my gestures to use them again.</li>
        </ul>
      </section>

      <section class="block">
        <h2>Good to know</h2>
        <ul>
          <li>Built and checked in Chrome. Other Chromium browsers, such as Edge and Brave, should work too. The hand tracking downloads about 25 MB the first time (Follow my face adds 230 KB when you turn it on).</li>
          <li>Slides are drawn in your browser from the file: text, shapes and arrows, pictures, tables and the usual charts. Animations are not played (everything on a slide shows at once). SmartArt, video, special text effects and Excel's conditional formatting are not drawn yet; the panel says when a slide has them.</li>
          <li>A whole slide is small in a video. Zoom in, or use snapshots, for anything with small text. Turn off Meet's background blur or background image while presenting: they may blur the slide.</li>
          <li>It was checked against a stand-in page that sends Meet's security rules. The source code and its licences are at <a href="${e.repo}">${e.repo.replace(`https://`,``)}</a>.</li>
        </ul>
      </section>
    </main>`;let l=t.querySelector(`#bookmarklet`);l.href=a,l.addEventListener(`click`,e=>{e.preventDefault()});let u=t.querySelector(`#copied`);t.querySelector(`#copy`).addEventListener(`click`,async()=>{try{await navigator.clipboard.writeText(a),u.textContent=`Copied. Paste it as the address of a new bookmark.`}catch{u.textContent=`Could not copy. Right-click the ${c} button and choose "Copy link address".`}})}var a=document.getElementById(`app`);if(!a)throw Error(`The page has no #app element.`);document.title=e.name,i(a);