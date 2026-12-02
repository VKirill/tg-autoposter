/** Per-channel JSON settings owned by the channels module. */
export interface ChannelSettings {
  readonly requireErid: boolean;
  readonly adLabelTemplate?: string;
}

/** Drops unknown keys and fills defaults for rows written before a setting existed. */
export function normalizeChannelSettings(raw: unknown): ChannelSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { requireErid: false };
  }
  const input = raw as Record<string, unknown>;
  const normalized: { requireErid: boolean; adLabelTemplate?: string } = {
    requireErid: input.requireErid === true,
  };
  if (typeof input.adLabelTemplate === "string") {
    normalized.adLabelTemplate = input.adLabelTemplate;
  }
  return normalized;
}
