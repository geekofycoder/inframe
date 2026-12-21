// The USB side of "Share an Android phone". Built into its own file (dist/phone-usb.mjs, scripts/build-phone.mjs) and loaded only
// when someone presses the button, so the Tango libraries (a browser version of Android's debug bridge, MIT) cost nothing for everyone
// else. phone.ts has already had Chrome's USB box pick the phone (Chrome opens that box only for a few seconds after a click, so it
// is asked for first, while this code downloads). This opens that device, signs in to the phone's debug service (the phone asks
// "Allow USB debugging?"), and starts the phone's own screen recorder (`screenrecord`, part of Android), whose H.264 output
// phone-video.ts decodes. Nothing is installed on the phone and no file is sent to it.
//
// Every failure a person is likely to meet has a short code and a plain sentence. phone-video.ts reads `code` and `message`.

import { Adb, AdbDaemonTransport } from '@yume-chan/adb';
import AdbWebCredentialStore from '@yume-chan/adb-credential-web';
import { AdbDaemonWebUsbDevice, matchFilters } from '@yume-chan/adb-daemon-webusb';
import { parseWmSize, recorderArgs } from './phone-recorder.ts';
import type { Size } from './phone-recorder.ts';
import type { PhoneLink } from './phone-video.ts';

/** The browser's USB types, taken from the library's own signature (they are not global here). */
type UsbDevice = ConstructorParameters<typeof AdbDaemonWebUsbDevice>[0];
type UsbApi = ConstructorParameters<typeof AdbDaemonWebUsbDevice>[2];

class PhoneError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PhoneError';
    this.code = code;
  }
}

/** The USB interface every Android debug service has. */
const ADB_INTERFACE = { classCode: 0xff, subclassCode: 0x42, protocolCode: 1 };

/** The phone has this long to be unlocked and to have "Allow USB debugging" tapped. */
const ALLOW_MS = 60_000;
const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function connectFailed(error: unknown): PhoneError {
  if (error instanceof AdbDaemonWebUsbDevice.DeviceBusyError) {
    return new PhoneError('busy', 'Another program is using the phone. If adb runs on this computer, stop it (run: adb kill-server), close Android Studio or scrcpy, and try again.');
  }
  return new PhoneError('failed', `The phone could not be opened (${text(error)}). Unplug it, plug it in again, and try again.`);
}

/** Lets go of a USB connection that never got as far as signing in. */
async function drop(device: AdbDaemonWebUsbDevice, connection: { writable: { close(): Promise<void> } } | null): Promise<void> {
  try {
    await connection?.writable.close();
  } catch {
    // already closed
  }
  try {
    if (device.raw.opened) await device.raw.close();
  } catch {
    // already closed
  }
}

/** `chosen` is the device Chrome's USB box returned (phone.ts asks for it, while the click is fresh). */
export async function connectPhone(say: (text: string) => void, chosen: UsbDevice): Promise<PhoneLink> {
  const interface_ = matchFilters(chosen, [ADB_INTERFACE]);
  if (!interface_) throw new PhoneError('failed', 'That USB device has no debug service. Turn on USB debugging in the phone’s Developer options, unlock the phone, and try again.');
  const device = new AdbDaemonWebUsbDevice(chosen, interface_, (navigator as unknown as { usb: UsbApi }).usb);

  say('Opening the phone…');
  let connection: Awaited<ReturnType<AdbDaemonWebUsbDevice['connect']>>;
  try {
    connection = await device.connect();
  } catch (error) {
    throw connectFailed(error);
  }

  say('Unlock the phone and tap Allow when it asks “Allow USB debugging?” (tick Always allow to stop it asking).');
  let transport: AdbDaemonTransport;
  try {
    let timer = 0;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('timed out')), ALLOW_MS);
    });
    try {
      transport = await Promise.race([AdbDaemonTransport.authenticate({ serial: device.serial, connection, credentialStore: new AdbWebCredentialStore('InFrame') }), timeout]);
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    await drop(device, connection);
    throw new PhoneError('unauthorized', 'The phone did not allow this computer. Unlock it, press the button again, and tap Allow when it asks (tick Always allow). USB debugging must be on in the phone’s Developer options.');
  }

  const adb = new Adb(transport);
  let name = 'Android phone';
  try {
    const maker = (await adb.getProp('ro.product.manufacturer')).trim();
    const model = (await adb.getProp('ro.product.model')).trim();
    if (model) name = model.toLowerCase().startsWith(maker.toLowerCase()) || !maker ? model : `${maker} ${model}`;
  } catch {
    // the name is only for the panel
  }

  // what the panel says if the recorder will not start, and what size to ask for (see phone-recorder.ts)
  let info = name;
  try {
    const release = (await adb.getProp('ro.build.version.release')).trim();
    if (release) info = `${name}, Android ${release}`;
  } catch {
    // only for the message
  }
  let screen: Size | null = null;
  try {
    screen = parseWmSize(await adb.subprocess.noneProtocol.spawnWaitText(['wm', 'size']));
  } catch {
    // the recorder then picks a size itself
  }

  let recorder: { output: unknown; kill(): unknown } | null = null;
  const stopRecorder = async (): Promise<void> => {
    const r = recorder;
    recorder = null;
    try {
      await r?.kill();
    } catch {
      // already ended
    }
  };

  // A recorder from an earlier share (the page was reloaded, or Stop sharing came while the screen was still) can still be running and
  // holding the phone's video encoder, so a new one stops at once. Stop any before starting.
  const stopLeftovers = async (): Promise<void> => {
    for (const command of [['pkill', '-2', 'screenrecord'], ['killall', '-2', 'screenrecord']]) {
      try {
        await adb.subprocess.noneProtocol.spawnWaitText(command);
      } catch {
        // that tool is not on this phone
      }
    }
  };

  return {
    name,
    info,
    disconnected: transport.disconnected,
    async open(attempt) {
      await stopRecorder();
      await stopLeftovers();
      try {
        recorder = await adb.subprocess.noneProtocol.spawn(recorderArgs(attempt, screen));
      } catch (error) {
        throw new PhoneError('failed', `The phone would not start its screen recorder (${text(error)}). It needs a recent Android.`);
      }
      return (recorder as unknown as { output: ReadableStream<Uint8Array> }).output;
    },
    async close() {
      await stopRecorder();
      try {
        await adb.close();
      } catch {
        // already closed
      }
    },
  };
}
