import { err, ok, type Result } from "../../../shared/index.js";
import { reactionLabel } from "./reactions.js";
import type {
  EntityJson,
  SignatureValue,
  StoredButton,
  StoredKeyboard,
  TemplateButtonRow,
} from "./template-values.js";

/**
 * Pure template application. Structural copies of the posts types keep this
 * model free of imports from another module.
 */
export interface PostContentLike {
  readonly text: string;
  readonly entities: readonly EntityJson[];
  readonly media: readonly unknown[];
  readonly buttons: readonly (readonly { readonly text: string; readonly url: string }[])[];
}

export interface IssueLike {
  readonly code: string;
  readonly severity: "error" | "warning";
  readonly params: Readonly<Record<string, number>>;
}

/** What `applyTemplate` needs from a channel template. */
export interface TemplateView {
  readonly signature: SignatureValue | null;
  readonly buttons: readonly TemplateButtonRow[];
  readonly reactions: readonly string[];
  readonly commentsButton: boolean;
}

export type TemplateRenderWarning = "album_buttons_dropped";

export interface ApplyTemplateInput<C extends PostContentLike> {
  readonly content: C;
  readonly template: TemplateView | null;
  readonly templateEnabled: boolean;
  readonly postNumber: number;
  readonly purpose: "preview" | "publish";
  readonly hidden?: { readonly buttonText: string };
  readonly quiz?: { readonly options: readonly string[] };
  readonly validate: (content: C) => readonly IssueLike[];
}

export interface AppliedTemplate<C extends PostContentLike> {
  readonly content: C;
  readonly keyboard: StoredKeyboard;
  readonly warnings: TemplateRenderWarning[];
}

const SIGNATURE_GAP = "\n\n";

/** Callback data of the public buttons; preview buttons do nothing. */
export const PREVIEW_CALLBACK = (postNumber: number) => `pv|${postNumber}|p`;
export const REACTION_CALLBACK = (postNumber: number, index: number) => `rx|${postNumber}|${index}`;
export const HIDDEN_CALLBACK = (postNumber: number) => `hd|${postNumber}|r`;
export const QUIZ_CALLBACK = (postNumber: number, index: number) => `qz|${postNumber}|${index}`;

/** Text with the signature appended; entities of the signature shifted by UTF-16 units. */
export function appendSignature(
  text: string,
  entities: readonly EntityJson[],
  signature: SignatureValue,
): { text: string; entities: EntityJson[] } {
  if (text === "") return { text: signature.text, entities: [...signature.entities] };
  const prefix = `${text}${SIGNATURE_GAP}`;
  const shift = prefix.length;
  return {
    text: `${prefix}${signature.text}`,
    entities: [
      ...entities,
      ...signature.entities.map((entity) => ({ ...entity, offset: entity.offset + shift })),
    ],
  };
}

export function applyTemplate<C extends PostContentLike>(
  input: ApplyTemplateInput<C>,
): Result<AppliedTemplate<C>, IssueLike[]> {
  const { template, postNumber, purpose } = input;
  const useTemplate = input.templateEnabled && template !== null;
  let content = input.content;
  if (useTemplate && template.signature) {
    const signed = appendSignature(content.text, content.entities, template.signature);
    content = { ...content, text: signed.text, entities: signed.entities };
  }

  const keyboard: StoredButton[][] = content.buttons.map((row) =>
    row.map((button) => ({ kind: "url" as const, text: button.text, url: button.url })),
  );
  const callback = (data: string) => (purpose === "preview" ? PREVIEW_CALLBACK(postNumber) : data);
  if (input.hidden) {
    keyboard.push([
      {
        kind: "callback",
        text: input.hidden.buttonText,
        data: callback(HIDDEN_CALLBACK(postNumber)),
      },
    ]);
  }
  input.quiz?.options.forEach((option, index) => {
    keyboard.push([
      { kind: "callback", text: option, data: callback(QUIZ_CALLBACK(postNumber, index)) },
    ]);
  });
  if (useTemplate) {
    for (const row of template.buttons) {
      keyboard.push(row.map((button) => ({ kind: "url", text: button.text, url: button.url })));
    }
    if (template.reactions.length > 0) {
      keyboard.push(template.reactions.map((_, index) => ({ kind: "reaction", index })));
    }
  }

  const warnings: TemplateRenderWarning[] = [];
  let finalKeyboard: StoredKeyboard = keyboard;
  if (content.media.length > 1) {
    // `sendMediaGroup` has no `reply_markup`.
    if (keyboard.length > 0) warnings.push("album_buttons_dropped");
    finalKeyboard = [];
  }

  const issues = input
    .validate(content)
    .filter((issue) => !(issue.code === "album_buttons_dropped" && warnings.length > 0));
  if (issues.some((issue) => issue.severity === "error")) return err([...issues]);
  return ok({ content, keyboard: finalKeyboard, warnings });
}

export type InlineButtonLike =
  | { readonly text: string; readonly url: string }
  | { readonly text: string; readonly callback_data: string };

/** Telegram buttons of a stored keyboard; reaction buttons show their counters. */
export function toInlineKeyboard(
  stored: StoredKeyboard,
  input: {
    readonly postNumber: number;
    readonly emojis: readonly string[];
    readonly counts?: readonly number[];
    readonly purpose: "preview" | "publish";
  },
): InlineButtonLike[][] {
  return stored.map((row) =>
    row.flatMap((button): InlineButtonLike[] => {
      switch (button.kind) {
        case "url":
          return [{ text: button.text, url: button.url }];
        case "callback":
          return [{ text: button.text, callback_data: button.data }];
        case "reaction": {
          const emoji = input.emojis[button.index];
          if (emoji === undefined) return [];
          return [
            {
              text: reactionLabel(emoji, input.counts?.[button.index] ?? 0),
              callback_data:
                input.purpose === "preview"
                  ? PREVIEW_CALLBACK(input.postNumber)
                  : REACTION_CALLBACK(input.postNumber, button.index),
            },
          ];
        }
      }
    }),
  );
}

/** `https://t.me/<username>/<id>?comment=1`, or the `/c/<internal id>/` form for private channels. */
export function commentsUrl(input: {
  readonly username: string | null;
  readonly telegramChatId: number;
  readonly messageId: number;
}): string {
  if (input.username) return `https://t.me/${input.username}/${input.messageId}?comment=1`;
  const internal = String(input.telegramChatId).replace(/^-100/, "");
  return `https://t.me/c/${internal}/${input.messageId}?comment=1`;
}
