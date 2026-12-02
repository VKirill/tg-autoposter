export type MediaErrorCode =
  | "ffmpeg_missing"
  | "ffmpeg_failed"
  | "ffmpeg_timeout"
  | "ffprobe_failed"
  | "file_too_big_cloud"
  | "file_too_big"
  | "upload_too_big"
  | "download_failed"
  | "local_file_unreadable"
  | "font_missing"
  | "unsupported_media"
  | "watermark_image_wrong_bot"
  | "processing_failed";

export type MediaErrorDetails = Readonly<Record<string, number | string>>;

/** Failure of a media tool, file download or image operation. Carries only safe scalar context. */
export class MediaError extends Error {
  readonly code: MediaErrorCode;
  readonly details: MediaErrorDetails;

  constructor(code: MediaErrorCode, details: MediaErrorDetails = {}, options?: ErrorOptions) {
    super(`media error: ${code}`, options);
    this.name = "MediaError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}
