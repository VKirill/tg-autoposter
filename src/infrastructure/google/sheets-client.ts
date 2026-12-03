import { sheets } from "@googleapis/sheets";
import { JWT } from "google-auth-library";

import type { Logger } from "../logger/index.js";

export interface SpreadsheetInfo {
  readonly title: string;
  readonly sheets: readonly { readonly sheetId: number; readonly title: string }[];
}

export interface SheetsClient {
  getSpreadsheet(spreadsheetId: string): Promise<SpreadsheetInfo>;
  addSheet(spreadsheetId: string, title: string): Promise<void>;
  clearRange(spreadsheetId: string, rangeA1: string): Promise<void>;
  writeRange(
    spreadsheetId: string,
    rangeA1: string,
    rows: readonly (readonly string[])[],
  ): Promise<void>;
}

export type SheetsErrorCode =
  "sheets_forbidden" | "sheets_not_found" | "sheets_rate_limited" | "sheets_unavailable";

export class SheetsError extends Error {
  readonly code: SheetsErrorCode;

  constructor(code: SheetsErrorCode) {
    super(code);
    this.name = "SheetsError";
    this.code = code;
  }
}

/** Minimal Google Sheets API surface; tests inject a stub with the same shape. */
export interface GoogleSheetsApi {
  readonly spreadsheets: {
    get(
      params: { readonly spreadsheetId: string; readonly fields: string },
      options: { readonly timeout: number },
    ): Promise<{ readonly data: unknown }>;
    batchUpdate(
      params: {
        readonly spreadsheetId: string;
        readonly requestBody: {
          readonly requests: readonly {
            readonly addSheet: { readonly properties: { readonly title: string } };
          }[];
        };
      },
      options: { readonly timeout: number },
    ): Promise<unknown>;
    readonly values: {
      clear(
        params: { readonly spreadsheetId: string; readonly range: string },
        options: { readonly timeout: number },
      ): Promise<unknown>;
      update(
        params: {
          readonly spreadsheetId: string;
          readonly range: string;
          readonly valueInputOption: "RAW";
          readonly requestBody: { readonly values: readonly (readonly string[])[] };
        },
        options: { readonly timeout: number },
      ): Promise<unknown>;
    };
  };
}

export interface CreateGoogleSheetsClientOptions {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly logger: Logger;
  /** Test-only injection; production uses `@googleapis/sheets`. */
  readonly apiFactory?: (auth: JWT) => GoogleSheetsApi;
}

const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"] as const;
const TIMEOUT = { timeout: 15_000 } as const;

/** Quotes a sheet/tab title for A1 notation (`'` is doubled inside). */
export function quoteSheetTitle(title: string): string {
  return `'${title.replaceAll("'", "''")}'`;
}

function statusOf(error: unknown): number | null {
  if (error === null || typeof error !== "object") return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  const status = typeof record.status === "number" ? record.status : record.response?.status;
  return typeof status === "number" ? status : null;
}

function toSheetsError(error: unknown): SheetsError {
  const status = statusOf(error);
  if (status === 403) return new SheetsError("sheets_forbidden");
  if (status === 404) return new SheetsError("sheets_not_found");
  if (status === 429) return new SheetsError("sheets_rate_limited");
  return new SheetsError("sheets_unavailable");
}

function spreadsheetInfo(data: unknown): SpreadsheetInfo {
  const root = data as {
    properties?: { title?: unknown };
    sheets?: { properties?: { sheetId?: unknown; title?: unknown } }[];
  };
  const sheetsInfo = (Array.isArray(root.sheets) ? root.sheets : []).flatMap((sheet) => {
    const sheetId = sheet.properties?.sheetId;
    const title = sheet.properties?.title;
    return typeof sheetId === "number" && typeof title === "string" ? [{ sheetId, title }] : [];
  });
  return {
    title: typeof root.properties?.title === "string" ? root.properties.title : "",
    sheets: sheetsInfo,
  };
}

/** Google Sheets adapter for the instance-wide service account. */
export function createGoogleSheetsClient(options: CreateGoogleSheetsClientOptions): SheetsClient {
  const auth = new JWT({
    email: options.clientEmail,
    key: options.privateKey,
    scopes: [...SCOPES],
  });
  const api = options.apiFactory
    ? options.apiFactory(auth)
    : (sheets({ version: "v4", auth }) as unknown as GoogleSheetsApi);
  const log = options.logger.child({ component: "google-sheets" });

  async function call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const mapped = toSheetsError(error);
      log.debug({ operation, code: mapped.code, status: statusOf(error) }, "sheets api error");
      throw mapped;
    }
  }

  return {
    getSpreadsheet(spreadsheetId) {
      return call("getSpreadsheet", async () => {
        const response = await api.spreadsheets.get(
          {
            spreadsheetId,
            fields: "properties.title,sheets.properties(sheetId,title)",
          },
          TIMEOUT,
        );
        return spreadsheetInfo(response.data);
      });
    },

    addSheet(spreadsheetId, title) {
      return call("addSheet", async () => {
        await api.spreadsheets.batchUpdate(
          {
            spreadsheetId,
            requestBody: { requests: [{ addSheet: { properties: { title } } }] },
          },
          TIMEOUT,
        );
      });
    },

    clearRange(spreadsheetId, rangeA1) {
      return call("clearRange", async () => {
        await api.spreadsheets.values.clear({ spreadsheetId, range: rangeA1 }, TIMEOUT);
      });
    },

    writeRange(spreadsheetId, rangeA1, rows) {
      return call("writeRange", async () => {
        await api.spreadsheets.values.update(
          {
            spreadsheetId,
            range: rangeA1,
            valueInputOption: "RAW",
            requestBody: { values: rows },
          },
          TIMEOUT,
        );
      });
    },
  };
}
