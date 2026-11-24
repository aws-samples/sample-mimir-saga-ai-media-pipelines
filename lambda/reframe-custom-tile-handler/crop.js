/**
 * 9:16 crop maths for Reframe Custom, sized to the real source frame.
 *
 * Each Lambda is its own code asset, so lambda/reframe-custom-tile-handler/crop.js
 * is an identical copy. test/reframe-custom-crop.test.js checks the two match.
 *
 * Elemental Inference (EI) runs on a 1280x720 rescale of the whole source frame
 * and reports subject positions on a 0-10000 scale across that frame. The scale
 * covers the full frame whatever the source size or aspect ratio, so it maps
 * straight onto source pixels.
 */

const EI_SCALE = 10000;

const evenFloor = (n) => Math.floor(n / 2) * 2;
const evenRound = (n) => Math.round(n / 2) * 2;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// A missing or invalid EI coordinate centres the crop instead of producing NaN.
const normToPixel = (norm, size) =>
  (Number.isFinite(norm) ? clamp(norm, 0, EI_SCALE) : EI_SCALE / 2) / EI_SCALE * size;

/**
 * Read and check the source frame size the CMAF step probed.
 * Throws a readable error when it is missing, so the scene fails with a clear
 * message instead of a MediaConvert or FFmpeg bounds error.
 */
function sourceDimensions(event) {
  const width = Number(event.sourceWidth);
  const height = Number(event.sourceHeight);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new Error(
      `Source video dimensions unknown (sourceWidth=${event.sourceWidth}, sourceHeight=${event.sourceHeight}): ` +
      'the CMAF step could not probe the source, so no crop rectangle can be built');
  }
  return { width, height };
}

/**
 * Largest 9:16 rectangle that fits a width x height frame, centred on the EI
 * subject and clamped to the frame. Every value is even (MediaConvert requires
 * even crop values), and x + width <= frame width, y + height <= frame height.
 */
function cropRect(width, height, normX, normY) {
  const maxW = evenFloor(width);
  const maxH = evenFloor(height);
  let cropW;
  let cropH;
  if (width * 16 >= height * 9) {
    // Wider than (or exactly) 9:16: keep the full height, pan horizontally.
    cropH = maxH;
    cropW = Math.min(maxW, evenRound(height * 9 / 16));
  } else {
    // Narrower than 9:16: keep the full width, pan vertically.
    cropW = maxW;
    cropH = Math.min(maxH, evenRound(width * 16 / 9));
  }
  const x = clamp(evenRound(normToPixel(normX, width) - cropW / 2), 0, evenFloor(width - cropW));
  const y = clamp(evenRound(normToPixel(normY, height) - cropH / 2), 0, evenFloor(height - cropH));
  return { x, y, width: cropW, height: cropH };
}

module.exports = { cropRect, sourceDimensions, EI_SCALE };
