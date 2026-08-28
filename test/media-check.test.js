import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distinctSources, missingMediaMessage } from '../src/model/media-check.js';

test('distinctSources collapses repeats and skips clips with no source', () => {
  const clips = [
    { sourcePath: 'C:\\v\\a.mp4' },
    { sourcePath: 'C:\\v\\a.mp4' },
    { sourcePath: 'C:\\v\\b.mp4' },
    { type: 'text', text: 'merhaba' },
    null,
  ];
  assert.deepEqual(distinctSources(clips), ['C:\\v\\a.mp4', 'C:\\v\\b.mp4']);
});

test('distinctSources handles an empty timeline', () => {
  assert.deepEqual(distinctSources([]), []);
  assert.deepEqual(distinctSources(null), []);
});

test('missingMediaMessage lists the file names, not the full paths', () => {
  const msg = missingMediaMessage(['C:\\Users\\y\\Videos\\REPO 2026.08.21.mp4', '/home/y/kedi.webp']);
  assert.match(msg, /2 dosya bulunamadı/);
  assert.match(msg, /REPO 2026\.08\.21\.mp4/);
  assert.match(msg, /kedi\.webp/);
  assert.doesNotMatch(msg, /C:\\Users/, 'the full path is noise in a dialog');
});

test('missingMediaMessage uses the singular for one file', () => {
  const msg = missingMediaMessage(['C:\\v\\a.mp4']);
  assert.match(msg, /1 dosya bulunamadı/);
  assert.match(msg, /a\.mp4/);
});

test('missingMediaMessage caps the list and says how many are left', () => {
  const many = Array.from({ length: 12 }, (_, i) => `C:\\v\\klip-${i}.mp4`);
  const msg = missingMediaMessage(many, { max: 5 });
  assert.match(msg, /12 dosya bulunamadı/);
  assert.match(msg, /klip-0\.mp4/);
  assert.match(msg, /klip-4\.mp4/);
  assert.doesNotMatch(msg, /klip-5\.mp4/, 'the list stops at max');
  assert.match(msg, /7 dosya daha/);
});

test('missingMediaMessage is empty when nothing is missing', () => {
  assert.equal(missingMediaMessage([]), '');
  assert.equal(missingMediaMessage(null), '');
});
