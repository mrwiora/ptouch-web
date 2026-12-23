import assert from "node:assert/strict";
import { test } from "node:test";
import { Bitmap, PTouchPrinter, PrinterNotReadyError, WebSerialTransport, buildJob } from "../src/index.ts";
import type { SerialPortLike } from "../src/index.ts";

/** A serial port with a printer behind it that answers status requests. */
class FakePort implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  received: number[] = [];
  closed = false;
  answers = true;
  tape = 24;
  error = 0;
  failWrites = false;
  controller!: ReadableStreamDefaultController<Uint8Array>;

  async open() {
    this.readable = new ReadableStream({ start: (c) => void (this.controller = c) });
    this.writable = new WritableStream({
      write: (chunk) => {
        if (this.failWrites) throw new Error("unplugged");
        this.received.push(...chunk);
        if (this.answers && this.received.slice(-3).join() === "27,105,83") {
          const status = new Uint8Array(32);
          status.set([0x80, 0x20]);
          status[7] = this.error;
          status[10] = this.tape;
          // Split, with noise first, as a real port may deliver it.
          this.controller.enqueue(Uint8Array.from([0, 5, ...status.slice(0, 7)]));
          setTimeout(() => this.controller.enqueue(status.slice(7)), 5);
        }
      },
    });
  }

  async close() {
    // Like the browser: closing a port with locked streams fails.
    if (this.readable!.locked || this.writable!.locked) throw new TypeError("locked");
    this.closed = true;
  }
}

async function connect(port = new FakePort()) {
  const transport = await WebSerialTransport.open(port);
  return { port, transport, printer: new PTouchPrinter(transport) };
}

const label = new Bitmap(50, 128);

test("prints after a good status and releases the port", async () => {
  const { port, transport, printer } = await connect();
  await printer.print([label, label], { tape: 24 });
  const job = buildJob([label, label], { tape: 24 });
  assert.deepEqual(port.received.slice(103), [...job]);
  let closed = 0;
  transport.onClose = () => closed++;
  await transport.close();
  await transport.close();
  assert.equal(port.closed, true);
  assert.equal(closed, 1);
});

test("sends nothing with the wrong tape or an open cover", async () => {
  const { port, printer } = await connect();
  port.tape = 12;
  await assert.rejects(printer.print([label], { tape: 24 }), (e: PrinterNotReadyError) => {
    assert.deepEqual(e.reason, { kind: "wrong-tape", loaded: 12, expected: 24 });
    return true;
  });
  port.tape = 24;
  port.error = 0x80;
  await assert.rejects(printer.print([label], { tape: 24 }), PrinterNotReadyError);
  assert.equal(port.received.length, 2 * 103);
});

test("a silent printer times out, and later requests still work", async () => {
  const { port, printer } = await connect();
  port.answers = false;
  await assert.rejects(printer.status(30), /did not answer/);
  port.answers = true;
  assert.equal((await printer.status()).tapeWidth, 24);
});

test("parallel jobs do not interleave", async () => {
  const { port, printer } = await connect();
  const other = new Bitmap(70, 128);
  await Promise.all([
    printer.print([label], { tape: 24, checkStatus: false }),
    printer.print([other], { tape: 24, checkStatus: false }),
  ]);
  assert.deepEqual(port.received, [...buildJob([label], { tape: 24 }), ...buildJob([other], { tape: 24 })]);
});

test("unplugging is noticed while idle and while writing", async () => {
  const idle = await connect();
  const closed = new Promise<void>((resolve) => (idle.transport.onClose = resolve));
  idle.port.controller.error(new Error("device lost"));
  await closed;
  assert.equal(idle.transport.connected, false);

  const writing = await connect();
  writing.port.failWrites = true;
  await assert.rejects(writing.printer.print([label], { tape: 24, checkStatus: false }), /unplugged/);
  assert.equal(writing.transport.connected, false);
});
