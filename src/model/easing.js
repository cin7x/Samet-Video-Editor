// src/model/easing.js — shared keyframe interpolation math (ESM, no deps).
// ONE math spec, two forms: easeFraction (numeric) and easeExpr (ffmpeg string).

// Numeric easing of a normalized fraction f in [0,1]. Unknown/missing → linear.
export function easeFraction(mode, f) {
  switch (mode) {
    case 'easeIn': return f * f;
    case 'easeOut': return 1 - (1 - f) * (1 - f);
    case 'easeInOut': return f < 0.5 ? 2 * f * f : 1 - 2 * (1 - f) * (1 - f);
    case 'smoothstep': return f * f * (3 - 2 * f);
    case 'linear':
    default: return f;
  }
}

// ffmpeg-expression easing. `f` is a string sub-expression for the fraction in [0,1].
// easeInOut uses ffmpeg's lt(a,b) (1 if a<b else 0) to branch, matching the numeric f<0.5.
export function easeExpr(mode, f) {
  const F = `(${f})`;
  switch (mode) {
    case 'easeIn': return `(${F}*${F})`;
    case 'easeOut': return `(1-(1-${F})*(1-${F}))`;
    case 'easeInOut':
      return `(lt(${F},0.5)*(2*${F}*${F})+(1-lt(${F},0.5))*(1-2*(1-${F})*(1-${F})))`;
    case 'smoothstep': return `(${F}*${F}*(3-2*${F}))`;
    case 'linear':
    default: return F;
  }
}

// Local eased keyframe interpolation (same math as keyframes.js interpolate, but
// self-contained here to avoid an easing.js <-> keyframes.js import cycle).
function interpEased(kfs, t) {
  if (!kfs || !kfs.length) return null;
  if (t <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 1; i < kfs.length; i++) {
    if (t <= kfs[i].t) {
      const a = kfs[i - 1], b = kfs[i];
      const f = (t - a.t) / ((b.t - a.t) || 1);
      return a.v + (b.v - a.v) * easeFraction(b.ease, f);
    }
  }
  return last.v;
}

// Sample the eased speed curve into constant-speed steps of dtOut (output seconds).
// Returns cumulative SOURCE offset at each output boundary. Speed clamped >= 0.05.
export function sampleSpeedMap(speedKfs, outDurSec, dtOut = 0.03) {
  const points = [{ tOut: 0, tSrcOffset: 0 }];
  let tOut = 0, srcOff = 0;
  while (tOut < outDurSec - 1e-9) {
    const step = Math.min(dtOut, outDurSec - tOut);
    const mid = tOut + step / 2;
    const sp = Math.max(0.05, interpEased(speedKfs, mid) ?? 1);
    srcOff += step * sp;
    tOut += step;
    points.push({ tOut, tSrcOffset: srcOff });
  }
  return { points, totalSrcOffset: srcOff };
}

// Collapse collinear interior points of the (tOut,tSrcOffset) polyline. Constant-speed
// spans are straight lines, so a long flat clip (or the flat tail around a short ramp)
// reduces to its endpoints — keeping the emitted setpts expression bounded instead of one
// nested if() per 30ms step (which overran the OS command-line limit on long clips and
// fan-out a multi-MB filter arg). Eased (curved) spans deviate from the chord by > tol so
// their fidelity is preserved.
function simplifyTimemap(p, tol = 1e-4) {
  if (p.length <= 2) return p;
  const out = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const a = out[out.length - 1], b = p[i], c = p[i + 1];
    const dt = c.tOut - a.tOut;
    const onLine = dt > 1e-12 &&
      Math.abs(b.tSrcOffset - (a.tSrcOffset + (c.tSrcOffset - a.tSrcOffset) * (b.tOut - a.tOut) / dt)) <= tol;
    if (!onLine) out.push(b);
  }
  out.push(p[p.length - 1]);
  return out;
}

// SOURCE seconds consumed over the first `outLocalSec` of OUTPUT, for a speed-keyframed
// clip. The exact output→source mapping split/resize need to keep a ramped clip's source
// window aligned with the shared time-map (preview seek + export setpts both use it).
export function srcOffsetForOutput(speedKfs, outLocalSec) {
  if (!(outLocalSec > 0)) return 0;
  return sampleSpeedMap(speedKfs, outLocalSec).totalSrcOffset;
}

// Source offset (seconds into the clip's in/out window) at output-local time lt.
export function srcTimeAt(map, lt) {
  const p = map.points;
  if (lt <= 0) return 0;
  if (lt >= p[p.length - 1].tOut) return p[p.length - 1].tSrcOffset;
  for (let i = 1; i < p.length; i++) {
    if (lt <= p[i].tOut) {
      const a = p[i - 1], b = p[i];
      const f = (lt - a.tOut) / ((b.tOut - a.tOut) || 1);
      return a.tSrcOffset + (b.tSrcOffset - a.tSrcOffset) * f;
    }
  }
  return p[p.length - 1].tSrcOffset;
}

// Source-driven speed time-map. Speed is f(OUTPUT-local time). Walk output time in dtOut
// steps, accumulating SOURCE time via eased speed, until srcDurSec source-seconds are consumed.
// Returns { points:[{tOut,tSrcOffset}], outDur } — the SINGLE map preview & export both use,
// so the clip's output duration, the preview seek, and the export setpts cannot diverge.
export function buildSpeedTimemap(speedKfs, srcDurSec, dtOut = 0.03) {
  const points = [{ tOut: 0, tSrcOffset: 0 }];
  let tOut = 0, srcOff = 0;
  const cap = srcDurSec / 0.05 + 1;                 // output can't exceed srcDur/minSpeed
  while (srcOff < srcDurSec - 1e-9 && tOut < cap) {
    const sp = Math.max(0.05, interpEased(speedKfs, tOut + dtOut / 2) ?? 1);
    const remaining = srcDurSec - srcOff;
    if (dtOut * sp >= remaining) {                  // final partial step: consume exactly srcDur
      tOut += remaining / sp; srcOff = srcDurSec;
      points.push({ tOut, tSrcOffset: srcOff });
      break;
    }
    srcOff += dtOut * sp; tOut += dtOut;
    points.push({ tOut, tSrcOffset: srcOff });
  }
  return { points: simplifyTimemap(points), outDur: tOut };
}
