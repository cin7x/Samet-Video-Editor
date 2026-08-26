// preview-geometry.js — pure geometry helpers for the preview stage.

/**
 * The largest box of `aspect` (w/h) that fits centred inside stageW x stageH.
 *
 * Crop mode uses this instead of the clip's own move/zoom transform. The transform box
 * is `scale * stageW` wide by `boxW / aspect` tall, so an enlarged clip — or any
 * portrait source — is taller than the stage, and `.pv-stage` is overflow:hidden: the
 * crop frame's handles end up outside the visible area with no way to grab them.
 */
export function containBox(aspect, stageW, stageH) {
  const a = (isFinite(aspect) && aspect > 0) ? aspect : 16 / 9;
  const stageA = stageW / stageH;
  let width, height;
  if (a > stageA) { width = stageW; height = stageW / a; }
  else { height = stageH; width = stageH * a; }
  return { left: (stageW - width) / 2, top: (stageH - height) / 2, width, height };
}
