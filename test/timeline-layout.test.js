import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipWidth, handleWidth, filmstripTileIndices, gapButtonFits, snapTargets,
         contentWidth, isSpanVisible, zoomToSpan, framesInWindow, needsDenserStrip,
         sliderToZoom, zoomToSlider } from '../src/ui/timeline-geometry.js';

// ── clipWidth: a clip's on-screen width is its REAL duration. No minimum-width
// inflation: an inflated short clip overlaps its neighbour and pushes the visual
// end of the timeline past the real one (playhead then looks misaligned).
test('clipWidth is duration * pxPerSec', () => {
  assert.equal(clipWidth(2, 28), 56);
  assert.equal(clipWidth(10.5, 4), 42);
});
test('clipWidth does not inflate short clips to a minimum', () => {
  assert.equal(clipWidth(0.2, 15), 3);          // used to be 36 (MIN_CLIP_W)
  assert.equal(clipWidth(1, 15), 15);
});
test('clipWidth keeps a sub-pixel clip visible at 1px', () => {
  assert.equal(clipWidth(0.01, 15), 1);
  assert.equal(clipWidth(0, 28), 1);
});
test('adjacent clips never overlap at any zoom', () => {
  const clips = [{ start: 0, dur: 5 }, { start: 5, dur: 0.3 }, { start: 5.3, dur: 4 }];
  for (const pps of [0.5, 15, 28, 240]) {
    for (let i = 1; i < clips.length; i++) {
      const prev = clips[i - 1];
      const prevRight = prev.start * pps + clipWidth(prev.dur, pps);
      const left = clips[i].start * pps;
      assert.ok(prevRight <= left + 1, `overlap at ${pps} px/s: ${prevRight} > ${left}`);
    }
  }
});
test('visual timeline end matches the real end', () => {
  const pps = 15;
  const clips = [{ start: 0, dur: 5 }, { start: 5, dur: 0.4 }, { start: 5.4, dur: 5.26 }];
  const last = clips[clips.length - 1];
  const visualEnd = last.start * pps + clipWidth(last.dur, pps);
  assert.ok(Math.abs(visualEnd - 10.66 * pps) < 1);
});

// ── handleWidth: trim handles must stay inside their own clip and never
// overlap each other, however narrow the clip gets.
test('handleWidth is the full 11px on wide clips', () => {
  assert.equal(handleWidth(200), 11);
  assert.equal(handleWidth(44), 11);
});
test('handleWidth leaves at least half the clip body grabbable', () => {
  for (const w of [16, 20, 24, 32, 44, 120]) {
    assert.ok(handleWidth(w) * 2 <= w / 2, `handles eat too much of a ${w}px clip`);
  }
});
test('handleWidth is 0 on clips too narrow to hold handles', () => {
  // otherwise every click on the tiny clip lands on a handle -> trim cursor,
  // and the clip can never be selected or moved.
  assert.equal(handleWidth(15), 0);
  assert.equal(handleWidth(8), 0);
  assert.equal(handleWidth(1), 0);
});

// ── filmstripTileIndices: fixed-width tiles across the clip body, each showing
// the source frame nearest that tile's own time. Never one frame stretched over
// the whole clip.
const src = (n) => ({ filmstrip: Array.from({ length: n }, (_, i) => 'f' + i), durationSec: 100, inSec: 0, outSec: 100 });

test('tile count follows clip width, not source frame count', () => {
  assert.equal(filmstripTileIndices(src(10), 320, 80).length, 4);
  assert.equal(filmstripTileIndices(src(10), 800, 80).length, 10);
  assert.equal(filmstripTileIndices(src(10), 40, 80).length, 1);
});
test('tiles sample evenly across the whole source when untrimmed', () => {
  assert.deepEqual(filmstripTileIndices(src(10), 800, 80), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});
test('tiles map to the trimmed window only', () => {
  // window [50,70] of a 100s source with 10 frames (one frame per 10s, sampled at
  // its centre) -> the two tiles land on frames 5 and 6, never back at 0.
  const clip = { filmstrip: Array.from({ length: 10 }, (_, i) => 'f' + i), durationSec: 100, inSec: 50, outSec: 70 };
  const idx = filmstripTileIndices(clip, 160, 80);
  assert.deepEqual(idx, [5, 6]);
});
test('a short window with one available frame repeats it instead of stretching', () => {
  // 1s window of a 100s source: only frame 0..0 covers it -> 3 tiles, same frame
  const clip = { filmstrip: Array.from({ length: 10 }, (_, i) => 'f' + i), durationSec: 100, inSec: 2, outSec: 3 };
  const idx = filmstripTileIndices(clip, 240, 80);
  assert.equal(idx.length, 3);
  assert.deepEqual(idx, [0, 0, 0]);
});
test('indices stay inside the source frame array', () => {
  const clip = { filmstrip: ['a', 'b'], durationSec: 10, inSec: 0, outSec: 10 };
  for (const i of filmstripTileIndices(clip, 1000, 80)) {
    assert.ok(i >= 0 && i < 2, 'index out of range: ' + i);
  }
});
test('empty filmstrip yields no tiles', () => {
  assert.deepEqual(filmstripTileIndices({ filmstrip: [], durationSec: 10 }, 300, 80), []);
});

// ── gapButtonFits: the fixed-size "delete gap" pill must not spill out of a gap
// narrower than itself (it would then float over the neighbouring clips).
test('gapButtonFits is true for a comfortably wide gap', () => {
  assert.equal(gapButtonFits(200), true);
  assert.equal(gapButtonFits(30), true);
});
test('gapButtonFits is false once the gap is narrower than the pill', () => {
  assert.equal(gapButtonFits(29), false);
  assert.equal(gapButtonFits(4), false);
  assert.equal(gapButtonFits(0), false);
});

// ── snapTargets: magnet targets. Markers are user-placed reference points, so a
// cut/drag must be able to land exactly on one.
const proj = {
  tracks: [{ clips: [{ id: 'a', startSec: 0, inSec: 0, outSec: 2, durationSec: 2 }] },
           { clips: [{ id: 'b', startSec: 5, inSec: 0, outSec: 3, durationSec: 3 }] }],
};
test('snapTargets includes 0, the playhead and every clip edge', () => {
  const got = snapTargets(proj, null, { playhead: 7.5, markers: [] });
  for (const v of [0, 7.5, 2, 5, 8]) assert.ok(got.includes(v), 'missing target ' + v);
});
test('snapTargets includes markers', () => {
  const got = snapTargets(proj, null, { playhead: 0, markers: [3.25, 9] });
  assert.ok(got.includes(3.25));
  assert.ok(got.includes(9));
});
test('snapTargets excludes the dragged clip own edges', () => {
  const got = snapTargets(proj, 'b', { playhead: 0, markers: [] });
  assert.ok(!got.includes(5));
  assert.ok(!got.includes(8));
  assert.ok(got.includes(2), 'other clips still snap');
});

// ── contentWidth: scrollable width. The tail room after the last clip must be a
// constant number of pixels, not a constant number of SECONDS (4s of tail is
// 60px at 54% zoom but 960px of dead scroll at 857%).
test('contentWidth is the timeline plus a fixed pixel tail', () => {
  assert.equal(contentWidth(10, 28, 0, 240), 520);
  assert.equal(contentWidth(10, 240, 0, 240), 2640);
});
test('contentWidth never goes below the viewport width', () => {
  assert.equal(contentWidth(1, 28, 900, 240), 900);
});

// ── isSpanVisible: which clips are close enough to the viewport to be worth
// filling with filmstrip frames.
test('isSpanVisible is true for a clip inside the viewport', () => {
  assert.equal(isSpanVisible(100, 50, 0, 800, 0), true);
});
test('isSpanVisible is false for a clip far off-screen', () => {
  assert.equal(isSpanVisible(5000, 50, 0, 800, 400), false);
  assert.equal(isSpanVisible(0, 50, 4000, 800, 400), false);
});
test('isSpanVisible keeps clips inside the margin', () => {
  assert.equal(isSpanVisible(1000, 50, 0, 800, 400), true);   // 200px past the edge, margin 400
  assert.equal(isSpanVisible(1300, 50, 0, 800, 400), false);  // 500px past the edge
});
test('isSpanVisible is true for a clip straddling the viewport', () => {
  assert.equal(isSpanVisible(-200, 5000, 0, 800, 0), true);
});

// ── zoomToSpan: fit one selection to the viewport (trim a tiny clip without
// hunting for it at timeline zoom).
test('zoomToSpan fits the span into the viewport minus padding', () => {
  const { pxPerSec } = zoomToSpan(10, 20, 1000, 100, 0.5, 240);
  assert.equal(pxPerSec, 80);        // (1000 - 2*100) / 10s
});
test('zoomToSpan clamps to the zoom range', () => {
  assert.equal(zoomToSpan(0, 0.001, 1000, 100, 0.5, 240).pxPerSec, 240);
  assert.equal(zoomToSpan(0, 100000, 1000, 100, 0.5, 240).pxPerSec, 0.5);
});
test('zoomToSpan scrolls so the span starts one pad in', () => {
  const { pxPerSec, scrollLeft } = zoomToSpan(10, 20, 1000, 100, 0.5, 240);
  assert.equal(scrollLeft, 10 * pxPerSec - 100);
});
test('zoomToSpan never scrolls past 0', () => {
  assert.equal(zoomToSpan(0, 2, 1000, 100, 0.5, 240).scrollLeft, 0);
});
test('zoomToSpan tolerates a zero-length span', () => {
  const r = zoomToSpan(5, 5, 1000, 100, 0.5, 240);
  assert.ok(r.pxPerSec > 0 && Number.isFinite(r.pxPerSec));
  assert.ok(r.scrollLeft >= 0);
});

// ── needsDenserStrip: at high zoom a clip trimmed out of a long source has more
// tiles than the source has frames inside that window, so tiles repeat. That is
// the (and the only) moment worth asking for extra frames — never on import.
test('framesInWindow counts the source frames inside the trimmed window', () => {
  assert.equal(framesInWindow(src(10)), 10);
  assert.equal(framesInWindow({ filmstrip: Array(10).fill('f'), durationSec: 100, inSec: 50, outSec: 100 }), 5);
});
test('framesInWindow is at least 1 for a very short window', () => {
  assert.equal(framesInWindow({ filmstrip: Array(10).fill('f'), durationSec: 100, inSec: 2, outSec: 3 }), 1);
});
test('framesInWindow is 0 without a filmstrip', () => {
  assert.equal(framesInWindow({ filmstrip: [], durationSec: 10 }), 0);
});
test('needsDenserStrip is false when the window has enough frames', () => {
  assert.equal(needsDenserStrip(src(10), 800, 80), false);
  assert.equal(needsDenserStrip(src(10), 80, 80), false);
});
test('needsDenserStrip is true when tiles outnumber the available frames', () => {
  assert.equal(needsDenserStrip(src(10), 2400, 80), true);
  const trimmed = { filmstrip: Array.from({ length: 10 }, (_, i) => 'f' + i), durationSec: 100, inSec: 2, outSec: 3 };
  assert.equal(needsDenserStrip(trimmed, 240, 80), true);
});
test('needsDenserStrip is false without a filmstrip to improve on', () => {
  assert.equal(needsDenserStrip({ filmstrip: [], durationSec: 10 }, 2400, 80), false);
});

// ── log zoom slider: a linear 0.5..600 slider crushes the useful range into the
// left tenth of the track. Map the slider position exponentially instead.
test('sliderToZoom hits the ends exactly', () => {
  assert.equal(sliderToZoom(0, 0.5, 600), 0.5);
  assert.equal(sliderToZoom(1000, 0.5, 600), 600);
});
test('sliderToZoom is monotonic', () => {
  let prev = 0;
  for (let v = 0; v <= 1000; v += 50) {
    const z = sliderToZoom(v, 0.5, 600);
    assert.ok(z > prev, `not increasing at ${v}`);
    prev = z;
  }
});
test('zoomToSlider round-trips', () => {
  for (const z of [0.5, 3, 28, 120, 600]) {
    const back = sliderToZoom(zoomToSlider(z, 0.5, 600), 0.5, 600);
    assert.ok(Math.abs(back - z) < z * 0.01, `${z} -> ${back}`);
  }
});
test('100% zoom lands in the middle half of the track, not the left edge', () => {
  const pos = zoomToSlider(28, 0.5, 600);
  assert.ok(pos > 250 && pos < 750, 'default zoom at slider pos ' + pos);
});
test('zoomToSlider clamps out-of-range values', () => {
  assert.equal(zoomToSlider(0.01, 0.5, 600), 0);
  assert.equal(zoomToSlider(9000, 0.5, 600), 1000);
});
