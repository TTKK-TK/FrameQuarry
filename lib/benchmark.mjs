const million = 1_000_000;
export const defaultTolerance = 0.2;
const maximumPairs = 2_000_000;
// Convert the decimal representation to microseconds before subtraction. This
// makes comparisons at exact tolerance boundaries independent of float error.
function microseconds(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${field} must be a finite, non-negative number of seconds.`);
  }
  const [mantissa, power = '0'] = value.toString().split('e');
  const [whole, fractional = ''] = mantissa.split('.');
  const digits = BigInt(whole + fractional);
  const shift = 6 + Number(power) - fractional.length;
  let rounded;
  if (shift >= 0) {
    rounded = digits * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    rounded = (digits + divisor / 2n) / divisor;
  }
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${field} exceeds the supported timestamp range.`);
  return rounded;
}

function timeline(list, field) {
  if (!Array.isArray(list)) throw new TypeError(`${field} must be an array of cut times.`);
  return Array.from(list, (time, i) => microseconds(time, `${field}[${i}]`))
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

const seconds = value => Number(value) / million;
const emptyChain = { count: 0, error: 0n, previous: null };

function better(a, b) {
  if (a.count !== b.count) return a.count > b.count;
  if (a.error !== b.error) return a.error < b.error;
  if (!a.count) return false;
  if (a.prediction !== b.prediction) return a.prediction < b.prediction;
  return a.reference < b.reference;
}

// For time on a line, uncrossing any two pairs cannot increase total absolute
// error or violate the tolerance. Find the best increasing chain of pairs.
// The Fenwick tree gives the best chain ending before a prediction in O(log n).
function match(reference, predictions, tolerance) {
  const tree = new Array(predictions.length + 1).fill(emptyChain);
  let best = emptyChain;
  let first = 0;
  let afterLast = 0;
  let pairCount = 0;
  for (let i = 0; i < reference.length; i++) {
    const time = reference[i];
    while (first < predictions.length && predictions[first] < time - tolerance) first++;
    if (afterLast < first) afterLast = first;
    while (afterLast < predictions.length && predictions[afterLast] <= time + tolerance) afterLast++;
    pairCount += afterLast - first;
    if (pairCount > maximumPairs) {
      throw new RangeError('More than 2 million eligible pairs. Use a narrower tolerance or evaluate shorter clips individually.');
    }
    // Work backwards so candidates from this reference cannot extend each other.
    for (let j = afterLast - 1; j >= first; j--) {
      let previous = emptyChain;
      for (let k = j; k > 0; k -= k & -k) {
        if (better(tree[k], previous)) previous = tree[k];
      }
      const delta = predictions[j] - time;
      const distance = delta < 0n ? -delta : delta;
      const chain = { reference: i, prediction: j, distance, count: previous.count + 1,
        error: previous.error + distance, previous };
      for (let k = j + 1; k < tree.length; k += k & -k) {
        if (better(chain, tree[k])) tree[k] = chain;
      }
      if (better(chain, best)) best = chain;
    }
  }
  const pairs = [];
  for (let node = best; node.previous; node = node.previous) pairs.push(node);
  return pairs.reverse();
}

/** Maximize one-to-one matches, then minimize the sum of absolute timing errors. */
export function evaluateCuts(expected, predicted, { tolerance = defaultTolerance } = {}) {
  const limit = microseconds(tolerance, 'tolerance');
  const reference = timeline(expected, 'expected');
  const predictions = timeline(predicted, 'predicted');
  const pairs = match(reference, predictions, limit);
  const usedReference = new Set(pairs.map(pair => pair.reference));
  const usedPredictions = new Set(pairs.map(pair => pair.prediction));
  const errors = pairs.map(pair => pair.distance).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const middle = Math.floor(errors.length / 2);
  const lowerMiddle = Math.floor((errors.length - 1) / 2);
  // Preserve an exact half-microsecond median for an even number of matches.
  const median = errors.length ? Number(`${(errors[lowerMiddle] + errors[middle]) * 5n}e-7`) : null;
  return {
    toleranceSeconds: seconds(limit),
    expectedCount: reference.length,
    predictedCount: predictions.length,
    truePositives: pairs.length,
    falsePositives: predictions.length - pairs.length,
    falseNegatives: reference.length - pairs.length,
    medianAbsoluteErrorSeconds: median,
    maxAbsoluteErrorSeconds: errors.length ? seconds(errors.at(-1)) : null,
    matches: pairs.map(pair => ({ expected: seconds(reference[pair.reference]),
      predicted: seconds(predictions[pair.prediction]), absoluteErrorSeconds: seconds(pair.distance) })),
    missed: reference.filter((_, i) => !usedReference.has(i)).map(seconds),
    extra: predictions.filter((_, i) => !usedPredictions.has(i)).map(seconds),
  };
}
