/**
 * Deterministic BullMQ job ids `<kind>-<part>-…`. BullMQ 6 rejects `:` in
 * custom ids and treats all-digit ids as its own counters, so both are refused.
 */
export const JOB_KIND_PATTERN = /^[a-z][a-z0-9-]*$/;

export class InvalidJobIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidJobIdError";
  }
}

/** Checks a ready job id: not empty, no `:`, not all digits. */
export function assertValidJobId(jobId: string): void {
  if (jobId.length === 0) throw new InvalidJobIdError("job id is empty");
  if (jobId.includes(":")) throw new InvalidJobIdError("job id must not contain ':'");
  if (/^\d+$/.test(jobId)) throw new InvalidJobIdError("job id must not be all digits");
}

/** `jobIdFor("publish", postId)` → `publish-<postId>`. */
export function jobIdFor(kind: string, ...parts: readonly (string | number)[]): string {
  if (!JOB_KIND_PATTERN.test(kind)) {
    throw new InvalidJobIdError("job kind must be lowercase kebab-case");
  }
  const texts = parts.map(String);
  for (const part of texts) {
    if (part.length === 0) throw new InvalidJobIdError("job id part is empty");
    if (part.includes(":")) throw new InvalidJobIdError("job id part must not contain ':'");
  }
  const jobId = [kind, ...texts].join("-");
  assertValidJobId(jobId);
  return jobId;
}
