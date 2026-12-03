import { createHash } from "node:crypto";

import { DomainError, err, ok, type Result } from "../../../shared/index.js";
import {
  WATERMARK_POSITIONS,
  watermarkSchema,
  type WatermarkPosition,
  type WatermarkValue,
} from "./template-values.js";

export { WATERMARK_POSITIONS };
export type { WatermarkPosition };

/** Canonical stored watermark settings (Task 30 shape). */
export type WatermarkSettings = WatermarkValue;

function issueReason(path: readonly PropertyKey[], message: string): string {
  const field = path.map(String).join(".") || "value";
  return `${field}: ${message}`;
}

/** Validates unknown input against the canonical watermark schema. */
export function validateWatermarkSettings(input: unknown): Result<WatermarkSettings, DomainError> {
  const parsed = watermarkSchema.safeParse(input);
  if (parsed.success) return ok(parsed.data);
  const [issue] = parsed.error.issues;
  const reason = issue ? issueReason(issue.path, issue.message) : "invalid value";
  return err(new DomainError("watermark_invalid", "templates-watermark-invalid", { reason }));
}

/** Stable 16-hex-character fingerprint of everything that changes the rendered image. */
export function watermarkSettingsHash(settings: WatermarkSettings): string {
  const payload = JSON.stringify([
    settings.kind,
    settings.text ?? "",
    settings.imageFileUniqueId ?? "",
    settings.position,
    settings.opacityPercent,
    settings.scalePercent,
  ]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}
