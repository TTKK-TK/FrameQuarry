# Measure cut timing

The benchmark compares an annotated list of hard cuts with the JSON report
from the [offline analyzer](CLI.md). Both files must refer to the same clip and
use **seconds from the first picture**. Supply interior cuts only; omit the
start and end of the clip. Each file can contain a bare array or an object
with a `cuts` array.

```sh
node tools/analyze.mjs assets/demo.webm --sample-rate 5 > prediction-5.json
node tools/analyze.mjs assets/demo.webm --sample-rate 10 > prediction-10.json
node tools/benchmark.mjs assets/demo.json prediction-5.json --tolerance 0.2
node tools/benchmark.mjs assets/demo.json prediction-10.json --tolerance 0.2
```

Running the analyzer requires FFmpeg and FFprobe. The benchmark only needs
Node.js 20+. It reads the two files and prints JSON to stdout. Choose unused
names for the analyzer reports because shell redirection can overwrite files.

## Results for Four Horizons

The bundled 312-frame, 24 fps fixture lasts 13 seconds. In
[`make-demo.py`](../tools/make-demo.py), frames 72, 156 and 228 start new
shots, so its known cuts are **3.0, 6.5 and 9.5 seconds**. The generator also
writes [the reference JSON](../assets/demo.json). The predictions below came
from decoding [the actual WebM](../assets/demo.webm) with threshold 0.25
and minimum shot length 0.6 seconds.

| Sampling | Reported cuts (s) | Allowed error (s) | TP | FP | FN | Median error (s) | Max error (s) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 Hz | 3.0, 6.6, 9.6 | 0.20 | 3 | 0 | 0 | 0.10 | 0.10 |
| 5 Hz | 3.0, 6.6, 9.6 | 0.05 | 1 | 2 | 2 | 0.00 | 0.00 |
| 10 Hz | 3.0, 6.5, 9.5 | 0.20 | 3 | 0 | 0 | 0.00 | 0.00 |
| 10 Hz | 3.0, 6.5, 9.5 | 0.05 | 3 | 0 | 0 | 0.00 | 0.00 |

At 5 Hz there is no sample at 6.5 or 9.5 seconds. With a 0.05-second
tolerance, both boundaries are missed and both late predictions count as
false positives. The last two columns describe only the remaining matched
pair; read them together with the event counts. This experiment checks the
sampling grid on three deliberately placed cuts in one generated clip.
Dissolves, camera flashes, and performance on independently labeled live
footage need separate examples.

## Matching and output

- **True positives (TP)** count matched pairs within the inclusive
  tolerance. Each prediction and each reference can appear in one pair.
  Repeated predictions remain distinct and can produce false positives.
- **False positives (FP)** are unpaired predictions. **False negatives
  (FN)** are unpaired references. The report lists both sets as well as every
  selected pair and its absolute error.
- In overlapping windows the evaluator first maximizes the number of
  matches, then minimizes their total absolute timing error. Cuts are sorted
  chronologically and matched in order. It stops with an error if a comparison
  yields over two million eligible pairs.
- Input numbers are rounded to the nearest microsecond, with halves rounded
  upward, before testing tolerance. Median and maximum are computed over
  matched pairs. An even-sized set can have a median halfway between two
  microseconds. Both timing statistics are `null` if no pairs match.

To check another clip, annotate its cut times separately from the detector,
then pass that reference as the first file and the predicted report as the
second.
