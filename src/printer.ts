import type { Bitmap } from "./bitmap.ts";
import {
  STATUS_HEADER,
  STATUS_LENGTH,
  buildCut,
  buildJob,
  buildStatusRequest,
  parseStatus,
} from "./protocol.ts";
import type { JobOptions, PrinterError, PrinterStatus, TapeWidth } from "./protocol.ts";
import type { Transport } from "./transport.ts";

export type NotReadyReason =
  | { kind: "wrong-tape"; loaded: number; expected: TapeWidth }
  | { kind: "printer-error"; errors: PrinterError[] };

/** The printer answered, but cannot print this job. Nothing was sent. */
export class PrinterNotReadyError extends Error {
  readonly reason: NotReadyReason;

  constructor(reason: NotReadyReason) {
    super(
      reason.kind === "wrong-tape"
        ? `Expected ${reason.expected} mm tape, but ${reason.loaded} mm is loaded`
        : `Printer error: ${reason.errors.join(", ")}`,
    );
    this.name = "PrinterNotReadyError";
    this.reason = reason;
  }
}

export interface PrintOptions extends JobOptions {
  /** Check tape width and printer errors before sending. Default true. */
  checkStatus?: boolean;
}

export class PTouchPrinter {
  readonly transport: Transport;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(transport: Transport) {
    this.transport = transport;
  }

  status(timeoutMs = 3000): Promise<PrinterStatus> {
    return this.#exclusive(() => this.#status(timeoutMs));
  }

  /**
   * Print labels as one strip. Resolves when the printer has received the job;
   * that is no proof that every label came out.
   */
  print(labels: Bitmap[], options: PrintOptions): Promise<void> {
    const job = buildJob(labels, options);
    return this.#exclusive(async () => {
      if (options.checkStatus ?? true) {
        const { errors, tapeWidth } = await this.#status(3000);
        if (errors.length > 0) throw new PrinterNotReadyError({ kind: "printer-error", errors });
        if (tapeWidth !== options.tape) {
          throw new PrinterNotReadyError({
            kind: "wrong-tape",
            loaded: tapeWidth,
            expected: options.tape,
          });
        }
      }
      await this.transport.write(job);
    });
  }

  /** Feed and cut off whatever is still attached. */
  cut(tape: TapeWidth): Promise<void> {
    return this.#exclusive(() => this.transport.write(buildCut(tape)));
  }

  async #status(timeoutMs: number): Promise<PrinterStatus> {
    this.transport.clearInput();
    await this.transport.write(buildStatusRequest());
    const status = parseStatus(await this.transport.read(STATUS_LENGTH, STATUS_HEADER, timeoutMs));
    if (!status) throw new Error("The printer sent an unknown answer");
    return status;
  }

  /** Two jobs must never interleave their bytes. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }
}
