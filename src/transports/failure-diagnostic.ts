const STABLE_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,79}$/u;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;
const SYSCALL = /^[a-z][a-z0-9_]{0,31}$/u;

/**
 * Operator diagnostic for a failed start: error names, stable codes and syscalls only, following `cause` (and the first
 * error of an AggregateError) up to 4 levels. Free-form messages are never printed: they may carry paths, origins or
 * other launch values.
 */
export function remoteOwnerFailureDiagnostic(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const fields: string[] = [];
    if (ERROR_NAME.test(current.name)) fields.push(`name=${current.name}`);
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && STABLE_ERROR_CODE.test(code)) fields.push(`code=${code}`);
    else if (typeof code === "number" && Number.isSafeInteger(code)) fields.push(`code=${code}`);
    const syscall = (current as { syscall?: unknown }).syscall;
    if (typeof syscall === "string" && SYSCALL.test(syscall)) fields.push(`syscall=${syscall}`);
    if (STABLE_ERROR_CODE.test(current.message)) fields.push(`reason=${current.message}`);
    parts.push(fields.length > 0 ? fields.join(" ") : "name=unknown");
    current = current.cause ?? (current instanceof AggregateError ? current.errors[0] : undefined);
  }
  if (parts.length === 0) parts.push(`thrown=${typeof error}`);
  return parts.join(" <- ");
}

/** Stable codes (UPPER_SNAKE with at least one underscore) found in free text; nothing else of the text is kept. */
export function stableCodesIn(text: string): string[] {
  return [...text.matchAll(/(?<![A-Za-z0-9_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![A-Za-z0-9_])/gu)].map((match) => match[0]).filter((code) => code.length <= 80);
}
