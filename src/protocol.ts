/**
 * Brother raster protocol for the PT-E560BT / PT-D460BT family.
 *
 * Derived from ptouch-webapp (MIT, Daniel Glaser), which was verified against
 * libptouch. The command order matters; see the README before changing it.
 */
import type { Bitmap } from "./bitmap.ts";

/** Print resolution in dots per inch, in both directions. */
export const PRINT_DPI = 180;

const HEAD_DOTS = 128;
const HEAD_BYTES = HEAD_DOTS / 8;

/** Printable dots across the tape, by tape width in mm. */
export const TAPE_DOTS = { 6: 32, 9: 52, 12: 76, 18: 120, 24: 128 } as const;

export type TapeWidth = keyof typeof TAPE_DOTS;

export const TAPE_WIDTHS = Object.keys(TAPE_DOTS).map(Number) as TapeWidth[];

export function isTapeWidth(mm: number): mm is TapeWidth {
  return Object.hasOwn(TAPE_DOTS, mm);
}

export function dotsToMm(dots: number): number {
  return (dots * 25.4) / PRINT_DPI;
}

export interface JobOptions {
  tape: TapeWidth;
  /** Score the tape between labels so they peel off one by one. Default true. */
  halfCut?: boolean;
  /**
   * Leave the last label in the printer instead of cutting it off. Saves the
   * leader of the next job; finish with `buildCut`. Default false.
   */
  keepAttached?: boolean;
}

const RESET = [...new Array<number>(100).fill(0), 0x1b, 0x40];
const RASTER_MODE = [0x1b, 0x69, 0x61, 0x01];
/** Required by this printer family; without the 0x4d the print is corrupted. */
const D460BT_MAGIC = [0x1b, 0x69, 0x64, 0x01, 0x00, 0x4d, 0x00];
const HALF_CUT = [0x1b, 0x69, 0x4d, 0x40];
/** Suppresses the full cut after a label. */
const CHAIN = [0x1b, 0x69, 0x4b, 0x00];
const EMPTY_LINE = 0x5a;
const PRINT_AND_EJECT = 0x1a;

function mediaInfo(tape: TapeWidth, lines: number): number[] {
  return [
    0x1b, 0x69, 0x7a, 0x00, 0x00, tape, 0x00,
    lines & 0xff, (lines >> 8) & 0xff, (lines >> 16) & 0xff, (lines >> 24) & 0xff,
    0x02, // required by this printer family
    0x00,
  ];
}

/** One raster line: the print head covers the tape, narrower tapes are centred. */
function rasterLine(label: Bitmap, x: number): Uint8Array {
  const line = new Uint8Array(3 + HEAD_BYTES);
  line[0] = 0x47;
  line[1] = HEAD_BYTES;
  const offset = Math.floor((HEAD_DOTS - label.height) / 2);
  for (let y = 0; y < label.height; y++) {
    if (!label.get(x, y)) continue;
    const dot = offset + label.height - 1 - y;
    line[3 + HEAD_BYTES - 1 - (dot >> 3)] |= 1 << (dot & 7);
  }
  return line;
}

function concat(parts: ArrayLike<number>[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/**
 * Build one job from any number of different labels. They come out as a single
 * strip, so the unavoidable leader is only spent once per job.
 */
export function buildJob(labels: Bitmap[], options: JobOptions): Uint8Array {
  const { tape, halfCut = true, keepAttached = false } = options;
  if (labels.length === 0) throw new RangeError("A print job needs at least one label");
  if (!isTapeWidth(tape)) throw new RangeError(`Unsupported tape width: ${tape} mm`);

  const parts: ArrayLike<number>[] = [RESET];
  labels.forEach((label, index) => {
    if (label.height !== TAPE_DOTS[tape]) {
      throw new RangeError(
        `Label ${index + 1} is ${label.height} dots high, ${tape} mm tape needs ${TAPE_DOTS[tape]}`,
      );
    }
    const isLast = index === labels.length - 1;
    parts.push(RASTER_MODE, mediaInfo(tape, label.width), D460BT_MAGIC);
    if (halfCut) parts.push(HALF_CUT);
    if (!isLast || keepAttached) parts.push(CHAIN);
    for (let x = 0; x < label.width; x++) parts.push(rasterLine(label, x));
    parts.push([PRINT_AND_EJECT]);
  });
  return concat(parts);
}

/** Feed and cut without printing, e.g. after a job with `keepAttached`. */
export function buildCut(tape: TapeWidth): Uint8Array {
  return concat([RESET, RASTER_MODE, mediaInfo(tape, 1), D460BT_MAGIC, [EMPTY_LINE, PRINT_AND_EJECT]]);
}

export const STATUS_LENGTH = 32;
export const STATUS_HEADER = 0x80;

export function buildStatusRequest(): Uint8Array {
  return concat([new Uint8Array(100), [0x1b, 0x69, 0x53]]);
}

export type PrinterError =
  | "no-media"
  | "tape-end"
  | "cutter-jam"
  | "transmission-error"
  | "cover-open"
  | "wrong-media"
  | "buffer-overflow";

export interface PrinterStatus {
  /** Width of the loaded tape in mm, 0 without tape. */
  tapeWidth: number;
  errors: PrinterError[];
  raw: Uint8Array;
}

const ERROR_BITS: [byte: number, mask: number, error: PrinterError][] = [
  [7, 0x01, "no-media"],
  [7, 0x02, "tape-end"],
  [7, 0x04, "cutter-jam"],
  [7, 0x40, "transmission-error"],
  [7, 0x80, "cover-open"],
  [8, 0x01, "wrong-media"],
  [8, 0x02, "buffer-overflow"],
];

/** Decode a status packet; `null` if the bytes are not one. */
export function parseStatus(bytes: Uint8Array): PrinterStatus | null {
  if (bytes.length < STATUS_LENGTH || bytes[0] !== STATUS_HEADER || bytes[1] !== STATUS_LENGTH) {
    return null;
  }
  return {
    tapeWidth: bytes[10],
    errors: ERROR_BITS.filter(([byte, mask]) => bytes[byte] & mask).map(([, , error]) => error),
    raw: bytes.slice(0, STATUS_LENGTH),
  };
}
