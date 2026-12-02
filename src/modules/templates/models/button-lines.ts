import { err, ok, type Result } from "../../../shared/index.js";
import {
  BUTTON_ROWS_MAX,
  BUTTON_TEXT_MAX,
  BUTTONS_PER_ROW_MAX,
  isAllowedButtonUrl,
  type TemplateButton,
  type TemplateButtonRow,
} from "./template-values.js";

export type ButtonLineIssueCode =
  | "button_line_format"
  | "button_text_length"
  | "button_url_invalid"
  | "button_row_too_long"
  | "button_rows_too_many";

export interface ButtonLineIssue {
  /** 1-based line of the input; 0 for the whole input. */
  readonly line: number;
  readonly code: ButtonLineIssueCode;
}

const SEPARATOR = " - ";

/**
 * Parses `Text - https://url | Other - https://url` lines: one line per row,
 * buttons in a row separated by `|`, text and URL split at the last ` - `.
 */
export function parseButtonLines(input: string): Result<TemplateButtonRow[], ButtonLineIssue[]> {
  const rows: TemplateButton[][] = [];
  const issues: ButtonLineIssue[] = [];
  const lines = input.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === "") return;
    const row: TemplateButton[] = [];
    for (const part of raw.split("|")) {
      const cell = part.trim();
      const cut = cell.lastIndexOf(SEPARATOR);
      if (cut < 0) {
        issues.push({ line, code: "button_line_format" });
        continue;
      }
      const text = cell.slice(0, cut).trim();
      const url = cell.slice(cut + SEPARATOR.length).trim();
      if (url === "") {
        issues.push({ line, code: "button_line_format" });
        continue;
      }
      if (text.length < 1 || text.length > BUTTON_TEXT_MAX) {
        issues.push({ line, code: "button_text_length" });
        continue;
      }
      if (!isAllowedButtonUrl(url)) {
        issues.push({ line, code: "button_url_invalid" });
        continue;
      }
      row.push({ text, url });
    }
    if (row.length > BUTTONS_PER_ROW_MAX) issues.push({ line, code: "button_row_too_long" });
    if (row.length > 0) rows.push(row);
  });
  if (rows.length > BUTTON_ROWS_MAX) issues.push({ line: 0, code: "button_rows_too_many" });
  return issues.length > 0 ? err(issues) : ok(rows);
}

/** The text `parseButtonLines` reads back into the same rows. */
export function formatButtonLines(rows: readonly TemplateButtonRow[]): string {
  return rows
    .map((row) => row.map((button) => `${button.text}${SEPARATOR}${button.url}`).join(" | "))
    .join("\n");
}
