# Samet

A lightweight, low-CPU video clip editor for Windows. Built for cutting clips out of long recordings, stitching them together and exporting quickly. Hardware acceleration (NVENC / QSV / AMF) is used automatically when available.

---

## Install (5 minutes)

**1. Download**

Grab `Samet-Setup-0.2.0.exe` from the [latest release](../../releases/latest). It is around 200 MB because ffmpeg ships inside it — nothing else to install.

**2. Get past the Windows warning**

When you run the installer, Windows shows a blue screen:

> **Windows protected your PC**
> Microsoft Defender SmartScreen prevented an unrecognised app from starting.

This does not mean the app contains a virus — it appears because the installer is not code-signed (a certificate costs money every year). To continue:

1. Click **More info**
2. Click the **Run anyway** button that appears

**3. Install**

Pick an install folder in the wizard, then Next → Install. A desktop shortcut is created.

---

## Requirements

| | |
|---|---|
| OS | Windows 10 / 11 (64-bit) |
| Disk | ~600 MB for the install, plus room for the videos you export |
| GPU | Not required. An NVIDIA / AMD / Intel GPU makes exporting much faster |

---

## Getting started

1. **Add a video** — drag the file onto the window, or add it from the media bin on the left.
2. **Drop it on the timeline** — the strip along the bottom.
3. **Cut** — press `C` for the blade tool and click where you want the cut, or move the playhead and press `B`.
4. **Trim** — grab a clip edge and drag it in or out.
5. **Export** — the export button in the top right. Pick resolution, quality and encoder, then start.

If a clip is too short to work with, select it and press **`Z`** — it zooms in until the clip fills the screen.

---

## Shortcuts

**Playback**

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `←` `→` | Step one frame back / forward |
| `Home` / `End` | Jump to start / end |

**Editing**

| Key | Action |
|---|---|
| `V` | Selection tool |
| `C` | Blade tool (cuts where you click) |
| `B` | Split at the playhead |
| `I` / `O` | Pull the selected clip's start / end to the playhead |
| `Shift+S` | Detach audio from video |
| `Ctrl+D` | Duplicate |
| `Delete` | Delete |
| `M` | Drop a marker |
| `S` | Toggle magnet snapping |
| `Esc` | Deselect |

**View**

| Key | Action |
|---|---|
| `Z` | Zoom to the selected clip |
| `Shift+Z` | Fit the whole timeline on screen |
| `+` / `-` | Zoom in / out |
| `Ctrl` + mouse wheel | Zoom around the cursor |
| Middle-mouse drag | Pan the timeline |

**File**

| Key | Action |
|---|---|
| `Ctrl+S` / `Ctrl+O` | Save / open project |
| `Ctrl+C` / `Ctrl+V` | Copy / paste |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |

Most shortcuts can be remapped under Settings → shortcut editor.

The interface itself is in Turkish.

---

## Troubleshooting

**"Exporting takes forever."**
If the source is AV1 or 120 fps, the bottleneck is decoding, not encoding. Dropping the frame rate to 60 in the export dialog makes a noticeable difference.

**"My antivirus warned me during install."**
Expected for unsigned installers. The full source is in this repository — you can build it yourself (see below).

**"The preview stutters."**
You may be zoomed very far into the timeline; press `Shift+Z` to fit it.

---

## Building from source

```
npm install
npm run fetch-ffmpeg   # downloads ffmpeg + ffprobe into resources/ffmpeg/
npm start              # run in development
npm run dist           # produces dist/Samet-Setup-0.2.0.exe
npm test               # run the test suite
```

Node.js 20 or newer is required.

---

## License

Samet is licensed under **GPL-3.0-or-later** (see `LICENSE`).

The installer bundles **FFmpeg** and **FFprobe** binaries from the [BtbN full GPL build](https://github.com/BtbN/FFmpeg-Builds), which are licensed under GPLv3. FFmpeg source is available at <https://ffmpeg.org/download.html>. The GPL license text is at <https://www.gnu.org/licenses/gpl-3.0.txt>.
