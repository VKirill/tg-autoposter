import {
  SheetsError,
  type SheetsClient,
  type SpreadsheetInfo,
} from "../../src/infrastructure/google/index.js";

export type FakeSheetsMode = "ok" | "forbidden" | "not_found" | "rate_limited";

export interface FakeSheetsCall {
  readonly method: "getSpreadsheet" | "addSheet" | "clearRange" | "writeRange";
  readonly spreadsheetId: string;
  readonly range?: string;
  readonly rows?: readonly (readonly string[])[];
}

interface FakeSheetTab {
  readonly sheetId: number;
  readonly title: string;
  readonly grid: Map<number, Map<number, string>>;
}

interface FakeSpreadsheet {
  readonly id: string;
  title: string;
  mode: FakeSheetsMode;
  readonly tabs: Map<string, FakeSheetTab>;
  nextSheetId: number;
}

export interface FakeSheets {
  readonly client: SheetsClient;
  readonly calls: readonly FakeSheetsCall[];
  addSpreadsheet(input: {
    id: string;
    title: string;
    mode?: FakeSheetsMode;
    tabs?: readonly string[];
  }): void;
  setMode(spreadsheetId: string, mode: FakeSheetsMode): void;
  values(spreadsheetId: string, tabTitle: string): string[][];
  tabExists(spreadsheetId: string, tabTitle: string): boolean;
  clearCalls(): void;
}

function errorOf(mode: FakeSheetsMode): SheetsError | null {
  if (mode === "forbidden") return new SheetsError("sheets_forbidden");
  if (mode === "not_found") return new SheetsError("sheets_not_found");
  if (mode === "rate_limited") return new SheetsError("sheets_rate_limited");
  return null;
}

function unquoteTab(rangeA1: string): string {
  const raw = rangeA1.split("!")[0] ?? rangeA1;
  if (!raw.startsWith("'")) return raw;
  return raw.slice(1, raw.endsWith("'") ? -1 : undefined).replaceAll("''", "'");
}

function cellOf(ref: string, isEnd: boolean): { row: number; col: number } {
  const match = /^([A-Z]+)(\d*)$/.exec(ref);
  if (!match) return { row: 1, col: 1 };
  let col = 0;
  for (const letter of match[1] ?? "A") col = col * 26 + letter.charCodeAt(0) - 64;
  const rowText = match[2] ?? "";
  const row = rowText === "" ? (isEnd ? Number.MAX_SAFE_INTEGER : 1) : Number(rowText);
  return { row, col };
}

function rangeOf(rangeA1: string): {
  tab: string;
  start: { row: number; col: number };
  end: { row: number; col: number };
} {
  const [, cells = "A1"] = rangeA1.split("!");
  const [startRef = "A1", endRef = startRef] = cells.split(":");
  return { tab: unquoteTab(rangeA1), start: cellOf(startRef, false), end: cellOf(endRef, true) };
}

function requireTab(spreadsheet: FakeSpreadsheet, title: string): FakeSheetTab {
  const tab = spreadsheet.tabs.get(title);
  if (!tab) throw new SheetsError("sheets_not_found");
  return tab;
}

/** In-memory `SheetsClient` with per-spreadsheet failure modes and a small A1 grid. */
export function createFakeSheets(): FakeSheets {
  const spreadsheets = new Map<string, FakeSpreadsheet>();
  const calls: FakeSheetsCall[] = [];

  function spreadsheetOf(id: string): FakeSpreadsheet {
    const spreadsheet = spreadsheets.get(id);
    if (!spreadsheet) throw new SheetsError("sheets_not_found");
    const failure = errorOf(spreadsheet.mode);
    if (failure) throw failure;
    return spreadsheet;
  }

  function tab(spreadsheet: FakeSpreadsheet, title: string): FakeSheetTab {
    const existing = spreadsheet.tabs.get(title);
    if (existing) return existing;
    const created: FakeSheetTab = {
      sheetId: spreadsheet.nextSheetId,
      title,
      grid: new Map(),
    };
    spreadsheet.nextSheetId += 1;
    spreadsheet.tabs.set(title, created);
    return created;
  }

  const client: SheetsClient = {
    async getSpreadsheet(spreadsheetId) {
      calls.push({ method: "getSpreadsheet", spreadsheetId });
      const spreadsheet = spreadsheetOf(spreadsheetId);
      const info: SpreadsheetInfo = {
        title: spreadsheet.title,
        sheets: [...spreadsheet.tabs.values()].map((sheet) => ({
          sheetId: sheet.sheetId,
          title: sheet.title,
        })),
      };
      return info;
    },

    async addSheet(spreadsheetId, title) {
      calls.push({ method: "addSheet", spreadsheetId });
      const spreadsheet = spreadsheetOf(spreadsheetId);
      tab(spreadsheet, title);
    },

    async clearRange(spreadsheetId, rangeA1) {
      calls.push({ method: "clearRange", spreadsheetId, range: rangeA1 });
      const spreadsheet = spreadsheetOf(spreadsheetId);
      const target = rangeOf(rangeA1);
      const sheet = requireTab(spreadsheet, target.tab);
      const maxRow = Math.min(target.end.row, Math.max(0, ...sheet.grid.keys()));
      for (let row = target.start.row; row <= maxRow; row += 1) {
        const line = sheet.grid.get(row);
        if (!line) continue;
        const maxCol = Math.min(target.end.col, Math.max(0, ...line.keys()));
        for (let col = target.start.col; col <= maxCol; col += 1) {
          line.delete(col);
        }
        if (line.size === 0) sheet.grid.delete(row);
      }
    },

    async writeRange(spreadsheetId, rangeA1, rows) {
      calls.push({ method: "writeRange", spreadsheetId, range: rangeA1, rows });
      const spreadsheet = spreadsheetOf(spreadsheetId);
      const target = rangeOf(rangeA1);
      const sheet = requireTab(spreadsheet, target.tab);
      rows.forEach((line, rowOffset) => {
        const rowIndex = target.start.row + rowOffset;
        const cells = sheet.grid.get(rowIndex) ?? new Map<number, string>();
        line.forEach((value, colOffset) => {
          cells.set(target.start.col + colOffset, value);
        });
        sheet.grid.set(rowIndex, cells);
      });
    },
  };

  return {
    client,
    calls,
    addSpreadsheet(input) {
      const spreadsheet: FakeSpreadsheet = {
        id: input.id,
        title: input.title,
        mode: input.mode ?? "ok",
        tabs: new Map(),
        nextSheetId: 1,
      };
      for (const title of input.tabs ?? ["Sheet1"]) tab(spreadsheet, title);
      spreadsheets.set(input.id, spreadsheet);
    },
    setMode(spreadsheetId, mode) {
      const spreadsheet = spreadsheets.get(spreadsheetId);
      if (!spreadsheet) throw new Error(`fake spreadsheet ${spreadsheetId} missing`);
      spreadsheet.mode = mode;
    },
    values(spreadsheetId, tabTitle) {
      const spreadsheet = spreadsheets.get(spreadsheetId);
      const sheet = spreadsheet?.tabs.get(tabTitle);
      if (!sheet) return [];
      const maxRow = Math.max(0, ...sheet.grid.keys());
      const rows: string[][] = [];
      for (let rowIndex = 1; rowIndex <= maxRow; rowIndex += 1) {
        const line = sheet.grid.get(rowIndex) ?? new Map<number, string>();
        const maxCol = Math.max(0, ...line.keys());
        const values: string[] = [];
        for (let colIndex = 1; colIndex <= maxCol; colIndex += 1) {
          values.push(line.get(colIndex) ?? "");
        }
        rows.push(values);
      }
      while (rows.length > 0 && rows.at(-1)?.every((value) => value === "")) rows.pop();
      return rows;
    },
    tabExists(spreadsheetId, tabTitle) {
      return spreadsheets.get(spreadsheetId)?.tabs.has(tabTitle) === true;
    },
    clearCalls() {
      calls.length = 0;
    },
  };
}
