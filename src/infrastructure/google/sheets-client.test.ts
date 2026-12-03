import { describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import {
  createGoogleSheetsClient,
  quoteSheetTitle,
  SheetsError,
  type GoogleSheetsApi,
} from "./sheets-client.js";

const logger = createLogger({ level: "silent", version: "test" });
const account = {
  clientEmail: "sheets@example.iam.gserviceaccount.com",
  privateKey: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
  logger,
};

function apiStub(
  errors: Partial<Record<"get" | "batchUpdate" | "clear" | "update", unknown>> = {},
) {
  const calls: string[] = [];
  async function call<T>(name: keyof typeof errors, value: T): Promise<T> {
    calls.push(name);
    const error = errors[name];
    if (error) throw error;
    return value;
  }
  const api: GoogleSheetsApi = {
    spreadsheets: {
      get: () =>
        call("get", {
          data: {
            properties: { title: "Plan" },
            sheets: [{ properties: { sheetId: 7, title: "Content plan" } }],
          },
        }),
      batchUpdate: () => call("batchUpdate", {}),
      values: {
        clear: () => call("clear", {}),
        update: () => call("update", {}),
      },
    },
  };
  return { api, calls };
}

describe("quoteSheetTitle", () => {
  it("doubles apostrophes inside the quoted title", () => {
    expect(quoteSheetTitle("It's")).toBe("'It''s'");
  });
});

describe("createGoogleSheetsClient", () => {
  it("uses the injected Sheets API surface", async () => {
    const { api, calls } = apiStub();
    const client = createGoogleSheetsClient({ ...account, apiFactory: () => api });

    await expect(client.getSpreadsheet("spreadsheet")).resolves.toEqual({
      title: "Plan",
      sheets: [{ sheetId: 7, title: "Content plan" }],
    });
    await client.addSheet("spreadsheet", "Content plan");
    await client.clearRange("spreadsheet", "'Content plan'!A2:F");
    await client.writeRange("spreadsheet", "'Content plan'!A1:F1", [["a"]]);
    expect(calls).toEqual(["get", "batchUpdate", "clear", "update"]);
  });

  it.each([
    [{ status: 403 }, "sheets_forbidden"],
    [{ response: { status: 404 } }, "sheets_not_found"],
    [{ status: 429 }, "sheets_rate_limited"],
    [new Error("network"), "sheets_unavailable"],
  ])("maps %o to %s", async (failure, code) => {
    const { api } = apiStub({ get: failure });
    const client = createGoogleSheetsClient({ ...account, apiFactory: () => api });
    const promise = client.getSpreadsheet("spreadsheet");
    await expect(promise).rejects.toBeInstanceOf(SheetsError);
    await expect(promise).rejects.toMatchObject({ code });
  });
});
