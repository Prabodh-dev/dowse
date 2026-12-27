export interface Timer {
  cancel(): void;
}

/** Time and timers, behind a small interface so tests can drive them by hand. */
export interface Clock {
  /** Milliseconds since 1970, like Date.now(). */
  now(): number;
  setTimeout(run: () => void, ms: number): Timer;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(run, ms) {
    const handle = setTimeout(run, ms);
    return { cancel: () => clearTimeout(handle) };
  },
};
