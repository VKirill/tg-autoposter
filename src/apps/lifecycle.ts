import { TimeoutError, withTimeout } from "../shared/index.js";
import type { Logger } from "../infrastructure/logger/index.js";

export interface LifecycleOptions {
  readonly logger: Logger;
  /** Upper bound for the whole shutdown; hooks share what is left of it. */
  readonly timeoutMs: number;
  /** Called with the exit code once shutdown finishes; omitted in tests and embedded use. */
  readonly exit?: (code: number) => void;
}

/** The subset of `process` the lifecycle listens to; injectable for tests. */
export interface ProcessLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface CloseHook {
  readonly name: string;
  readonly close: () => Promise<void>;
}

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * Owns graceful shutdown: resources register close hooks in start order and
 * are closed in reverse order within a shared timeout.
 */
export class Lifecycle {
  readonly #logger: Logger;
  readonly #timeoutMs: number;
  readonly #exit: ((code: number) => void) | undefined;
  readonly #hooks: CloseHook[] = [];
  #shutdown: Promise<number> | undefined;

  constructor(options: LifecycleOptions) {
    this.#logger = options.logger.child({ component: "lifecycle" });
    this.#timeoutMs = options.timeoutMs;
    this.#exit = options.exit;
  }

  get isShuttingDown(): boolean {
    return this.#shutdown !== undefined;
  }

  register(name: string, close: () => Promise<void>): void {
    if (this.#shutdown) {
      throw new Error(`Cannot register close hook "${name}" during shutdown`);
    }
    this.#hooks.push({ name, close });
    this.#logger.debug({ hook: name, hooks: this.#hooks.length }, "close hook registered");
  }

  /** Idempotent: later calls return the first shutdown's result. Resolves with the exit code. */
  shutdown(reason: string, exitCode = 0): Promise<number> {
    this.#shutdown ??= this.#run(reason, exitCode);
    return this.#shutdown;
  }

  /** Wires SIGTERM/SIGINT and fatal process errors to shutdown. Returns an uninstall function. */
  installProcessHandlers(target: ProcessLike = process): () => void {
    const onSignal = (signal: unknown) => {
      void this.shutdown(String(signal));
    };
    const onFatal = (kind: string) => (error: unknown) => {
      this.#logger.fatal({ err: error, kind }, "fatal process error");
      void this.shutdown(kind, 1);
    };
    const onRejection = onFatal("unhandledRejection");
    const onException = onFatal("uncaughtException");

    for (const signal of SHUTDOWN_SIGNALS) target.on(signal, onSignal);
    target.on("unhandledRejection", onRejection);
    target.on("uncaughtException", onException);

    return () => {
      for (const signal of SHUTDOWN_SIGNALS) target.off(signal, onSignal);
      target.off("unhandledRejection", onRejection);
      target.off("uncaughtException", onException);
    };
  }

  async #run(reason: string, requestedExitCode: number): Promise<number> {
    const started = performance.now();
    const deadline = started + this.#timeoutMs;
    let exitCode = requestedExitCode;
    this.#logger.info({ signal: reason, hooks: this.#hooks.length }, "shutdown started");

    for (const hook of [...this.#hooks].reverse()) {
      const remainingMs = Math.max(0, Math.round(deadline - performance.now()));
      const hookStarted = performance.now();
      try {
        await withTimeout(hook.close(), remainingMs, `close hook ${hook.name}`);
        this.#logger.debug(
          { hook: hook.name, durationMs: Math.round(performance.now() - hookStarted) },
          "close hook done",
        );
      } catch (error) {
        exitCode = 1;
        if (error instanceof TimeoutError) {
          this.#logger.error({ hook: hook.name, timeoutMs: remainingMs }, "close hook timed out");
        } else {
          this.#logger.error({ hook: hook.name, err: error }, "close hook failed");
        }
      }
    }

    this.#logger.info(
      { signal: reason, exitCode, durationMs: Math.round(performance.now() - started) },
      "shutdown complete",
    );
    this.#exit?.(exitCode);
    return exitCode;
  }
}
