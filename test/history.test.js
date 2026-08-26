import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, push, undo, redo, canUndo, canRedo } from '../src/model/history.js';

test('new history has present, no undo/redo', () => {
  const h = createHistory('A');
  assert.equal(h.present, 'A');
  assert.equal(canUndo(h), false);
  assert.equal(canRedo(h), false);
});
test('push records and enables undo', () => {
  let h = createHistory('A');
  h = push(h, 'B');
  assert.equal(h.present, 'B');
  assert.equal(canUndo(h), true);
});
test('undo/redo move between states', () => {
  let h = push(createHistory('A'), 'B');
  h = undo(h);
  assert.equal(h.present, 'A');
  assert.equal(canRedo(h), true);
  h = redo(h);
  assert.equal(h.present, 'B');
});
test('push after undo clears the redo future', () => {
  let h = push(createHistory('A'), 'B');
  h = undo(h);          // present A, future [B]
  h = push(h, 'C');     // present C, future cleared
  assert.equal(h.present, 'C');
  assert.equal(canRedo(h), false);
});
test('undo at start / redo at end are no-ops', () => {
  let h = createHistory('A');
  assert.equal(undo(h).present, 'A');
  assert.equal(redo(h).present, 'A');
});
