// Opens an Android phone for the Screen tab: finds the USB side (loaded from the site only now, so the debug-bridge code costs nothing
// until someone asks for a phone), connects, and waits for the phone's first picture. Chrome opens its USB box only for a few seconds
// after a click, so the box is asked for FIRST, in the click, and the phone code downloads while the person chooses. The result is a PhoneHandle that
// ScreenShare.startWith keeps, in place of the stream Chrome's window picker gives.
//
// The browser suite has no phone, so with the test flag on it uses `window.__inframePhoneTest(say)` instead, which returns a stand-in
// PhoneLink (phone-video.ts) that writes real H.264 video. Everything after the USB side is then the real thing.

import { PhoneError, PhoneVideo } from './phone-video.ts';
import type { PhoneHandle, PhoneLink } from './phone-video.ts';
import type { RemoteLink } from './remote.ts';
import { importViaBlob } from './vision.ts';

type TestHook = (say: (text: string) => void) => Promise<PhoneLink>;
type RemoteHook = (say: (text: string) => void) => Promise<RemoteLink>;

/** The USB side (phone-usb.mjs): the phone's screen as video, and the phone remote. */
interface UsbModule {
  connectPhone(say: (text: string) => void, chosen: unknown): Promise<PhoneLink>;
  connectRemote(say: (text: string) => void, chosen: unknown): Promise<RemoteLink>;
}

/** What Chrome's USB box is asked to show: devices with an Android debug service. */
const ADB_FILTERS = [{ classCode: 0xff, subclassCode: 0x42, protocolCode: 1 }];

function requestFailed(error: unknown): PhoneError {
  const name = (error as { name?: string })?.name;
  if (name === 'NotFoundError') return new PhoneError('cancelled', 'No phone was chosen. Plug the phone in, unlock it, and press the button again.');
  if (name === 'SecurityError') return new PhoneError('gesture', 'Chrome wants a fresh click before it opens its USB box. Press the button again.');
  return new PhoneError('failed', `Chrome could not open its USB box (${error instanceof Error ? error.message : String(error)}).`);
}

/**
 * Asks Chrome's USB box for the phone and loads the USB side, at the same time. It must be called straight from a click: Chrome opens its
 * USB box only for a few seconds after one, so nothing before the box waits (the phone code downloads while the person chooses).
 */
async function reachUsb(base: string, say: (text: string) => void): Promise<{ usb: UsbModule; chosen: unknown }> {
  const usbApi = (navigator as unknown as { usb?: { requestDevice(options: unknown): Promise<unknown> } }).usb;
  if (!usbApi) {
    throw new PhoneError('no-usb', 'This page cannot use USB. Use a current Chrome or Edge, and check that the browser allows USB for this site (the lock icon next to the address).');
  }
  // both start now, in the click: nothing before this line waits, so Chrome still counts the click
  const asking = usbApi.requestDevice({ filters: ADB_FILTERS });
  const loading = importViaBlob(base + 'phone-usb.mjs');
  loading.catch(() => {}); // a cancelled box must not leave a stray rejection behind
  say('Choose the phone in the Chrome box…');
  let chosen: unknown;
  try {
    chosen = await asking;
  } catch (error) {
    throw requestFailed(error);
  }
  let usb: UsbModule;
  try {
    usb = (await loading) as UsbModule;
  } catch (error) {
    throw new PhoneError('failed', `The phone code could not be loaded (${error instanceof Error ? error.message : String(error)}). Check the network and try again.`);
  }
  return { usb, chosen };
}

/** `base` is the address of the site (ending in "/"): the USB side is phone-usb.mjs next to meet.js. */
export async function openPhone(base: string, test: boolean, say: (text: string) => void): Promise<PhoneHandle> {
  const hook = test ? (window as unknown as { __inframePhoneTest?: TestHook }).__inframePhoneTest : undefined;
  let link: PhoneLink;
  if (typeof hook === 'function') {
    link = await hook(say);
  } else {
    const { usb, chosen } = await reachUsb(base, say);
    link = await usb.connectPhone(say, chosen);
  }
  say(`Connected to ${link.name}. Waiting for its picture (touch the phone’s screen if nothing shows)…`);
  const video = new PhoneVideo(link);
  await video.start();
  return video.handle();
}

/** The phone remote: connects the phone and has its browser open the remote page (phone-usb.ts connectRemote). Call it straight from a click. */
export async function openRemote(base: string, test: boolean, say: (text: string) => void): Promise<RemoteLink> {
  const hook = test ? (window as unknown as { __inframeRemoteTest?: RemoteHook }).__inframeRemoteTest : undefined;
  if (typeof hook === 'function') return hook(say);
  const { usb, chosen } = await reachUsb(base, say);
  return usb.connectRemote(say, chosen);
}
