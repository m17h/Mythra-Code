// A single-consumer async queue: producers push synchronously, one consumer iterates. Used for
// stdout lines and for each turn's event stream. Unbounded on purpose: events are small and the
// engine consumes them as fast as it persists them; a stalled consumer is the engine's bug.

export class AsyncQueue<T> implements AsyncIterable<T> {
  #items: T[] = [];
  #waiter: ((r: IteratorResult<T>) => void) | null = null;
  #failWaiter: ((e: unknown) => void) | null = null;
  #done = false;
  #error: unknown = null;
  #iterated = false;

  push(item: T): void {
    if (this.#done) return;
    if (this.#waiter) {
      const w = this.#waiter;
      this.#waiter = null;
      this.#failWaiter = null;
      w({ value: item, done: false });
    } else this.#items.push(item);
  }

  /** Ends the stream after the queued items. Later pushes are ignored. */
  close(): void {
    if (this.#done) return;
    this.#done = true;
    this.#settleWaiter();
  }

  /** Ends the stream with an error, raised after the queued items. */
  fail(error: unknown): void {
    if (this.#done) return;
    this.#error = error ?? new Error("queue failed");
    this.#done = true;
    this.#settleWaiter();
  }

  get closed(): boolean {
    return this.#done;
  }

  #settleWaiter(): void {
    if (!this.#waiter) return;
    const w = this.#waiter;
    const f = this.#failWaiter;
    this.#waiter = null;
    this.#failWaiter = null;
    if (this.#error && f) f(this.#error);
    else w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.#iterated) throw new Error("AsyncQueue has a single consumer");
    this.#iterated = true;
    return {
      next: () => {
        if (this.#items.length > 0) {
          return Promise.resolve({ value: this.#items.shift() as T, done: false });
        }
        if (this.#done) {
          return this.#error
            ? Promise.reject(this.#error)
            : Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.#waiter = resolve;
          this.#failWaiter = reject;
        });
      },
      return: () => {
        this.#done = true;
        this.#items = [];
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
