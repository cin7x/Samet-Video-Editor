import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchShortcut, isEditableTarget } from '../src/ui/shortcuts.js';

const ev = (key, mods = {}) => ({ key, code: mods.code, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, shiftKey: !!mods.shift, altKey: !!mods.alt });

test('fixed plain keys', () => {
  assert.equal(matchShortcut(ev('ArrowLeft')), 'frame-back');
  assert.equal(matchShortcut(ev('ArrowRight')), 'frame-fwd');
  assert.equal(matchShortcut(ev('c')), 'tool-blade');               // C = bıçak aracı (B = çizgide böl)
  assert.equal(matchShortcut(ev('S', { shift: true })), 'detach');  // Shift+S = ses ayır
  assert.equal(matchShortcut(ev('i')), 'set-in');
  assert.equal(matchShortcut(ev('o')), 'set-out');
  assert.equal(matchShortcut(ev('End')), 'end');
  assert.equal(matchShortcut(ev('Escape')), 'deselect');
  assert.equal(matchShortcut(ev('+')), 'zoom-in');
  assert.equal(matchShortcut(ev('-')), 'zoom-out');
});

test('remappable actions are NOT handled by matchShortcut (resolved by shortcut-map)', () => {
  // these 10 default keys live in the remap layer now → matchShortcut returns null
  assert.equal(matchShortcut(ev(' ')), null);          // play
  assert.equal(matchShortcut(ev('Home')), null);       // home
  assert.equal(matchShortcut(ev('v')), null);          // select
  assert.equal(matchShortcut(ev('b')), null);          // blade
  assert.equal(matchShortcut(ev('s')), null);          // snap
  assert.equal(matchShortcut(ev('m')), null);          // marker
  assert.equal(matchShortcut(ev('Delete')), null);     // del
  assert.equal(matchShortcut(ev('z', { ctrl: true })), null);              // undo
  assert.equal(matchShortcut(ev('z', { ctrl: true, shift: true })), null); // redo
  assert.equal(matchShortcut(ev('d', { ctrl: true })), null);              // duplicate
});

test('ctrl combos (fixed)', () => {
  assert.equal(matchShortcut(ev('y', { ctrl: true })), 'redo');   // alias
  assert.equal(matchShortcut(ev('s', { ctrl: true })), 'save');
  assert.equal(matchShortcut(ev('o', { ctrl: true })), 'open');
  assert.equal(matchShortcut(ev('c', { ctrl: true })), 'copy');
  assert.equal(matchShortcut(ev('v', { ctrl: true })), 'paste');
  assert.equal(matchShortcut(ev('a', { ctrl: true })), null);
});

test('isEditableTarget', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV' }), false);
  assert.equal(isEditableTarget(null), false);
});

test('Z zooms to the selection', () => {
  assert.equal(matchShortcut({ key: 'z' }), 'zoom-selection');
});
test('Shift+Z fits the whole timeline', () => {
  assert.equal(matchShortcut({ key: 'Z', shiftKey: true }), 'zoom-fit');
});
test('Ctrl+Z is left to the remap layer (undo), not zoom', () => {
  assert.equal(matchShortcut({ key: 'z', ctrlKey: true }), null);
});
