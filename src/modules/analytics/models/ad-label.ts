// i18n-exempt: legal ad label default required for marked advertising posts
import { DomainError, err, ok, type Result } from "../../../shared/index.js";
import type { PostContentJson } from "../../posts/index.js";

export interface AdLabelValues {
  readonly legalName?: string | null;
  readonly advertiserName?: string | null;
  readonly inn?: string | null;
  readonly erid?: string | null;
}

const PLACEHOLDERS = ["legal_name", "advertiser", "inn", "erid"] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];
const PLACEHOLDER_PATTERN = /\{[^{}]*\}/g;

/** Default Russian ad label required for marked advertising posts. */
export function renderDefaultAdLabel(values: AdLabelValues): string {
  const head = [
    values.legalName ?? values.advertiserName,
    values.inn ? `ИНН ${values.inn}` : null,
  ].filter(Boolean);
  const base = head.length > 0 ? `Реклама. ${head.join(", ")}` : "Реклама";
  return values.erid ? `${base}. erid: ${values.erid}` : base;
}

/** A template is 1-300 chars and may use only the four known placeholders. */
export function validateLabelTemplate(template: string): Result<string, DomainError> {
  const invalid = () =>
    err(new DomainError("ad_label_template_invalid", "analytics-marking-template-invalid"));
  if (template.length < 1 || template.length > 300) return invalid();
  const matches = template.match(PLACEHOLDER_PATTERN) ?? [];
  if (matches.some((token) => !PLACEHOLDERS.includes(token.slice(1, -1) as Placeholder))) {
    return invalid();
  }
  const withoutKnown = template.replace(PLACEHOLDER_PATTERN, "");
  if (withoutKnown.includes("{") || withoutKnown.includes("}")) return invalid();
  return ok(template);
}

function valueFor(placeholder: Placeholder, values: AdLabelValues): string | null {
  switch (placeholder) {
    case "legal_name":
      return values.legalName ?? null;
    case "advertiser":
      return values.advertiserName ?? null;
    case "inn":
      return values.inn ?? null;
    case "erid":
      return values.erid ?? null;
  }
}

function nonEmpty(value: string | null): value is string {
  return value !== null && value.trim() !== "";
}

/**
 * Renders a custom template only when every placeholder it uses has a value;
 * an incomplete or invalid template falls back to the default label.
 */
export function renderAdLabel(template: string | undefined, values: AdLabelValues): string {
  if (template !== undefined && validateLabelTemplate(template).ok) {
    const tokens = template.match(PLACEHOLDER_PATTERN) ?? [];
    const replacements = tokens.map((token) => {
      const placeholder = token.slice(1, -1) as Placeholder;
      return { token, value: valueFor(placeholder, values) };
    });
    if (replacements.every(({ value }) => nonEmpty(value))) {
      let rendered = template;
      for (const { token, value } of replacements) {
        rendered = rendered.split(token).join(value ?? "");
      }
      return rendered;
    }
  }
  return renderDefaultAdLabel(values);
}

/** Appends the label after the text/caption; existing entity offsets stay valid. */
export function appendAdLabel(content: PostContentJson, label: string): PostContentJson {
  return {
    ...content,
    text: content.text ? `${content.text}\n\n${label}` : label,
  };
}
