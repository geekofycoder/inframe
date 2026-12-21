// Offline checks for reading the phone's video (src/meet/phone-h264.ts): H.264 as the phone's screen recorder writes it is cut into
// pictures however the bytes arrive. The decoding and drawing are checked in the browser suite; the USB side only with a real phone.
import { AnnexBReader, codecOf, sameBytes } from '../src/meet/phone-h264.ts';
import type { Picture } from '../src/meet/phone-h264.ts';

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

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll phone video checks passed');
process.exit(0);
