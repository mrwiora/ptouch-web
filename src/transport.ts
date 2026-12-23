/** How bytes reach the printer. Implement this to use something other than Web Serial. */
export interface Transport {
  readonly connected: boolean;
  /** Called once when the connection ends, whoever ended it. */
  onClose: (() => void) | null;
  write(data: Uint8Array): Promise<void>;
  /** Drop everything received so far. */
  clearInput(): void;
  /** Read `length` bytes, starting at the first byte equal to `header`. */
  read(length: number, header: number, timeoutMs: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** The part of the Web Serial API used here; TypeScript's DOM types lack it. */
export interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

function serial(): SerialLike | undefined {
  return (globalThis.navigator as { serial?: SerialLike } | undefined)?.serial;
}

/** False in Firefox and Safari, and on pages without HTTPS (except localhost). */
export function isWebSerialSupported(): boolean {
  return serial() !== undefined;
}

const CHUNK_SIZE = 512;
const CHUNK_DELAY_MS = 10;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class WebSerialTransport implements Transport {
  onClose: (() => void) | null = null;

  readonly #port: SerialPortLike;
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #readLoop: Promise<void>;
  #input: number[] = [];
  #wake: (() => void) | null = null;
  #connected = true;

  private constructor(port: SerialPortLike) {
    if (!port.readable || !port.writable) throw new Error("The serial port is not usable");
    this.#port = port;
    this.#reader = port.readable.getReader();
    this.#writer = port.writable.getWriter();
    this.#readLoop = this.#receive();
  }

  /** Let the user pick a port. Must be called from a click handler. */
  static async request(): Promise<WebSerialTransport> {
    const api = serial();
    if (!api) throw new Error("Web Serial is not available in this browser");
    return WebSerialTransport.open(await api.requestPort());
  }

  /** Reopen a port the user already allowed, without a dialog. Null if there is not exactly one. */
  static async reconnect(): Promise<WebSerialTransport | null> {
    const ports = (await serial()?.getPorts()) ?? [];
    return ports.length === 1 ? WebSerialTransport.open(ports[0]) : null;
  }

  static async open(port: SerialPortLike): Promise<WebSerialTransport> {
    // USB and Bluetooth ports ignore the baud rate, but the API requires one.
    await port.open({ baudRate: 115200 });
    return new WebSerialTransport(port);
  }

  get connected(): boolean {
    return this.#connected;
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.#connected) throw new Error("The printer is not connected");
    try {
      for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
        if (offset > 0) await sleep(CHUNK_DELAY_MS);
        await this.#writer.write(data.slice(offset, offset + CHUNK_SIZE));
      }
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  clearInput(): void {
    this.#input = [];
  }

  async read(length: number, header: number, timeoutMs: number): Promise<Uint8Array> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const start = this.#input.indexOf(header);
      this.#input.splice(0, start < 0 ? this.#input.length : start);
      if (this.#input.length >= length) return Uint8Array.from(this.#input.splice(0, length));
      if (!this.#connected) throw new Error("The printer was disconnected");
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("The printer did not answer");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  async close(): Promise<void> {
    if (!this.#connected) return;
    this.#connected = false;
    // The port may already be gone; closing must still finish.
    await this.#reader.cancel().catch(() => {});
    await this.#readLoop;
    this.#writer.releaseLock();
    await this.#port.close().catch(() => {});
    this.#wake?.();
    this.onClose?.();
  }

  async #receive(): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        for (const byte of value) this.#input.push(byte);
        this.#wake?.();
      }
    } catch {
      // Unplugged; handled below.
    } finally {
      this.#reader.releaseLock();
    }
    // Not awaited: close() waits for this loop.
    if (this.#connected) void this.close();
  }
}
