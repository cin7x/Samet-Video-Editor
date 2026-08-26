import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrack, sortClips, overlaps, clipAtTime, canPlace } from '../src/model/track.js';

const clip = (id, startSec, dur) => ({ id, type:'video', startSec, inSec:0, outSec:dur, speed:1 });

test('createTrack empty', () => { const t = createTrack(); assert.deepEqual(t.clips, []); assert.ok(t.id); });

test('overlaps detects time intersection', () => {
  assert.equal(overlaps(clip('a',0,5), clip('b',4,5)), true);   // 0-5 vs 4-9
  assert.equal(overlaps(clip('a',0,5), clip('b',5,5)), false);  // 0-5 vs 5-10 (touching, not overlapping)
});

test('clipAtTime finds the clip covering t', () => {
  const t = { id:'t', clips:[clip('a',0,5), clip('b',10,5)] };
  assert.equal(clipAtTime(t, 3).id, 'a');
  assert.equal(clipAtTime(t, 12).id, 'b');
  assert.equal(clipAtTime(t, 7), null);   // gap
});

test('canPlace rejects overlap, allows fit (ignoring own id)', () => {
  const t = { id:'t', clips:[clip('a',0,5)] };
  assert.equal(canPlace(t, clip('b',3,5)), false);  // overlaps a
  assert.equal(canPlace(t, clip('b',5,5)), true);   // after a
  assert.equal(canPlace(t, clip('a',0,5)), true);   // same id ignored
});

test('sortClips orders by startSec', () => {
  const t = { id:'t', clips:[clip('b',10,5), clip('a',0,5)] };
  assert.deepEqual(sortClips(t).clips.map(c=>c.id), ['a','b']);
});
