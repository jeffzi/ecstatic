/** The process's input stream, which carries every request the connection writes. */
export interface InternalInput {
  write(...args: unknown[]): unknown;
}

/**
 * Turns every failed write to `input` into a call to `onFailure`, reporting the write as done to
 * the writer. The connection rejects a request whose write fails, then rethrows the write error from
 * a promise no caller holds — an unhandled rejection that ends a host process in Node's default
 * mode. A process can die between a request's call and its write, which is batched for later, so
 * the failure must instead reach the request through `onFailure` disposing the connection.
 *
 * @param input - The process's input stream.
 * @param onFailure - Called before the writer hears of the write; must reject the requests waiting
 *   on the connection.
 */
export function absorbWriteFailures(input: InternalInput, onFailure: () => void): void {
  const write = input.write.bind(input);
  Reflect.set(input, "write", (...args: unknown[]): unknown => {
    const callback = args.at(-1);
    if (typeof callback === "function") {
      args[args.length - 1] = (error: unknown): void => {
        if (error !== undefined && error !== null) onFailure();
        Reflect.apply(callback, undefined, []);
      };
    }
    return write(...args);
  });
}
