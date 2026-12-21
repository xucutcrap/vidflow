import {interpolate} from 'remotion';

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'};
const smooth = { ...clamp, easing: value => value * value * (3 - 2 * value) };

// Shape-preserving cubic Hermite interpolation. Through-points keep their
// velocity. Reversals, holds and endpoints settle without overshooting.
function flowing(keys, t) {
  if (t <= keys[0][0]) return keys[0].slice(1);
  const j = keys.findIndex(k => k[0] >= t);
  if (j < 0) return keys.at(-1).slice(1);
  const a = keys[j-1], b = keys[j], dt = b[0]-a[0], u = (t-a[0])/dt;
  function slope(i, channel) {
    if (!i || i === keys.length-1) return 0;
    const l = keys[i-1], m = keys[i], r = keys[i+1];
    const h = m[0]-l[0], k = r[0]-m[0];
    const left = (m[channel]-l[channel])/h, right = (r[channel]-m[channel])/k;
    if (left*right <= 0) return 0;
    return 3*(h+k)/((h+2*k)/left + (2*h+k)/right);
  }
  return [1,2,3,4,5].map(c => a[c]+(b[c]-a[c])*u*u*(3-2*u) +
    dt*u*(1-u)*((1-u)*slope(j-1,c)-u*slope(j,c)));
}

export function layerPose(keys, progress, flow = false) {
  if (flow && keys.length > 2) return flowing(keys, progress);
  const times = keys.map(key => key[0]);
  return keys.length > 1
    ? [1, 2, 3, 4, 5].map(channel => interpolate(progress, times, keys.map(key => key[channel]), smooth))
    : keys[0]?.slice(1) ?? [0, 0, 1, 0, 1];
}
