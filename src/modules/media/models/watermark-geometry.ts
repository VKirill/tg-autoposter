import type { WatermarkPosition } from "../../templates/index.js";

export interface Size {
  readonly width: number;
  readonly height: number;
}

export function overlayWidth(base: Size, scalePercent: number): number {
  return Math.max(16, Math.round((base.width * scalePercent) / 100));
}

export function margin(base: Size): number {
  return Math.round(Math.min(base.width, base.height) * 0.03);
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(Math.round(value), max));

/** Integer top-left offset of the overlay, clamped inside the base image. */
export function overlayPosition(
  base: Size,
  overlay: Size,
  position: WatermarkPosition,
  marginPx: number,
): { left: number; top: number } {
  const maxLeft = Math.max(0, base.width - overlay.width);
  const maxTop = Math.max(0, base.height - overlay.height);
  const column = position.endsWith("left")
    ? "left"
    : position.endsWith("right")
      ? "right"
      : "center";
  const row = position.startsWith("top")
    ? "top"
    : position.startsWith("bottom")
      ? "bottom"
      : "middle";
  const left =
    column === "left"
      ? marginPx
      : column === "right"
        ? base.width - overlay.width - marginPx
        : (base.width - overlay.width) / 2;
  const top =
    row === "top"
      ? marginPx
      : row === "bottom"
        ? base.height - overlay.height - marginPx
        : (base.height - overlay.height) / 2;
  return { left: clamp(left, maxLeft), top: clamp(top, maxTop) };
}
