// Offline checks for reading the phone's video (src/meet/phone-h264.ts): H.264 as the phone's screen recorder writes it is cut into
// pictures however the bytes arrive. The decoding and drawing are checked in the browser suite; the USB side only with a real phone.
import { AnnexBReader, codecOf, sameBytes } from '../src/meet/phone-h264.ts';
import type { Picture } from '../src/meet/phone-h264.ts';
import { HOPELESS_QUEUE, KEY_WAIT_MS, MIN_DRAW_GAP_MS, resyncReason, RESYNC_GAP_MS, shouldDraw } from '../src/meet/phone-pace.ts';
import { fitSize, LADDER, parseWmSize, phoneWords, recorderArgs, stoppedMessage } from '../src/meet/phone-recorder.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const bytes = (...n: number[]): Uint8Array => Uint8Array.from(n);
const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const SC3 = bytes(0, 0, 1);
const SC4 = bytes(0, 0, 0, 1);
/** NAL units, as the recorder writes them. */
const SPS = bytes(0x67, 0x42, 0xc0, 0x1f, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0);
const SPS2 = bytes(0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x50, 0x05, 0xbb, 0x01);
const PPS = bytes(0x68, 0xce, 0x3c, 0x80);
const IDR = bytes(0x65, 0x88, 0x84, 0x00, 0x33, 0xff, 0x21);
const P1 = bytes(0x41, 0x9a, 0x24, 0x6c, 0x41, 0xff, 0x10);
const P2 = bytes(0x41, 0x9a, 0x26, 0x6d, 0x42, 0xfe, 0x11);
const P2b = bytes(0x41, 0x0a, 0x77, 0x31, 0x05); // a second slice of one picture: it does not start at the top (first bit 0)
const AUD = bytes(0x09, 0xf0);
const SEI = bytes(0x06, 0x05, 0x04, 0xde, 0xad, 0xbe, 0xef, 0x80);
const FILLER = bytes(0x0c, 0xff, 0xff, 0xff);
const withSC = (sc: Uint8Array, ...nals: Uint8Array[]): Uint8Array => cat(...nals.flatMap((n) => [sc, n]));

/** What a picture holds, as the NAL unit types in order. */
const types = (p: Picture): number[] => {
  const out: number[] = [];
  for (let i = 0; i + 4 < p.data.length; i++) if (p.data[i] === 0 && p.data[i + 1] === 0 && p.data[i + 2] === 0 && p.data[i + 3] === 1) out.push(p.data[i + 4] & 0x1f);
  return out;
};
const all = (r: AnnexBReader, chunks: Uint8Array[]): Picture[] => [...chunks.flatMap((c) => r.push(c)), ...r.flush()];

// ------------------------------------------------------------------ the codec name
check('codec: the decoder\'s name comes from the profile, constraint flags and level of the parameter set', codecOf(SPS) === 'avc1.42c01f' && codecOf(SPS2) === 'avc1.640028');
check('codec: the same parameter set is recognised, and another is not', sameBytes(SPS, SPS.slice()) && !sameBytes(SPS, SPS2) && !sameBytes(null, SPS) && !sameBytes(SPS, null));

// ------------------------------------------------------------------ cutting a stream into pictures
{
  const stream = withSC(SC4, SPS, PPS, IDR, P1, P2);
  const r = new AnnexBReader();
  const first = r.push(stream);
  check('pictures: a picture is complete when the next one has started (the last waits)', first.length === 2);
  const rest = r.flush();
  check('pictures: and is complete when nothing more is coming (the screen is still)', rest.length === 1);
  const pics = [...first, ...rest];
  check('pictures: the key picture holds the parameter sets and the IDR slice, in order', JSON.stringify(types(pics[0])) === '[7,8,5]' && pics[0].key && pics[0].sps !== null && sameBytes(pics[0].sps, SPS));
  check('pictures: the others are single slices and not key pictures', JSON.stringify(types(pics[1])) === '[1]' && !pics[1].key && pics[1].sps === null && JSON.stringify(types(pics[2])) === '[1]' && !pics[2].key);
  check('pictures: each NAL unit is written after a four byte start code, ready for the decoder', pics[1].data[0] === 0 && pics[1].data[1] === 0 && pics[1].data[2] === 0 && pics[1].data[3] === 1 && sameBytes(pics[1].data.slice(4), P1));
}

// ------------------------------------------------------------------ however the bytes arrive
{
  const stream = withSC(SC4, SPS, PPS, IDR, P1, P2);
  const whole = all(new AnnexBReader(), [stream]);
  const bytewise = all(new AnnexBReader(), [...stream].map((b) => bytes(b)));
  const odd = all(new AnnexBReader(), [stream.slice(0, 5), stream.slice(5, 6), stream.slice(6, 31), stream.slice(31, 32), stream.slice(32)]);
  const same = (a: Picture[], b: Picture[]): boolean => a.length === b.length && a.every((p, i) => sameBytes(p.data, b[i].data) && p.key === b[i].key);
  check('chunks: one byte at a time gives the same pictures as all at once (a start code split anywhere is found)', whole.length === 3 && same(whole, bytewise));
  check('chunks: and so does any other split', same(whole, odd));
}
{
  const mixed = cat(SC3, SPS, SC4, PPS, SC3, IDR, SC4, P1, SC3, P2);
  const pics = all(new AnnexBReader(), [mixed]);
  check('start codes: three byte and four byte ones in one stream', pics.length === 3 && pics[0].key && sameBytes(pics[1].data.slice(4), P1) && sameBytes(pics[2].data.slice(4), P2));
}
{
  const padded = cat(SC4, SPS, bytes(0), SC4, PPS, bytes(0, 0), SC4, IDR, bytes(0), SC4, P1);
  const pics = all(new AnnexBReader(), [padded]);
  check('start codes: zero bytes in front of a start code belong to it and not to the NAL unit before', pics.length === 2 && sameBytes(pics[0].data.slice(-IDR.length), IDR) && sameBytes(pics[1].data.slice(4), P1));
}

{
  // a picture is let go as soon as the first bytes of the next one show that it has started, not a whole picture later
  const r = new AnnexBReader();
  const early = r.push(cat(withSC(SC4, SPS, PPS, IDR), SC4, P1.slice(0, 2)));
  const more = r.push(P1.slice(2));
  const last = r.flush();
  check('latency: the picture is out when the next one\'s first two bytes have arrived (before that one is whole)', early.length === 1 && early[0].key && more.length === 0 && last.length === 1 && sameBytes(last[0].data.slice(4), P1));
}

// ------------------------------------------------------------------ what starts a picture
{
  const twoSlices = withSC(SC4, SPS, PPS, IDR, P1, P2b, P2);
  const pics = all(new AnnexBReader(), [twoSlices]);
  check('slices: a slice that does not start at the top of the screen belongs to the picture before it', pics.length === 3 && JSON.stringify(types(pics[2])) === '[1]' && JSON.stringify(types(pics[1])) === '[1,1]');
}
{
  const withAud = withSC(SC4, AUD, SPS, PPS, IDR, AUD, P1, AUD, P2);
  const pics = all(new AnnexBReader(), [withAud]);
  check('delimiters: a picture starts at an access unit delimiter', pics.length === 3 && JSON.stringify(types(pics[0])) === '[9,7,8,5]' && JSON.stringify(types(pics[1])) === '[9,1]');
}
{
  const withSei = withSC(SC4, SPS, PPS, IDR, SEI, P1, SEI, P2);
  const pics = all(new AnnexBReader(), [withSei]);
  check('delimiters: a SEI message goes with the picture that follows it', pics.length === 3 && JSON.stringify(types(pics[1])) === '[6,1]');
}
{
  const noisy = withSC(SC4, SPS, PPS, IDR, FILLER, P1);
  const pics = all(new AnnexBReader(), [noisy]);
  check('filler: NAL units that are not needed to show a picture are left out', pics.length === 2 && JSON.stringify(types(pics[0])) === '[7,8,5]');
}
{
  const turned = withSC(SC4, SPS, PPS, IDR, P1, SPS2, PPS, IDR, P2);
  const pics = all(new AnnexBReader(), [turned]);
  check('new size: a new parameter set after pictures starts a new picture and is reported, so the decoder can start again', pics.length === 4 && pics[2].key && sameBytes(pics[2].sps, SPS2) && sameBytes(pics[0].sps, SPS) && pics[1].sps === null);
}

// ------------------------------------------------------------------ a stream that is not video, a stream that starts late
{
  const r = new AnnexBReader();
  const none = r.push(bytes(...Array.from({ length: 5000 }, (_, i) => 0x30 + (i % 7))));
  check('noise: text that is not video gives no pictures, and does not pile up', none.length === 0 && r.flush().length === 0);
}
{
  const late = cat(bytes(0x45, 0x52, 0x52), withSC(SC4, SPS, PPS, IDR, P1));
  const pics = all(new AnnexBReader(), [late]);
  check('garbage: bytes in front of the first start code are dropped', pics.length === 2 && pics[0].key);
}
{
  const r = new AnnexBReader();
  const got = [...r.push(withSC(SC4, SPS, PPS, IDR)), ...r.push(bytes(0, 0)), ...r.flush()];
  check('a lone picture: shown at once when the screen is still (flush), once', got.length === 1 && got[0].key && r.flush().length === 0);
}
{
  // a long key picture arriving in small pieces is not cut short and is not scanned again and again
  const big = cat(bytes(0x65, 0x88), Uint8Array.from({ length: 200_000 }, (_, i) => 0x10 + (i % 200)));
  const stream = withSC(SC4, SPS, PPS, big, P1);
  const r = new AnnexBReader();
  const t = Date.now();
  let pics: Picture[] = [];
  for (let at = 0; at < stream.length; at += 4096) pics = pics.concat(r.push(stream.slice(at, at + 4096)));
  pics = pics.concat(r.flush());
  check('big picture: a 200 KB key picture in 4 KB pieces comes out whole, quickly', pics.length === 2 && pics[0].data.length === 4 + SPS.length + 4 + PPS.length + 4 + big.length && Date.now() - t < 1500, `${Date.now() - t} ms`);
}

// ------------------------------------------------------------------ what to ask the phone's recorder for
{
  check('screen size: "Physical size" is read, with Windows line ends and extra spaces', JSON.stringify(parseWmSize('Physical size: 1080x2400\r\n')) === '{"w":1080,"h":2400}' && JSON.stringify(parseWmSize('  Physical size:  1440 x 3120  ')) === '{"w":1440,"h":3120}');
  check('screen size: an "Override size" (the one the person set, the one on screen) wins over the physical one', JSON.stringify(parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600\n')) === '{"w":720,"h":1600}' && JSON.stringify(parseWmSize('Override size: 720x1600\nPhysical size: 1080x2400')) === '{"w":720,"h":1600}');
  check('screen size: nothing readable (an error, empty, zero) is no size, not a guess', parseWmSize('') === null && parseWmSize('/system/bin/sh: wm: not found') === null && parseWmSize('Physical size: 0x0') === null);
  const big = fitSize({ w: 1080, h: 2400 }, 1280);
  check('fit: a tall 1080 x 2400 screen becomes 576 x 1280 (the same shape, the long side at most 1280)', big.w === 576 && big.h === 1280);
  check('fit: landscape is the same the other way round, and 1440 x 3120 also fits', JSON.stringify(fitSize({ w: 2400, h: 1080 }, 1280)) === '{"w":1280,"h":576}' && fitSize({ w: 1440, h: 3120 }, 1280).h === 1280 && fitSize({ w: 1440, h: 3120 }, 1280).w === 576);
  check('fit: a screen already small enough keeps its size, rounded down to a multiple of 16', JSON.stringify(fitSize({ w: 720, h: 1280 }, 1280)) === '{"w":720,"h":1280}' && JSON.stringify(fitSize({ w: 1080, h: 1920 }, 2000)) === '{"w":1072,"h":1920}');
  let ok = true;
  for (const [w, h] of [[1080, 2400], [1440, 3200], [1220, 2712], [2160, 3840], [800, 1280], [333, 777], [1, 5000]]) for (const long of [1280, 1024, 720]) {
    const r = fitSize({ w, h }, long);
    if (r.w % 16 !== 0 || r.h % 16 !== 0 || r.w < 16 || r.h < 16 || Math.max(r.w, r.h) > Math.max(long, 16)) ok = false;
  }
  check('fit: for any screen, every side is a multiple of 16, at least 16, and the long side is at most the limit', ok);
  const a0 = recorderArgs(0, { w: 1080, h: 2400 });
  const a1 = recorderArgs(1, { w: 1080, h: 2400 });
  const a2 = recorderArgs(2, { w: 1080, h: 2400 });
  check('recorder: the first try is 576x1280 at 6 Mbit/s with the three minute limit, writing to the pipe', a0.join(' ') === 'screenrecord --output-format=h264 --bit-rate 6000000 --time-limit 180 --size 576x1280 -');
  check('recorder: each try after a stop at once is smaller and lighter (1024, then 720 long side)', a1.includes('--size') && a1[a1.indexOf('--size') + 1] === '448x1024' && a1[a1.indexOf('--bit-rate') + 1] === '4000000' && a2[a2.indexOf('--size') + 1] === '320x720' && a2[a2.indexOf('--bit-rate') + 1] === '2500000');
  check('recorder: after the last step the same settings are used again, and a try below zero is the first', recorderArgs(9, { w: 1080, h: 2400 }).join(' ') === a2.join(' ') && recorderArgs(-3, { w: 1080, h: 2400 }).join(' ') === a0.join(' ') && LADDER.length === 3);
  check('recorder: when the screen size could not be read no size is given (the recorder picks one), and the pipe is still last', !recorderArgs(0, null).includes('--size') && recorderArgs(0, null).at(-1) === '-');
  const text = (t: string): Uint8Array => new TextEncoder().encode(t);
  check('phone\'s words: the error a recorder prints is read, with line ends and runs of spaces tidied', phoneWords(text('ERROR: unable to configure   the encoder\r\n(err=-38)\n')) === 'ERROR: unable to configure the encoder (err=-38)');
  check('phone\'s words: video, nothing, and a few stray bytes are not words', phoneWords(withSC(SC4, SPS, PPS, IDR)) === '' && phoneWords(new Uint8Array(0)) === '' && phoneWords(bytes(0x30, 0x00, 0x01)) === '' && phoneWords(text('\n\n  ')) === '');
  check('phone\'s words: a long message is cut at 200 characters', phoneWords(text('x'.repeat(500) + ' abcd')).length === 201 && phoneWords(text('x'.repeat(500))).endsWith('…'));
  const said = stoppedMessage('ERROR: encoder busy', 'Pixel 8, Android 14');
  check('message: it names the phone, quotes what the phone said, and says what to do', said.includes('(Pixel 8, Android 14)') && said.includes('“ERROR: encoder busy”') && /Unlock the phone/.test(said) && /Stop sharing/.test(said));
  check('message: without words or a phone name it is still a sentence, with nothing empty in it', !/\(\)|“”/.test(stoppedMessage('', '')) && /keeps stopping\./.test(stoppedMessage('', '')));
}

// ------------------------------------------------------------------ keeping up: what is drawn, and when to start again
{
  check('draw: a picture with none waiting behind it is always drawn (the newest picture is always the one on screen)', shouldDraw(0, 0) && shouldDraw(0, 3) && shouldDraw(-1, 0));
  check('draw: with pictures waiting behind it, one is drawn only if the last draw was at least 16 ms ago', !shouldDraw(5, 3) && !shouldDraw(1, 15.9) && shouldDraw(1, 16) && shouldDraw(40, 200) && MIN_DRAW_GAP_MS === 16);
  // a stall, then 48 pictures come out together: only the first and the last are drawn
  let drawn = 0;
  let last = -1000;
  for (let i = 0; i < 48; i++) if (shouldDraw(47 - i, 0 + (i === 0 ? 1000 : 0))) { drawn++; last = i; }
  check('draw: after a stall a burst of 48 pictures is drawn as 2 (the first, and the last with none behind it)', drawn === 2 && last === 47, String(drawn));
  // a 120 a second stream (8.3 ms apart) with one picture waiting each time: drawn at about 60 a second
  let sinceDraw = 100;
  let steady = 0;
  for (let i = 0; i < 120; i++) {
    sinceDraw += 1000 / 120;
    if (shouldDraw(1, sinceDraw)) {
      steady++;
      sinceDraw = 0;
    }
  }
  check('draw: a steady 120 pictures a second is drawn at about 60 a second (the drawing work is halved, nothing is skipped by the decoder)', steady >= 55 && steady <= 65, String(steady));
  const at = (o: Partial<{ queued: number; waitingForKeySince: number | null; now: number; lastResync: number }>) => resyncReason({ queued: 0, waitingForKeySince: null, now: 100_000, lastResync: -Infinity, ...o });
  check('start again: not while all is well, nor with a short queue (even a long one, up to the limit)', at({}) === null && at({ queued: 13 }) === null && at({ queued: HOPELESS_QUEUE }) === null);
  check('start again: when the decoder is more than a second behind (over 90 pictures waiting), and it says so', /behind/.test(at({ queued: HOPELESS_QUEUE + 1 }) ?? ''));
  check('start again: when pictures have been skipped for more than 1.5 s waiting for a key picture (not before)', at({ waitingForKeySince: 100_000 - KEY_WAIT_MS }) === null && /key picture/.test(at({ waitingForKeySince: 100_000 - KEY_WAIT_MS - 1 }) ?? '') && at({ waitingForKeySince: null }) === null);
  check('start again: not twice within 3 s, however bad (so a slow computer is not restarted over and over), and again after that', at({ queued: 500, lastResync: 100_000 - RESYNC_GAP_MS + 1 }) === null && at({ queued: 500, lastResync: 100_000 - RESYNC_GAP_MS }) !== null);
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll phone video checks passed');
process.exit(0);
