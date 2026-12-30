/** Background work that must not run during maintenance. Both must be safe to call again after a failure. */
export interface PausableWork {
  /** Begins the work, such as subscribing handlers. */
  resume(): Promise<void>;
  /** Ends the work, and resolves once what was running has finished. */
  pause(): Promise<void>;
}

/**
 * Keeps one piece of work in line with the state. It runs one `resume` or `pause` at a time. A failure leaves the work out of line,
 * so the next `settle` tries again.
 */
export class Pausable {
  readonly #work: PausableWork;
  readonly #wanted: () => 'running' | 'paused';
  #actual: 'running' | 'paused' | 'unknown' = 'paused';
  #settling: Promise<void> | undefined;

  constructor(work: PausableWork, wanted: () => 'running' | 'paused') {
    this.#work = work;
    this.#wanted = wanted;
  }

  /** Joins a settle in progress. Rejects when `resume` or `pause` does. */
  settle(): Promise<void> {
    this.#settling ??= this.#run().finally(() => {
      this.#settling = undefined;
    });
    return this.#settling;
  }

  /** Resolves when a settle in progress ends, whether or not it failed. */
  async idle(): Promise<void> {
    await this.#settling?.catch(() => {});
  }

  /** The state can change while a step runs, so it reads what is wanted before each one. */
  async #run(): Promise<void> {
    while (this.#actual !== this.#wanted()) {
      // A failed step may have done half its work. Pausing first gives `resume` a clean start.
      if (this.#wanted() === 'paused' || this.#actual === 'unknown') {
        this.#actual = 'unknown';
        await this.#work.pause();
        this.#actual = 'paused';
      } else {
        this.#actual = 'unknown';
        await this.#work.resume();
        this.#actual = 'running';
      }
    }
  }
}
