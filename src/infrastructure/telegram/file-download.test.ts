import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import { Api } from "grammy";
import { afterEach, describe, expect, it } from "vitest";

import { fetchTelegramFile, TelegramFileTooBigError } from "./file-download.js";

const TOKEN = "123456:test-token";
const MAX_BYTES = 128;

interface FileServer {
  readonly apiRoot: string;
  close(): Promise<void>;
}

async function startFileServer(file: {
  readonly filePath: string;
  readonly fileSize?: number;
  readonly bodyBytes?: number;
}): Promise<FileServer> {
  const server: FastifyInstance = Fastify({ logger: false });
  server.post(`/bot${TOKEN}/getFile`, () => ({
    ok: true,
    result: {
      file_id: "file-id",
      file_unique_id: "file-unique-id",
      file_path: file.filePath,
      ...(file.fileSize !== undefined ? { file_size: file.fileSize } : {}),
    },
  }));
  server.get(`/file/bot${TOKEN}/*`, async (_request, reply) => {
    const size = file.bodyBytes ?? file.fileSize ?? 0;
    return reply.type("application/octet-stream").send(Buffer.alloc(size, 65));
  });
  await server.listen({ host: "127.0.0.1", port: 0 });
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("file server has no port");
  return {
    apiRoot: `http://127.0.0.1:${address.port}`,
    close: () => server.close(),
  };
}

describe("fetchTelegramFile", () => {
  let server: FileServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it("downloads a cloud file to the destination", async () => {
    server = await startFileServer({ filePath: "photos/file.jpg", fileSize: 5 });
    const dir = await mkdtemp(path.join(tmpdir(), "tgap-download-"));
    const destination = path.join(dir, "preview.jpg");
    const api = new Api(TOKEN, { apiRoot: server.apiRoot });

    const result = await fetchTelegramFile(api, "file-id", destination, {
      maxBytes: MAX_BYTES,
      apiRoot: server.apiRoot,
    });

    expect(result).toEqual({ bytes: 5 });
    expect(await readFile(destination)).toEqual(Buffer.alloc(5, 65));
  });

  it("refuses a file whose declared size is above the limit", async () => {
    server = await startFileServer({ filePath: "photos/file.jpg", fileSize: MAX_BYTES + 1 });
    const api = new Api(TOKEN, { apiRoot: server.apiRoot });
    const error = await fetchTelegramFile(api, "file-id", path.join(tmpdir(), "x.jpg"), {
      maxBytes: MAX_BYTES,
      apiRoot: server.apiRoot,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(TelegramFileTooBigError);
    expect((error as TelegramFileTooBigError).code).toBe("file_too_big_cloud");
  });

  it("refuses a known size above the limit", async () => {
    server = await startFileServer({ filePath: "photos/file.jpg", fileSize: 5 });
    const api = new Api(TOKEN, { apiRoot: server.apiRoot });

    const error = await fetchTelegramFile(api, "file-id", path.join(tmpdir(), "x.jpg"), {
      maxBytes: MAX_BYTES,
      apiRoot: server.apiRoot,
      knownSizeBytes: MAX_BYTES + 1,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(TelegramFileTooBigError);
    expect((error as TelegramFileTooBigError).fileSize).toBe(MAX_BYTES + 1);
  });

  it("aborts a streamed body above the limit and removes the part file", async () => {
    server = await startFileServer({
      filePath: "photos/file.jpg",
      fileSize: MAX_BYTES,
      bodyBytes: MAX_BYTES + 20,
    });
    const dir = await mkdtemp(path.join(tmpdir(), "tgap-download-"));
    const destination = path.join(dir, "preview.jpg");
    const api = new Api(TOKEN, { apiRoot: server.apiRoot });

    const error = await fetchTelegramFile(api, "file-id", destination, {
      maxBytes: MAX_BYTES,
      apiRoot: server.apiRoot,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(TelegramFileTooBigError);
    await expect(readFile(`${destination}.part`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("copies an absolute Local Bot API path", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tgap-download-"));
    const source = path.join(dir, "source.jpg");
    const destination = path.join(dir, "preview.jpg");
    await writeFile(source, Buffer.alloc(9, 66));
    server = await startFileServer({ filePath: source, fileSize: 9 });
    const api = new Api(TOKEN, { apiRoot: server.apiRoot });

    const result = await fetchTelegramFile(api, "file-id", destination, {
      maxBytes: MAX_BYTES,
      apiRoot: server.apiRoot,
    });

    expect(result).toEqual({ bytes: 9 });
    expect(await readFile(destination)).toEqual(Buffer.alloc(9, 66));
  });
});
