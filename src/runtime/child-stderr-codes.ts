import type { Stream } from "node:stream";
import { stableCodesIn } from "../transports/failure-diagnostic.js";

const MAX_CODES = 16;
const MAX_LINE_CHARS = 8 * 1024;
/** Only lines the owner runtime writes for the operator are read; any other stderr text is drained and dropped. */
export const CHILD_DIAGNOSTIC_PREFIXES = Object.freeze(["OWNER_STDIO_STARTUP_FAILED "]);

export interface ChildStderrCodes {
  /** Last stable codes seen on the child's stderr, oldest first. */
  codes(): string[];
  /** One journal line: the event and the child's last stable codes. Free text of the child never leaves this module. */
  report(event: string, onlyIfCodes?: boolean): void;
  /** Resolves when the child's stderr ended, or after `ms` — a dying child's last line may trail its exit. */
  settled(ms: number): Promise<void>;
}

/**
 * Drains the child's stderr (so the pipe never blocks it) and keeps only stable UPPER_SNAKE codes from lines with a
 * known diagnostic prefix (CHILD_DIAGNOSTIC_PREFIXES) — no other lines, messages, paths or configuration values. Until 16.12.2026 the stream was ignored, and a child refusing to start
 * (a stale profile lease) showed up in the gateway journal only as MCP ConnectionClosed (-32000).
 */
export function relayChildStderrCodes(stream: Stream | null | undefined, log: (line: string) => void = console.error): ChildStderrCodes {
  const seen: string[] = [];
  let partial = "";
  const take = (line: string) => {
    if (!CHILD_DIAGNOSTIC_PREFIXES.some((prefix) => line.startsWith(prefix))) return;
    for (const code of stableCodesIn(line.slice(0, MAX_LINE_CHARS))) {
      const index = seen.indexOf(code);
      if (index !== -1) seen.splice(index, 1);
      seen.push(code);
      if (seen.length > MAX_CODES) seen.shift();
    }
  };
  (stream as { setEncoding?: (encoding: string) => void } | null | undefined)?.setEncoding?.("utf8");
  stream?.on("data", (chunk: string | Buffer) => {
    const lines = (partial + String(chunk)).split("\n");
    partial = (lines.pop() ?? "").slice(-MAX_LINE_CHARS);
    for (const line of lines) take(line);
  });
  let ended = !stream;
  const waiters: Array<() => void> = [];
  const finish = () => { if (ended) return; ended = true; take(partial); partial = ""; for (const wake of waiters.splice(0)) wake(); };
  stream?.on("end", finish);
  stream?.on("close", finish);
  stream?.on("error", () => { finish(); /* diagnostics only; never fail the gateway on its own stderr pipe */ });
  return {
    settled: (ms) => ended ? Promise.resolve() : new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      waiters.push(() => { clearTimeout(timer); resolve(); });
    }),
    codes: () => [...seen],
    report(event, onlyIfCodes = false) {
      const codes = this.codes();
      if (onlyIfCodes && codes.length === 0) return;
      log(`${event} child_codes=${codes.length ? codes.join(",") : "none"}`);
    }
  };
}
