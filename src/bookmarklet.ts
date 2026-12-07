// The bookmarklet. On Google Meet it downloads meet.js from the site as text and runs it from a blob: address, through a Trusted
// Types policy, which is what Meet's security rules allow (see meet/main.ts); a second click brings its panel back. Anywhere else
// it only says that it works in Google Meet.
//
// The bookmark is saved in each person's browser and loads meet.js from the site, so meet.js can change without anyone dragging
// the bookmark again; a change to this file, or to the site's address, does need everyone to drag it again. Erasable TypeScript
// only, so it also runs under plain `node file.ts`.

import { BRAND } from './brand.ts';

const TOP = '2147483647';

export interface BookmarkletOptions {
  /** The hostnames where it runs. Only the browser checks change it. */
  meetHosts?: string[];
  /** Lets the browser checks feed scripted hands to the Meet script. The real bookmark never sets it. */
  test?: boolean;
}

/** The bookmarklet as plain JavaScript, for `siteUrl` (the address of the site's page; meet.js is next to it). */
export function bookmarkletCode(siteUrl: string, options: BookmarkletOptions = {}): string {
  const hosts = options.meetHosts ?? ['meet.google.com'];
  const name = BRAND.name;
  const lines = [
    '(function(){',
    `var U=${JSON.stringify(siteUrl)};`,
    "function note(t){var n=document.createElement('div');n.textContent=t;n.setAttribute('role','status');",
    `n.style.cssText='position:fixed;left:50%;top:16px;transform:translateX(-50%);max-width:min(480px,90vw);padding:10px 14px;border-radius:8px;background:#1f1e25;color:#ecebf2;border:1px solid #46c2b4;font:500 14px/1.4 system-ui,sans-serif;z-index:${TOP}';`,
    'document.documentElement.appendChild(n);setTimeout(function(){n.remove()},7000)}',
    // anywhere but Meet: say where it works
    `if(${JSON.stringify(hosts)}.indexOf(location.hostname)<0){note(${JSON.stringify(`${name} works in Google Meet: open your meeting at meet.google.com and click this bookmark there.`)});return}`,
    // on Meet: a second click brings the panel back; the first runs the Meet script
    `if(window.__${BRAND.id}){window.__${BRAND.id}.show();return}`,
    "var B=new URL('./',U).href;",
    "fetch(B+'meet.js').then(function(r){if(!r.ok)throw Error('HTTP '+r.status);return r.text()}).then(function(t){",
    "var u=URL.createObjectURL(new Blob([t],{type:'text/javascript'}));",
    `try{if(window.trustedTypes)u=trustedTypes.createPolicy('${BRAND.id}-loader',{createScriptURL:function(x){return x}}).createScriptURL(u)}catch(e){note(${JSON.stringify(`${name} downloaded, but Meet's security settings would not let it run.`)});return}`,
    `var s=document.createElement('script');s.dataset.base=B;${options.test ? "s.dataset.test='1';" : ''}s.src=u;`,
    `s.onerror=function(){note(${JSON.stringify(`${name} downloaded, but Meet's security settings stopped it from running.`)})};`,
    `document.head.appendChild(s)}).catch(function(e){note(${JSON.stringify(`${name} could not start (`)}+e.message+'). Your network may block '+B)})`,
    '})();',
  ];
  return lines.join('');
}

/** The bookmarklet as a `javascript:` address, ready to be a link's href or a bookmark's URL. */
export function bookmarkletHref(siteUrl: string): string {
  return 'javascript:' + encodeURIComponent(bookmarkletCode(siteUrl));
}
