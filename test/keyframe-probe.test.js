import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseKeyframeTimes, probeKeyframeMap, parseKeyframePackets } from '../ffmpeg/keyframe-probe.js';

// `ffprobe -skip_frame nokey -select_streams v:0 -show_entries frame=pts_time -of csv=p=0`
// emits one pts per line. The first line often carries a trailing comma (csv writer quirk)
// and some containers emit "N/A" for a frame with no pts.

test('parseKeyframeTimes: parses ffprobe csv output into sorted seconds', () => {
  const out = '0.000000,\n4.000000\n8.000000\n12.000000\n';
  assert.deepEqual(parseKeyframeTimes(out), [0, 4, 8, 12]);
});

test('parseKeyframeTimes: drops N/A and blank lines', () => {
  const out = '0.000000,\nN/A\n\n2.500000\n';
  assert.deepEqual(parseKeyframeTimes(out), [0, 2.5]);
});

test('parseKeyframeTimes: sorts out-of-order input', () => {
  assert.deepEqual(parseKeyframeTimes('8\n0\n4\n'), [0, 4, 8]);
});

test('parseKeyframeTimes: empty / garbage input → empty list', () => {
  assert.deepEqual(parseKeyframeTimes(''), []);
  assert.deepEqual(parseKeyframeTimes('nope\n'), []);
  assert.deepEqual(parseKeyframeTimes(null), []);
});

// ---------------------------------------------------------------------------
// Concurrency bound
// ---------------------------------------------------------------------------

// Each probe reads its whole source: `-skip_frame nokey` still demuxes every packet.
// Firing one per distinct source at once put N multi-GB scans on one disk before a
// single progress event could be sent, which is what "Orijinal (kopya) hic baslamiyor"
// looked like from the outside.
test('probeKeyframeMap runs at most `concurrency` probes at a time', async () => {
  let live = 0, peak = 0;
  const fake = () => new Promise((resolve) => {
    live++; peak = Math.max(peak, live);
    setTimeout(() => { live--; resolve([0, 2, 4]); }, 5);
  });
  const paths = Array.from({ length: 8 }, (_, i) => `s${i}.mp4`);
  const map = await probeKeyframeMap('ffprobe', paths, { concurrency: 2, probe: fake });
  assert.equal(peak, 2, `expected at most 2 concurrent probes, saw ${peak}`);
  assert.equal(Object.keys(map).length, 8);
  assert.deepEqual(map['s3.mp4'], [0, 2, 4]);
});

test('probeKeyframeMap still probes each distinct source exactly once', async () => {
  const seen = [];
  const fake = (_ff, p) => { seen.push(p); return Promise.resolve([1]); };
  const map = await probeKeyframeMap('ffprobe', ['a.mp4', 'b.mp4', 'a.mp4', 'b.mp4'], { probe: fake });
  assert.deepEqual(seen.sort(), ['a.mp4', 'b.mp4']);
  assert.deepEqual(Object.keys(map).sort(), ['a.mp4', 'b.mp4']);
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Keyframe packets (pts + dts)
//
// A stream copy is rebased on the first packet's DTS (-avoid_negative_ts make_zero),
// while a cut is chosen against the PTS. With B-frames the two differ by the reorder
// depth — measured 0.0667s, exactly two frames at 30fps — so packaging needs both.
//
// These come from packets rather than frames: under `-skip_frame nokey` ffprobe prints
// a dts belonging to whatever packet it last read, which on the test source made the
// keyframe at pts 0 report a dts of 3.93.
// ---------------------------------------------------------------------------

test('parseKeyframePackets keeps only keyframes, with both timestamps', () => {
  const out = [
    '4.000000,3.933333,K__',
    '4.133333,3.966667,___',
    '6.000000,5.933333,K__',
    '6.066667,6.000000,___',
  ].join('\n');
  assert.deepEqual(parseKeyframePackets(out), [
    { pts: 4, dts: 3.933333 },
    { pts: 6, dts: 5.933333 },
  ]);
});

test('parseKeyframePackets sorts by pts, since packets arrive in decode order', () => {
  const out = '8.000000,7.933333,K__\n4.000000,3.933333,K__\n';
  assert.deepEqual(parseKeyframePackets(out).map((p) => p.pts), [4, 8]);
});

test('parseKeyframePackets falls back to pts when a container reports no dts', () => {
  assert.deepEqual(parseKeyframePackets('4.000000,N/A,K__\n'), [{ pts: 4, dts: 4 }]);
});

test('parseKeyframePackets ignores rows it cannot use', () => {
  assert.deepEqual(parseKeyframePackets('N/A,N/A,K__\n\n'), []);
  assert.deepEqual(parseKeyframePackets(''), []);
  assert.deepEqual(parseKeyframePackets(null), []);
});
