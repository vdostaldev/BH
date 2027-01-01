export interface PixelSize {
  width: number;
  height: number;
}

/** Canvas size in device pixels, shrunk evenly if it exceeds the texture limit. */
export function fitCanvas(
  cssWidth: number,
  cssHeight: number,
  pixelRatio: number,
  maxDimension: number,
): PixelSize {
  const width = cssWidth * pixelRatio;
  const height = cssHeight * pixelRatio;
  const shrink = Math.min(1, maxDimension / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * shrink)),
    height: Math.max(1, Math.round(height * shrink)),
  };
}
