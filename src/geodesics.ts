/**
 * Light paths around a non-rotating black hole, solved once and stored as a table.
 *
 * Units: the event horizon sits at r = 1. A light ray stays in one plane, and in that plane
 * its shape depends only on the impact parameter b. With u = 1/r and ψ the angle swept since
 * infinity, the exact path obeys u'' = 1.5u² − u. So every ray there is, for a camera at any
 * distance, is a row in a (b, ψ) → u table, and the shader reads curved paths instead of
 * integrating them. A camera simply joins each path part-way: see cameraStart.
 */
export const CRITICAL_B = Math.sqrt(27) / 2;
/** Angle covered by the table: enough for two passes through the disk from any distance. */
export const PHI_MAX = 10;
/** Widest path in the table. Covers a camera up to about 13 horizon radii away. */
export const B_MAX = 14;

export type GeodesicTable = {
  width: number;
  height: number;
  /** 1/r, indexed [ψ][b]. Values ≥ 1 are inside the horizon, values ≤ 0 have escaped. */
  path: Float32Array;
  /** Angle at which the ray gets back out to infinity, or −1 when the hole captures it. */
  escape: Float32Array;
};

/** Rows crowd around the critical impact parameter, where the path changes fastest. */
function impactParameter(x: number) {
  const s = x * 2 - 1;
  return s < 0 ? CRITICAL_B * (1 + s * s * s) : CRITICAL_B + (B_MAX - CRITICAL_B) * s * s * s;
}

export function solveGeodesics(width = 512, height = 512): GeodesicTable {
  const path = new Float32Array(width * height);
  const escape = new Float32Array(width);
  const substeps = 2;
  const h = PHI_MAX / (height - 1) / substeps;
  const accel = (u: number) => u * (1.5 * u - 1);

  for (let x = 0; x < width; x++) {
    let u = 0;
    let v = 1 / Math.max(impactParameter(x / (width - 1)), 1e-3);
    let end = -1;
    let done = false;
    for (let y = 1; y < height; y++) {
      for (let i = 0; i < substeps && !done; i++) {
        const k1 = accel(u);
        const u2 = u + v * h / 2, v2 = v + k1 * h / 2, k2 = accel(u2);
        const u3 = u + v2 * h / 2, v3 = v + k2 * h / 2, k3 = accel(u3);
        const u4 = u + v3 * h, v4 = v + k3 * h, k4 = accel(u4);
        const next = u + (v + 2 * v2 + 2 * v3 + v4) * h / 6;
        v += (k1 + 2 * k2 + 2 * k3 + k4) * h / 6;
        if (end < 0 && next <= 0) end = ((y - 1) * substeps + i + u / (u - next)) * h;
        u = next;
        // Past the horizon or well past infinity nothing is visible: hold the value.
        if (u > 2 || u < -1) done = true;
      }
      path[y * width + x] = Math.min(Math.max(u, -1), 2);
    }
    escape[x] = end;
  }
  return { width, height, path, escape };
}

/** For every path, the angle ψ at which a camera at this radius sits on it, still inbound. */
export function cameraStart({ width, height, path }: GeodesicTable, radius: number, out: Float32Array) {
  const u = 1 / radius;
  const step = PHI_MAX / (height - 1);
  for (let x = 0; x < width; x++) {
    let before = 0, y = 1;
    for (; y < height; y++) {
      const now = path[y * width + x];
      if (now >= u) break;
      if (now < before) break; // Too wide to come this close: use the closest point.
      before = now;
    }
    const now = path[Math.min(y, height - 1) * width + x];
    out[x] = (y - 1 + (now > before ? Math.min((u - before) / (now - before), 1) : 0)) * step;
  }
  return out;
}

/**
 * Follows the light under a point on screen back to the disk, so the pointer can touch the gas.
 * right and up are in CSS pixels from the centre of the hole. Returns the angle and the log
 * radius of the gas seen there, or undefined over empty sky and the shadow.
 */
export function touchDisk(
  { width, height, path }: GeodesicTable,
  starts: Float32Array,
  view: { radius: number; focal: number; camera: number[]; right: number[]; up: number[] },
  right: number,
  up: number,
  inner: number,
  outer: number,
) {
  const { camera, radius, focal } = view;
  const ray = camera.map((c, i) => view.right[i] * right + view.up[i] * up - c * focal);
  const length = Math.hypot(...ray);
  const along = -ray.reduce((sum, v, i) => sum + v * camera[i], 0) / length;
  const side = ray.map((v, i) => v / length + camera[i] * along);
  const sin = Math.hypot(...side);
  if (sin < 1e-4) return;
  const e2 = side.map((v) => v / sin);
  const b = Math.min(radius * sin / Math.sqrt(1 - 1 / radius), B_MAX);
  const s = b < CRITICAL_B ? -Math.cbrt(1 - b / CRITICAL_B) : Math.cbrt((b - CRITICAL_B) / (B_MAX - CRITICAL_B));
  const column = Math.min((s + 1) / 2 * (width - 1), width - 1.001);
  const x = Math.floor(column), fx = column - x;
  const start = starts[x] * (1 - fx) + starts[x + 1] * fx;

  // First where the light crosses the disk directly, then the image bent round from below.
  for (let k = 0; k < 2; k++) {
    const phi = Math.atan2(camera[2], -e2[2]) + Math.PI * k;
    const row = (phi + start) / PHI_MAX * (height - 1);
    const y = Math.floor(row), fy = row - y;
    if (y >= height - 1) return;
    const at = (i: number, j: number) => path[j * width + i];
    const u = (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) + (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy;
    if (u >= 1 || u <= 0) return;
    const r = 1 / u;
    if (r < inner || r > outer) continue;
    const p = [0, 1, 2].map((i) => r * (Math.cos(phi) * camera[i] + Math.sin(phi) * e2[i]));
    const distance = Math.hypot(...p.map((v, i) => v - camera[i] * radius));
    return { angle: Math.atan2(p[1], p[0]), log: Math.log(r), distance, r };
  }
}
