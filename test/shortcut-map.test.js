import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventToCombo, comboTokens, resolveRemap } from '../src/ui/shortcut-map.js';

const ev = (over) => ({ code: '', key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

test('eventToCombo: normalizes key codes', () => {
  assert.equal(eventToCombo(ev({ code: 'KeyV' })), 'V');
  assert.equal(eventToCombo(ev({ code: 'Space', key: ' ' })), 'Space');
  assert.equal(eventToCombo(ev({ code: 'KeyD', ctrlKey: true })), 'Mod+D');
  assert.equal(eventToCombo(ev({ code: 'KeyZ', ctrlKey: true, shiftKey: true })), 'Mod+Shift+Z');
  assert.equal(eventToCombo(ev({ code: 'Backspace' })), 'Delete');
  assert.equal(eventToCombo(ev({ code: 'Home' })), 'Home');
});

test('eventToCombo: pure modifiers / Escape → null', () => {
  assert.equal(eventToCombo(ev({ code: 'ShiftLeft', key: 'Shift' })), null);
  assert.equal(eventToCombo(ev({ code: 'Escape' })), null);
});

test('comboTokens: splits + prettifies', () => {
  const toks = comboTokens('Mod+Shift+Z');
  assert.equal(toks.length, 3);
  assert.equal(toks[2], 'Z');
});

test('resolveRemap: default bindings map to renderer actions', () => {
  assert.equal(resolveRemap(ev({ code: 'KeyV' })), 'tool-select');
  assert.equal(resolveRemap(ev({ code: 'KeyB' })), 'split');   // B = split at playhead
  assert.equal(resolveRemap(ev({ code: 'KeyS' })), 'snap');
  assert.equal(resolveRemap(ev({ code: 'KeyM' })), 'marker');
  assert.equal(resolveRemap(ev({ code: 'Space', key: ' ' })), 'playpause');
  assert.equal(resolveRemap(ev({ code: 'KeyZ', ctrlKey: true })), 'undo');
  assert.equal(resolveRemap(ev({ code: 'KeyD', ctrlKey: true })), 'duplicate');
  assert.equal(resolveRemap(ev({ code: 'Delete' })), 'delete');
  assert.equal(resolveRemap(ev({ code: 'KeyX' })), null);   // unbound
});
