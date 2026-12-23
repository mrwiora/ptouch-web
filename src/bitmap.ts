/** The part of ImageData the library needs, so it also works outside a browser. */
export interface PixelSource {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8ClampedArray | Uint8Array;
}

/** A square matrix of modules, such as a QR code. `true` is dark. */
export interface Matrix {
  size: number;
  get(x: number, y: number): boolean;
}

/**
 * A black/white picture in printer dots. `width` runs along the tape,
 * `height` across it.
 */
export class Bitmap {
  readonly width: number;
  readonly height: number;
  readonly #dots: Uint8Array;

  constructor(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError(`Invalid bitmap size ${width}x${height}`);
    }
    this.width = width;
    this.height = height;
    this.#dots = new Uint8Array(width * height);
  }

  /** Convert canvas pixels: transparent and light pixels stay blank. */
  static fromPixels(source: PixelSource, threshold = 128): Bitmap {
    const bitmap = new Bitmap(source.width, source.height);
    const px = source.data;
    for (let i = 0, p = 0; p < px.length; i++, p += 4) {
      const luminance = px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114;
      if (px[p + 3] >= 128 && luminance < threshold) bitmap.#dots[i] = 1;
    }
    return bitmap;
  }

  get(x: number, y: number): boolean {
    return this.#inside(x, y) && this.#dots[y * this.width + x] === 1;
  }

  set(x: number, y: number, dark = true): void {
    if (this.#inside(x, y)) this.#dots[y * this.width + x] = dark ? 1 : 0;
  }

  /** Draw a matrix with exactly `scale` dots per module. */
  drawMatrix(matrix: Matrix, left: number, top: number, scale: number): void {
    if (!Number.isInteger(scale) || scale < 1) {
      throw new RangeError("scale must be a whole number of dots, at least 1");
    }
    const length = matrix.size * scale;
    for (let y = 0; y < length; y++) {
      for (let x = 0; x < length; x++) {
        const dark = matrix.get(Math.floor(x / scale), Math.floor(y / scale));
        this.set(left + x, top + y, dark);
      }
    }
  }

  /** RGBA pixels, ready for `new ImageData(pixels, width, height)`. */
  toPixels(): Uint8ClampedArray<ArrayBuffer> {
    const px = new Uint8ClampedArray(this.#dots.length * 4);
    this.#dots.forEach((dot, i) => {
      px.fill(dot ? 0 : 255, i * 4, i * 4 + 3);
      px[i * 4 + 3] = 255;
    });
    return px;
  }

  #inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }
}

/**
 * The largest whole number of dots per module that fits into `available` dots.
 * Returns 0 if the matrix does not fit at all.
 *
 * Fractional scaling makes some modules a dot wider than others, which is what
 * makes small thermal-printed QR codes hard to scan.
 */
export function fitScale(matrixSize: number, available: number): number {
  return Math.floor(available / matrixSize);
}
