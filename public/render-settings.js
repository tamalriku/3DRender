export const QUALITY_LONG_EDGES = Object.freeze({
  '720p': 1280,
  '1080p': 1920,
  '1440p': 2560,
  '4k': 3840
});

export const ASPECT_RATIOS = Object.freeze(['16:9', '9:16', '1:1', '4:3', '3:4']);

function even(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

export function getAspectDimensions(aspectRatio, longEdge) {
  if (!ASPECT_RATIOS.includes(aspectRatio)) throw new Error('Choose a supported aspect ratio.');
  if (!Number.isInteger(longEdge) || longEdge < 2 || longEdge > 3840) throw new Error('Output size must be from 2 to 3840 pixels.');
  const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
  if (ratioWidth >= ratioHeight) {
    return { width: even(longEdge), height: even(longEdge * ratioHeight / ratioWidth) };
  }
  return { width: even(longEdge * ratioWidth / ratioHeight), height: even(longEdge) };
}

export function resolveOutputDimensions(quality, aspectRatio) {
  const longEdge = QUALITY_LONG_EDGES[quality];
  if (!longEdge) throw new Error('Choose an output quality from 720p to 4K.');
  return getAspectDimensions(aspectRatio, longEdge);
}
