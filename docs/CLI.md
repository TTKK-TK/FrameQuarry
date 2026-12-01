# Analyze a local video

FrameQuarry also runs from a terminal. Install Node.js 20+ and put FFmpeg and
FFprobe on your PATH. The CLI reads a local video and prints its result to
standard output. It uses the same signature, cut detector and exporters as the
browser workbench.

```sh
node tools/analyze.mjs assets/demo.webm
node tools/analyze.mjs footage.mp4 --format csv > shots.csv
node tools/analyze.mjs footage.mp4 --format edl --fps 25 > timeline.edl
node tools/analyze.mjs footage.mp4 --format otio --fps 30000/1001 > timeline.otio
```

Put the OTIO file beside the video so an editor can resolve its relative media
reference. Use a new output filename when redirecting: the shell handles `>`
and can overwrite an existing file. Diagnostics appear on standard error, and
failures return exit code 1.

| Option | Default | Meaning |
| --- | --- | --- |
| `--format` | `json` | JSON report, CSV shot list, SRT shot markers, CMX 3600 EDL, or OpenTimelineIO JSON. |
| `--sample-rate` | `5` | Samples per video second, from 0.01 to 60. More samples improve timestamp resolution and take longer to process. |
| `--threshold` | `0.25` | Minimum signature change, from 0 to 1. Raise it to keep only larger visual transitions. |
| `--min-shot` | `0.6` | Minimum shot length in seconds. |
| `--fps` | `24` | Timebase for EDL or OTIO. EDL accepts integers 1–99 and uses non-drop timecode. OTIO also accepts fractional rates. |

For a filename beginning with a dash, put it after `--`, for example
`node tools/analyze.mjs -- -rushes.webm`. An ordinary filename containing
spaces should be quoted in your shell.

## How to read a result

At 5 samples per second, the included 13-second demo reports cuts at
**3.0, 6.6 and 9.6 seconds**. The generated footage actually cuts at **3.0,
6.5 and 9.5 seconds**. The 0.1-second difference is expected: the detector
reports the first sampled picture of the new shot. Try `--sample-rate 10`
to put all three boundaries directly on the sampling grid.

The first non-cover video stream is decoded to small RGBA frames. Only the
current raw frame and compact signatures are kept. A run accepts up to 150,000
sampled frames (8 hours 20 minutes at the default rate). For a longer clip use
a lower sampling rate or analyze it in sections. The output uses video-stream
duration where available, with container duration as a fallback. The detector
targets hard cuts; gradual dissolves and brief insert shots can be missed.

To use binaries outside PATH, set `FFMPEG_BIN` and `FFPROBE_BIN` to their
full executable paths. For example, in PowerShell:

```powershell
$env:FFMPEG_BIN = 'C:\tools\ffmpeg\bin\ffmpeg.exe'
$env:FFPROBE_BIN = 'C:\tools\ffmpeg\bin\ffprobe.exe'
node tools/analyze.mjs assets/demo.webm --format srt
```
