import { z } from "zod";

/**
 * Stored shapes of the templates module. Pure: zod only, no I/O.
 * Callers map zod issue paths to Fluent keys.
 */

export const TEMPLATE_PROFILES = ["regular", "ad"] as const;
export type TemplateProfile = (typeof TEMPLATE_PROFILES)[number];

/** Structural copy of a Telegram message entity (models may not import the posts module). */
export interface EntityJson {
  readonly type: string;
  readonly offset: number;
  readonly length: number;
  readonly url?: string;
  readonly language?: string;
  readonly custom_emoji_id?: string;
  readonly user?: { readonly id: number };
}

export const entitySchema = z.object({
  type: z.string().min(1),
  offset: z.number().int().min(0),
  length: z.number().int().min(1),
  url: z.string().optional(),
  language: z.string().optional(),
  custom_emoji_id: z.string().optional(),
  user: z.object({ id: z.number().int() }).optional(),
});

/** `String.length` counts UTF-16 code units, as Telegram does. */
export const SIGNATURE_MAX_UNITS = 512;
export const HIDDEN_TEXT_MAX_UNITS = 4096;

/** zod counts code points; Telegram limits count UTF-16 units (`String.length`). */
const utf16Text = (max: number) =>
  z
    .string()
    .min(1)
    .refine((value) => value.length <= max, { message: "too_long" });

export interface SignatureValue {
  readonly text: string;
  readonly entities: readonly EntityJson[];
}

export const signatureSchema = z.object({
  text: utf16Text(SIGNATURE_MAX_UNITS),
  entities: z.array(entitySchema),
});

export interface TemplateButton {
  readonly text: string;
  readonly url: string;
}
export type TemplateButtonRow = readonly TemplateButton[];

export const BUTTONS_PER_ROW_MAX = 8;
export const BUTTON_ROWS_MAX = 10;
export const BUTTON_TEXT_MAX = 64;

/** http(s) with a host, or a `tg://` link; never `javascript:` and similar. */
export function isAllowedButtonUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "tg:") return true;
  return (url.protocol === "https:" || url.protocol === "http:") && url.hostname !== "";
}

export const templateButtonSchema = z.object({
  text: z.string().trim().min(1).max(BUTTON_TEXT_MAX),
  url: z.string().refine(isAllowedButtonUrl, { message: "url_invalid" }),
});

export const templateButtonRowsSchema = z
  .array(z.array(templateButtonSchema).min(1).max(BUTTONS_PER_ROW_MAX))
  .max(BUTTON_ROWS_MAX);

export const REACTIONS_MAX = 8;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One grapheme that contains a pictographic character (emoji with modifiers counts as one). */
export function isSingleEmoji(value: string): boolean {
  const parts = [...graphemes.segment(value)];
  return parts.length === 1 && PICTOGRAPHIC.test(value);
}

export const reactionsSchema = z
  .array(z.string().refine(isSingleEmoji, { message: "not_emoji" }))
  .max(REACTIONS_MAX)
  .refine((items) => new Set(items).size === items.length, { message: "duplicate" });

export const WATERMARK_POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "middle-left",
  "center",
  "middle-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;
export type WatermarkPosition = (typeof WATERMARK_POSITIONS)[number];

/** Canonical watermark settings; Task 36 reuses them as `WatermarkSettings`. */
export interface WatermarkValue {
  readonly kind: "text" | "image";
  readonly text?: string;
  readonly imageFileId?: string;
  readonly imageFileUniqueId?: string;
  readonly imageBotId?: string;
  readonly position: WatermarkPosition;
  readonly opacityPercent: number;
  readonly scalePercent: number;
}

export const watermarkSchema = z
  .object({
    kind: z.enum(["text", "image"]),
    text: z.string().trim().min(1).max(64).optional(),
    imageFileId: z.string().min(1).optional(),
    imageFileUniqueId: z.string().min(1).optional(),
    imageBotId: z.string().min(1).optional(),
    position: z.enum(WATERMARK_POSITIONS),
    opacityPercent: z.number().int().min(10).max(100),
    scalePercent: z.number().int().min(5).max(50),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "text" && value.text === undefined) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "required" });
    }
    if (value.kind === "image") {
      for (const key of ["imageFileId", "imageFileUniqueId", "imageBotId"] as const) {
        if (value[key] === undefined) {
          ctx.addIssue({ code: "custom", path: [key], message: "required" });
        }
      }
    }
  });

/** Ranges of the Task 25 lifecycle options (`MIN_/MAX_LIFECYCLE_MINUTES` in the posts module). */
export const LIFECYCLE_MINUTES_MIN = 5;
export const LIFECYCLE_MINUTES_MAX = 30 * 24 * 60;

export interface PostDefaultsValue {
  readonly pin?: boolean;
  readonly unpinAfterMinutes?: number | null;
  readonly deleteAfterMinutes?: number | null;
  readonly silent?: boolean;
  readonly protect?: boolean;
}

export const postDefaultsSchema = z
  .object({
    pin: z.boolean(),
    unpinAfterMinutes: z
      .number()
      .int()
      .min(LIFECYCLE_MINUTES_MIN)
      .max(LIFECYCLE_MINUTES_MAX)
      .nullable(),
    deleteAfterMinutes: z
      .number()
      .int()
      .min(LIFECYCLE_MINUTES_MIN)
      .max(LIFECYCLE_MINUTES_MAX)
      .nullable(),
    silent: z.boolean(),
    protect: z.boolean(),
  })
  .partial();

export type StoredButton =
  | { readonly kind: "url"; readonly text: string; readonly url: string }
  | { readonly kind: "reaction"; readonly index: number }
  | { readonly kind: "callback"; readonly text: string; readonly data: string };
export type StoredKeyboard = readonly (readonly StoredButton[])[];

export const storedButtonSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("url"), text: z.string(), url: z.string() }),
  z.object({ kind: z.literal("reaction"), index: z.number().int().min(0) }),
  z.object({ kind: z.literal("callback"), text: z.string(), data: z.string() }),
]);
export const storedKeyboardSchema = z.array(z.array(storedButtonSchema));

export interface HiddenContentValue {
  readonly text: string;
  readonly entities: readonly EntityJson[];
}

export const hiddenContentSchema = z.object({
  text: utf16Text(HIDDEN_TEXT_MAX_UNITS),
  entities: z.array(entitySchema),
});
