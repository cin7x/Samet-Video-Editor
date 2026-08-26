import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outputDims, ratioToCss, RATIOS, nearestRatio } from '../src/model/output.js';

test('outputDims returns correct dims for 9:16', () => {
  const d = outputDims('9:16');
  assert.deepEqual(d, { width: 1080, height: 1920 });
});

test('outputDims returns correct dims for 1:1', () => {
  const d = outputDims('1:1');
  assert.deepEqual(d, { width: 1080, height: 1080 });
});

test('outputDims falls back to 16:9 for unknown ratio', () => {
  const d = outputDims('unknown');
  assert.deepEqual(d, { width: 1920, height: 1080 });
});

test('outputDims falls back to 16:9 for undefined', () => {
  const d = outputDims(undefined);
  assert.deepEqual(d, { width: 1920, height: 1080 });
});

test('ratioToCss converts 9:16 to 9/16', () => {
  assert.equal(ratioToCss('9:16'), '9/16');
});

test('ratioToCss converts 16:9 to 16/9', () => {
  assert.equal(ratioToCss('16:9'), '16/9');
});

test('ratioToCss converts 1:1 to 1/1', () => {
  assert.equal(ratioToCss('1:1'), '1/1');
});

test('RATIOS contains all 5 presets', () => {
  assert.deepEqual(RATIOS, ['16:9', '9:16', '1:1', '4:5', '4:3']);
});

test('nearestRatio: exact landscape 1920x1080 → 16:9', () => {
  assert.equal(nearestRatio(1920, 1080), '16:9');
});

test('nearestRatio: exact portrait 1080x1920 → 9:16', () => {
  assert.equal(nearestRatio(1080, 1920), '9:16');
});

test('nearestRatio: square 1080x1080 → 1:1', () => {
  assert.equal(nearestRatio(1080, 1080), '1:1');
});

test('nearestRatio: tall phone 1170x2532 snaps to nearest 9:16', () => {
  assert.equal(nearestRatio(1170, 2532), '9:16');
});

test('nearestRatio: 1080x1350 → 4:5', () => {
  assert.equal(nearestRatio(1080, 1350), '4:5');
});

test('nearestRatio: 1440x1080 → 4:3', () => {
  assert.equal(nearestRatio(1440, 1080), '4:3');
});

test('nearestRatio: invalid dims → null', () => {
  assert.equal(nearestRatio(0, 1080), null);
  assert.equal(nearestRatio(1920, 0), null);
  assert.equal(nearestRatio(undefined, undefined), null);
});
