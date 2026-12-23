import assert from "node:assert/strict";
import { test } from "node:test";
import { Bitmap, TAPE_DOTS, TAPE_WIDTHS, buildCut, buildJob, buildStatusRequest, fitScale, parseStatus } from "../src/index.ts";
// The code that is proven on real hardware.
import * as reference from "./reference/ptouch-webapp-protocol.js";

/** Pixels with a pattern that has no symmetry, so flips and shifts are noticed. */
function pixels(width: number, height: number, seed = 1) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let state = seed;
  for (let i = 0; i < width * height; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    if (state & 0x10000) data.fill(0, i * 4, i * 4 + 3);
  }
  // A rounding error makes the reference read these rows one dot too high
  // (d / 52 * 52 is not always d). Equal rows make both versions comparable.
  for (const row of { 52: [15, 30], 76: [53] }[height] ?? []) {
    data.copyWithin(row * width * 4, (row - 1) * width * 4, row * width * 4);
  }
  return { width, height, data };
}

const asCanvas = (source: ReturnType<typeof pixels>) =>
  ({ ...source, getContext: () => ({ getImageData: () => source }) }) as unknown as HTMLCanvasElement;

for (const tape of TAPE_WIDTHS) {
  for (const halfCut of [true, false]) {
    for (const keepAttached of [true, false]) {
      for (const copies of [1, 3]) {
        test(`${tape} mm, halfCut ${halfCut}, keepAttached ${keepAttached}, ${copies}x equals ptouch-webapp`, () => {
          const source = pixels(300, TAPE_DOTS[tape]);
          const label = Bitmap.fromPixels(source);
          const expected = reference.buildPrintJob(asCanvas(source), {
            tapeMm: tape, halfCut, chain: keepAttached, copies,
          });
          const actual = buildJob(new Array(copies).fill(label), { tape, halfCut, keepAttached });
          assert.deepEqual(actual, expected);
        });
      }
    }
  }
}

test("different labels keep their order and own length", () => {
  const sources = [pixels(40, 128, 1), pixels(90, 128, 2), pixels(65, 128, 3)];
  const job = buildJob(sources.map((s) => Bitmap.fromPixels(s)), { tape: 24 });
  const reset = 102;
  const parts = sources.map((source, i) =>
    reference.buildPrintJob(asCanvas(source), { tapeMm: 24, halfCut: true, chain: i < 2, copies: 1 }).slice(reset),
  );
  assert.deepEqual(job.slice(reset), Uint8Array.from(parts.flatMap((p) => [...p])));
});

test("every row across the tape reaches its own nozzle", () => {
  for (const tape of TAPE_WIDTHS) {
    const height = TAPE_DOTS[tape];
    for (let y = 0; y < height; y++) {
      const label = new Bitmap(1, height);
      label.set(0, y);
      const line = buildJob([label], { tape }).slice(-17, -1);
      const nozzle = [...line].flatMap((byte) => [...byte.toString(2).padStart(8, "0")]).indexOf("1");
      assert.equal(nozzle, (128 - height) / 2 + y);
    }
  }
});

test("cut and status request equal ptouch-webapp", () => {
  for (const tape of TAPE_WIDTHS) assert.deepEqual(buildCut(tape), reference.buildCutJob(tape));
  assert.deepEqual(buildStatusRequest(), reference.buildStatusRequest());
});

test("rejects empty jobs and labels made for another tape", () => {
  assert.throws(() => buildJob([], { tape: 24 }), RangeError);
  assert.throws(() => buildJob([new Bitmap(10, 76)], { tape: 24 }), /24 mm tape needs 128/);
});

test("status decodes tape width and errors", () => {
  const bytes = new Uint8Array(32);
  bytes.set([0x80, 0x20]);
  bytes[7] = 0x82;
  bytes[10] = 12;
  const status = parseStatus(bytes)!;
  assert.equal(status.tapeWidth, 12);
  assert.deepEqual(status.errors, ["tape-end", "cover-open"]);
  assert.equal(parseStatus(new Uint8Array(32)), null);
});

test("matrix modules are all exactly the same size", () => {
  const matrix = { size: 3, get: (x: number, y: number) => (x + y) % 2 === 0 };
  assert.equal(fitScale(33, 76), 2);
  assert.equal(fitScale(33, 20), 0);
  const bitmap = new Bitmap(10, 10);
  bitmap.drawMatrix(matrix, 1, 1, 2);
  for (let y = 0; y < 6; y++) {
    for (let x = 0; x < 6; x++) assert.equal(bitmap.get(1 + x, 1 + y), matrix.get(x >> 1, y >> 1));
  }
  assert.equal(bitmap.get(0, 0), false);
  assert.deepEqual(Bitmap.fromPixels({ width: 10, height: 10, data: bitmap.toPixels() }), bitmap);
});
