# Third-party material

What this project uses, and under what terms. The text of each licence is in the `LICENSES/` folder next to this file, which is
published with the site as well as being in the repository.

- **fflate** by Arjun Barrett (https://github.com/101arrowz/fflate) 0.8.3, MIT licence, text in `LICENSES/fflate-MIT.txt`.
  Unzips a PowerPoint or Excel file in the browser (only its synchronous `unzipSync` is used, which starts no worker).
- **ssf** by SheetJS (https://github.com/SheetJS/ssf) 0.11.2, Apache-2.0, text in `LICENSES/ssf-Apache-2.0.txt`. Formats numbers
  and dates with Excel's number formats. Unmodified; `src/sheet/numfmt.ts` adds the format colours and quotes bare symbols before
  handing a format to it.
- **MediaPipe Tasks Vision** 1.2.3 (Google), Apache-2.0, text in `vendor/mediapipe-module/LICENSE.txt`. Files:
  `vendor/mediapipe-module/vision_bundle.mjs` and `vision_wasm_module_internal.{js,wasm}`, unmodified copies of the files from the
  same package that the sibling Gesture Reactions for Meet project ships. They find the hands on Meet's page.
- **Hand landmarker model** (Google, Apache-2.0): `models/hand_landmarker.task`.
  Source: https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
  SHA-256 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`.
- **Face detector model** (BlazeFace short range, Google, Apache-2.0): `models/blaze_face_short_range.tflite` (229,746 bytes).
  Source: https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite
  SHA-256 `b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f`. It finds your face when "Follow my face" is on.
- **Tango** (ya-webadb) by Simon Chan (https://github.com/yume-chan/ya-webadb), MIT licence, text in `LICENSES/yume-chan-tango-MIT.txt`:
  `@yume-chan/adb` 2.6.4, `adb-daemon-webusb` 2.3.2, `adb-credential-web` 2.1.0 and what they use. A browser version of Android's debug
  bridge. It is built into `phone-usb.mjs`, which is downloaded only when someone presses "Share an Android phone" and talks to the
  phone over the USB cable; nothing is installed on the phone.
- **The samples** (`sample-deck.pptx`, `sample-dashboard.xlsx`) are made by this project's `scripts/build-sample-deck.py` and
  `scripts/build-sample-dashboard.py`. Their names and numbers are invented.

## History

This project began as "Hand globe", a 3D globe turned with the hands, which grew a Google Meet mode and then an Excel dashboard
in Meet. The globe was removed on 7 December 2026, when the project became InFrame and took on PowerPoint.
