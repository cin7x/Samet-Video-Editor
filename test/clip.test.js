import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClip, createTextClip, effectiveDuration, clipEnd } from '../src/model/clip.js';

const vprobe = { codec:'h264', width:1920, height:1080, fps:30, durationSec:10 };

test('createClip video defaults', () => {
  const c = createClip(vprobe, 'C:\\a.mp4');
  assert.equal(c.type, 'video'); assert.equal(c.inSec, 0); assert.equal(c.outSec, 10);
  assert.equal(c.startSec, 0); assert.equal(c.volume, 1); assert.equal(c.speed, 1);
  assert.equal(c.muted, false); assert.equal(c.transform, null);
  assert.deepEqual(c.filmstrip, []); assert.equal(c.name, 'a.mp4');
});

test('createClip image defaults (no fps, default 5s duration)', () => {
  const c = createClip({ width:800, height:600 }, 'C:\\pic.png', { type:'image' });
  assert.equal(c.type, 'image'); assert.equal(c.fps, 0);
  assert.equal(c.durationSec, 5); assert.equal(c.outSec, 5); assert.equal(c.codec, 'image');
});

test('createClip honors startSec opt', () => {
  const c = createClip(vprobe, 'a.mp4', { startSec: 12 });
  assert.equal(c.startSec, 12);
});

test('effectiveDuration: video accounts for trim+speed', () => {
  assert.equal(effectiveDuration({ type:'video', inSec:2, outSec:8, speed:2 }), 3);
});
test('effectiveDuration: image ignores speed', () => {
  assert.equal(effectiveDuration({ type:'image', inSec:0, outSec:5, speed:1 }), 5);
});
test('clipEnd = startSec + effectiveDuration', () => {
  assert.equal(clipEnd({ type:'video', startSec:10, inSec:0, outSec:4, speed:1 }), 14);
});

test('createClip has transitionIn: null by default', () => {
  const c = createClip(vprobe, 'C:\\a.mp4');
  assert.equal(c.transitionIn, null);
});

test('createClip has keyframes: {} by default', () => {
  const c = createClip(vprobe, 'C:\\a.mp4');
  assert.deepEqual(c.keyframes, {});
});

test('effectiveDuration: constant speed unchanged', () => {
  assert.ok(Math.abs(effectiveDuration({ type: 'video', inSec: 0, outSec: 4, speed: 2 }) - 2) < 1e-9);
});
test('effectiveDuration: speed keyframes use the time-map (slower → longer)', () => {
  const clip = { type: 'video', inSec: 0, outSec: 1, speed: 1, keyframes: { speed: [{ t: 0, v: 0.5 }, { t: 100, v: 0.5 }] } };
  assert.ok(Math.abs(effectiveDuration(clip) - 2) < 1e-3, `got ${effectiveDuration(clip)}`);
});

test('createTextClip: outline OFF by default, with colour + width defaults', () => {
  const c = createTextClip({ text: 'hi' });
  assert.equal(c.outline, false);
  assert.equal(c.outlineColor, '#000000');
  assert.equal(c.outlineWidth, 0.05);
});
test('createTextClip: honors outline opts', () => {
  const c = createTextClip({ outline: true, outlineColor: '#ff0000', outlineWidth: 0.12 });
  assert.equal(c.outline, true);
  assert.equal(c.outlineColor, '#ff0000');
  assert.equal(c.outlineWidth, 0.12);
});
