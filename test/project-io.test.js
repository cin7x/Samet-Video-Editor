import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serialize, deserialize } from '../src/model/project-io.js';

const project = {
  selectedClipId: 'x',
  outputRatio: '9:16',
  tracks: [
    { id: 't1', clips: [
      { id:'c1', sourcePath:'C:\\a.mp4', type:'video', name:'a.mp4', codec:'h264',
        width:1920, height:1080, fps:30, durationSec:10,
        inSec:1, outSec:8, startSec:0, volume:0.5, speed:2, muted:false, preMuteVolume:1,
        transform:null, thumbnailPath:'tmp.jpg', filmstrip:['f1','f2'] }
    ]},
    { id: 't2', clips: [
      { id:'c2', sourcePath:'C:\\pic.png', type:'image', name:'pic.png', codec:'image',
        width:800, height:600, fps:0, durationSec:5,
        inSec:0, outSec:5, startSec:3, volume:1, speed:1, muted:true, preMuteVolume:0.7,
        transform:{x:10,y:20,scale:0.5}, thumbnailPath:null, filmstrip:[] }
    ]}
  ]
};

test('round-trip preserves structure and key fields', () => {
  const restored = deserialize(serialize(project));
  assert.equal(restored.tracks.length, 2);
  const a = restored.tracks[0].clips[0];
  assert.equal(a.sourcePath, 'C:\\a.mp4');
  assert.equal(a.inSec, 1); assert.equal(a.outSec, 8); assert.equal(a.startSec, 0);
  assert.equal(a.volume, 0.5); assert.equal(a.speed, 2);
  const b = restored.tracks[1].clips[0];
  assert.equal(b.type, 'image'); assert.equal(b.startSec, 3); assert.equal(b.muted, true);
  assert.deepEqual(b.transform, { x:10, y:20, scale:0.5 });
  // volatile fields reset
  assert.equal(a.thumbnailPath, null);
  assert.deepEqual(a.filmstrip, []);
  // outputRatio round-trip
  assert.equal(restored.outputRatio, '9:16');
});

test('deserialize defaults outputRatio to 16:9 when absent', () => {
  const raw = { version: 2, tracks: [] };
  const restored = deserialize(JSON.stringify(raw));
  assert.equal(restored.outputRatio, '16:9');
});

test('deserialize rejects wrong/missing version', () => {
  assert.throws(() => deserialize(JSON.stringify({ version: 1, tracks: [] })));
  assert.throws(() => deserialize(JSON.stringify({ tracks: [] })));
});

test('round-trip preserves transitionIn when set', () => {
  const proj = {
    selectedClipId: null,
    outputRatio: '16:9',
    tracks: [{
      id: 't1',
      clips: [{
        id: 'c1', sourcePath: 'C:\\a.mp4', type: 'video', name: 'a.mp4',
        codec: 'h264', width: 1920, height: 1080, fps: 30, durationSec: 5,
        inSec: 0, outSec: 5, startSec: 0, volume: 1, speed: 1, muted: false,
        preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null,
        thumbnailPath: null, filmstrip: [],
        transitionIn: { type: 'fade', durationSec: 0.5 }
      }]
    }]
  };
  const restored = deserialize(serialize(proj));
  assert.deepEqual(restored.tracks[0].clips[0].transitionIn, { type: 'fade', durationSec: 0.5 });
});

test('round-trip transitionIn null by default (absent in old files)', () => {
  const raw = {
    version: 2,
    outputRatio: '16:9',
    tracks: [{
      clips: [{
        sourcePath: 'C:\\a.mp4', type: 'video', name: 'a.mp4',
        codec: 'h264', width: 1920, height: 1080, fps: 30, durationSec: 5,
        inSec: 0, outSec: 5, startSec: 0, volume: 1, speed: 1, muted: false,
        preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null
        // no transitionIn key — simulates old saved file
      }]
    }]
  };
  const restored = deserialize(JSON.stringify(raw));
  assert.equal(restored.tracks[0].clips[0].transitionIn, null);
});

test('round-trip preserves keyframes when set', () => {
  const proj = {
    selectedClipId: null,
    outputRatio: '16:9',
    tracks: [{
      id: 't1',
      clips: [{
        id: 'c1', sourcePath: 'C:\\a.mp4', type: 'video', name: 'a.mp4',
        codec: 'h264', width: 1920, height: 1080, fps: 30, durationSec: 5,
        inSec: 0, outSec: 5, startSec: 0, volume: 1, speed: 1, muted: false,
        preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null,
        thumbnailPath: null, filmstrip: [],
        transitionIn: null,
        keyframes: { x: [{ t: 0, v: 0 }, { t: 2, v: 0.5 }] }
      }]
    }]
  };
  const restored = deserialize(serialize(proj));
  assert.deepEqual(restored.tracks[0].clips[0].keyframes, { x: [{ t: 0, v: 0 }, { t: 2, v: 0.5 }] });
});

test('round-trip preserves text outline (toggle + colour + width)', () => {
  const proj = {
    selectedClipId: null,
    outputRatio: '16:9',
    tracks: [{
      id: 't1',
      clips: [{
        id: 'tx', sourcePath: '', type: 'text', name: 'Metin', text: 'hi',
        font: 'impact', bold: true, color: '#ffffff',
        outline: true, outlineColor: '#ff0000', outlineWidth: 0.12,
        fontFrac: 0.1, cx: 0.5, cy: 0.5,
        inSec: 0, outSec: 3, startSec: 0, volume: 1, speed: 1, muted: false,
        preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null,
        thumbnailPath: null, filmstrip: [], transitionIn: null, keyframes: {},
      }],
    }],
  };
  const c = deserialize(serialize(proj)).tracks[0].clips[0];
  assert.equal(c.outline, true);
  assert.equal(c.outlineColor, '#ff0000');
  assert.equal(c.outlineWidth, 0.12);
});

test('outline defaults for old files without the fields (outline OFF, black, 0.05)', () => {
  const raw = {
    version: 2, outputRatio: '16:9',
    tracks: [{ clips: [{
      sourcePath: '', type: 'text', name: 'Metin', text: 'hi', font: 'impact', bold: true,
      color: '#ffffff', fontFrac: 0.1, cx: 0.5, cy: 0.5,
      inSec: 0, outSec: 3, startSec: 0, volume: 1, speed: 1, muted: false,
      preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null,
    }] }],
  };
  const c = deserialize(JSON.stringify(raw)).tracks[0].clips[0];
  assert.equal(c.outline, false);
  assert.equal(c.outlineColor, '#000000');
  assert.equal(c.outlineWidth, 0.05);
});

test('round-trip keyframes defaults to {} when absent', () => {
  const raw = {
    version: 2,
    outputRatio: '16:9',
    tracks: [{
      clips: [{
        sourcePath: 'C:\\a.mp4', type: 'video', name: 'a.mp4',
        codec: 'h264', width: 1920, height: 1080, fps: 30, durationSec: 5,
        inSec: 0, outSec: 5, startSec: 0, volume: 1, speed: 1, muted: false,
        preMuteVolume: 1, transform: null, fitMode: 'fit', crop: null
        // no keyframes key — simulates old saved file
      }]
    }]
  };
  const restored = deserialize(JSON.stringify(raw));
  assert.deepEqual(restored.tracks[0].clips[0].keyframes, {});
});

// ---------------------------------------------------------------------------
// Relative source paths
//
// Saving is unchanged: it still writes absolute paths, byte for byte as before. Only
// READING understands a relative one, resolved against the .samet file's own folder.
// That is what lets a packaged project — media beside the project file — open anywhere,
// without touching the format every existing project is written in.
// ---------------------------------------------------------------------------

function oneClipProject(sourcePath) {
  return {
    outputRatio: '16:9',
    tracks: [{ id: 't1', clips: [{
      id: 'c1', sourcePath, type: 'video', name: 'a.mp4', codec: 'h264',
      width: 1920, height: 1080, fps: 30, durationSec: 10,
      inSec: 0, outSec: 5, startSec: 0, volume: 1, speed: 1, muted: false, preMuteVolume: 1,
      fadeIn: 0, fadeOut: 0, brightness: 100, contrast: 100, saturation: 100, temp: 0, opacity: 100,
      transform: null, fitMode: 'fit', crop: null, keyframes: {},
    }] }],
  };
}

/** Round-trip one source path through save + open from C:\Projeler\Montaj. */
const src = (p) => deserialize(serialize(oneClipProject(p)), { baseDir: 'C:\\Projeler\\Montaj' })
  .tracks[0].clips[0].sourcePath;

test('a relative source resolves against the project folder', () => {
  assert.equal(src('medya\\seg-001.mp4'), 'C:\\Projeler\\Montaj\\medya\\seg-001.mp4');
  assert.equal(src('medya/seg-001.mp4'), 'C:\\Projeler\\Montaj\\medya\\seg-001.mp4');
});

test('an absolute Windows source is left exactly as written', () => {
  assert.equal(src('D:\\Kayitlar\\repo.mp4'), 'D:\\Kayitlar\\repo.mp4');
  assert.equal(src('D:/Kayitlar/repo.mp4'), 'D:/Kayitlar/repo.mp4');
});

test('a UNC source is absolute, not relative', () => {
  assert.equal(src('\\\\sunucu\\pay\\repo.mp4'), '\\\\sunucu\\pay\\repo.mp4');
});

test('a POSIX absolute source is left alone', () => {
  assert.equal(src('/home/y/repo.mp4'), '/home/y/repo.mp4');
});

test('without a baseDir a relative source is left untouched', () => {
  const p = deserialize(serialize(oneClipProject('medya\\a.mp4')));
  assert.equal(p.tracks[0].clips[0].sourcePath, 'medya\\a.mp4');
});

test('a POSIX project folder joins with forward slashes', () => {
  const json = serialize(oneClipProject('medya/a.mp4'));
  const p = deserialize(json, { baseDir: '/home/y/Montaj' });
  assert.equal(p.tracks[0].clips[0].sourcePath, '/home/y/Montaj/medya/a.mp4');
});

test('a trailing separator on the project folder does not double up', () => {
  const json = serialize(oneClipProject('medya/a.mp4'));
  const p = deserialize(json, { baseDir: 'C:\\Projeler\\Montaj\\' });
  assert.equal(p.tracks[0].clips[0].sourcePath, 'C:\\Projeler\\Montaj\\medya\\a.mp4');
});

test('serialize is unchanged when no mapPath is given', () => {
  const json = serialize(oneClipProject('C:\\Kayitlar\\a.mp4'));
  assert.match(json, /"sourcePath": "C:\\\\Kayitlar\\\\a\.mp4"/);
});

test('mapPath rewrites sources on the way out, and only those', () => {
  const before = serialize(oneClipProject('C:\\Kayitlar\\a.mp4'));
  const after = serialize(oneClipProject('C:\\Kayitlar\\a.mp4'), {
    mapPath: (p) => 'medya/' + p.split(/[\\/]/).pop(),
  });
  assert.match(after, /"sourcePath": "medya\/a\.mp4"/);
  // Everything else must survive the rewrite untouched.
  const strip = (s) => s.replace(/"sourcePath": "[^"]*"/g, '');
  assert.equal(strip(after), strip(before));
});

test('mapPath is not called for a clip that has no source', () => {
  const proj = oneClipProject('C:\\a.mp4');
  proj.tracks[0].clips.push({
    id: 'c2', type: 'text', text: 'merhaba', sourcePath: null,
    inSec: 0, outSec: 3, startSec: 5, keyframes: {},
  });
  const calls = [];
  serialize(proj, { mapPath: (p) => { calls.push(p); return p; } });
  assert.deepEqual(calls, ['C:\\a.mp4']);
});
