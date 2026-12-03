export { MediaError, type MediaErrorCode, type MediaErrorDetails } from "./errors.js";
export {
  checkMediaTools,
  probe,
  runFfmpeg,
  spawnTool,
  type MediaProbe,
  type SpawnToolOptions,
  type ToolResult,
  type ToolRunOptions,
} from "./ffmpeg.js";
export {
  compositeOverlay,
  DEFAULT_FONT_CANDIDATES,
  fitIntoCanvas,
  prepareImageOverlay,
  readImageInfo,
  renderTextOverlay,
  resolveFontFile,
  type ImageInfo,
  type OverlayImage,
} from "./images.js";
export {
  downloadTelegramFile,
  mediaFileLimits,
  type DownloadTelegramFileOptions,
  type MediaFileLimits,
} from "./telegram-files.js";
export { sweepStaleTempDirs, withTempDir } from "./temp-dir.js";
