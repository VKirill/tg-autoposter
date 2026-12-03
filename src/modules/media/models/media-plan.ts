import { createHash } from "node:crypto";

export const WATERMARKABLE = ["photo", "video", "animation"] as const;

export interface MediaKeyItem {
  readonly type: string;
  readonly fileUniqueId: string;
}

const watermarkable = new Set<string>(WATERMARKABLE);

export function mediaKey(content: { readonly media: readonly MediaKeyItem[] }): string {
  return createHash("sha256")
    .update(content.media.map((item) => item.fileUniqueId).join(","))
    .digest("hex")
    .slice(0, 16);
}

/** Watermarkable items whose original unique id has no processed row yet. */
export function itemsNeedingWatermark<T extends MediaKeyItem>(
  content: { readonly media: readonly T[] },
  processedUniqueIds: ReadonlySet<string>,
): T[] {
  return content.media.filter(
    (item) => watermarkable.has(item.type) && !processedUniqueIds.has(item.fileUniqueId),
  );
}
