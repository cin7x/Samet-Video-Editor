import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyIncompatibility } from '../ffmpeg/copy-compat.js';

// The stream-copy export joins sources with the concat demuxer, which writes the FIRST
// source's stream header for the whole file. Two recordings can match on codec, size and
// frame rate and still differ in profile or parameter sets (OBS vs NVIDIA): the join then
// switches profile mid-file, and WhatsApp/Discord show black from that clip on.

const v = (over = {}) => ({ codec: 'h264', profile: 'High', level: 42, width: 1920, height: 1080, pixFmt: 'yuv420p', frameRate: '60/1', extradataHash: 'CRC32:aaaa', durationSec: 10, ...over });
const a = (over = {}) => ({ codec: 'aac', sampleRate: 48000, channels: 2, extradataHash: 'CRC32:bbbb', durationSec: 10, ...over });

test('identical recordings can be stream-copied', () => {
  assert.equal(copyIncompatibility([{ video: v(), audio: a() }, { video: v({ durationSec: 99 }), audio: a({ durationSec: 99 }) }]), null);
});

test('a single source is always compatible with itself', () => {
  assert.equal(copyIncompatibility([{ video: v(), audio: a() }]), null);
});

for (const [field, value] of [['profile', 'Main'], ['level', 51], ['pixFmt', 'yuv420p10le'], ['extradataHash', 'CRC32:cccc'], ['frameRate', '120/1']]) {
  test(`video ${field} differing forces a re-encode`, () => {
    const why = copyIncompatibility([{ video: v(), audio: a() }, { video: v({ [field]: value }), audio: a() }]);
    assert.ok(why, `${field} must be caught`);
  });
}

for (const [field, value] of [['sampleRate', 44100], ['channels', 1], ['codec', 'opus'], ['extradataHash', 'CRC32:dddd']]) {
  test(`audio ${field} differing forces a re-encode`, () => {
    const why = copyIncompatibility([{ video: v(), audio: a() }, { video: v(), audio: a({ [field]: value }) }]);
    assert.ok(why, `${field} must be caught`);
  });
}

test('an unreadable source is never assumed compatible', () => {
  assert.ok(copyIncompatibility([{ video: v(), audio: a() }, null]));
});
