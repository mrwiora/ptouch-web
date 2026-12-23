# ptouch-web

Print to Brother P-touch label printers from any web app, over USB or Bluetooth.
No dependencies, no backend, no framework.

- **Batches:** many different labels in one strip, with half-cuts in between, so
  the leader tape is wasted once per job instead of once per label
- **Checks first:** wrong tape, open cover or an empty cassette stop the job before it is sent
- **Sharp QR codes:** every module gets the same whole number of dots

Made for the **PT-E560BT / PT-D460BT** family. Other models need different
commands and are not supported yet.

## Use

```ts
import { Bitmap, PTouchPrinter, TAPE_DOTS, WebSerialTransport } from "ptouch-web";

// In a click handler: the browser shows its port picker.
const transport = await WebSerialTransport.request();
transport.onClose = () => console.log("Printer disconnected");
const printer = new PTouchPrinter(transport);

// A canvas as high as the tape has dots. 180 dpi in both directions.
const canvas = new OffscreenCanvas(300, TAPE_DOTS[24]);
const ctx = canvas.getContext("2d")!;
ctx.font = "bold 40px sans-serif";
ctx.fillText("KEY-42", 10, 80);
const label = Bitmap.fromPixels(ctx.getImageData(0, 0, canvas.width, canvas.height));

await printer.print([label, label], { tape: 24 });
```

| Call | Purpose |
|---|---|
| `printer.print(labels, { tape, halfCut, keepAttached, checkStatus })` | Print a strip. Throws `PrinterNotReadyError` if the printer cannot print it |
| `printer.status()` | Loaded tape width and errors |
| `printer.cut(tape)` | Feed and cut without printing |
| `WebSerialTransport.reconnect()` | Reopen an already allowed port without a dialog |
| `bitmap.drawMatrix(qr, x, y, scale)`, `fitScale(size, dots)` | Sharp QR codes from any generator that exposes modules |

For another connection (a print server, WebUSB), implement the `Transport`
interface. `buildJob` returns the raw bytes if you want to send them yourself.

`print` resolves when the printer has *received* the job. Ask the user whether
the labels came out before you mark anything as printed.

## Requirements

Web Serial needs a Chromium-based browser and HTTPS (or `localhost`). On Linux
your user needs access to the port: group `uucp` on Arch, `dialout` on Debian.
Bluetooth printers must be paired and bound first (`rfcomm bind 0 <MAC>`).

## Development

```sh
npm install
npm test
npm run build
```

`test/reference` holds the original ptouch-webapp protocol code. The tests check
that jobs are byte-identical to it, because that code is proven on real hardware.

## Thank you

A big thank you to [the78mole](https://github.com/the78mole) (Daniel Glaser) for
[ptouch-webapp](https://github.com/the78mole/ptouch-webapp). It showed how to talk
to these printers from a browser, and the protocol and serial code here derive
from it (MIT). Without his work, this library would not have been possible.
