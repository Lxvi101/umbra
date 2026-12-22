/** Where the camera is and how the picture is composed, for every screen shape. */
export type ViewInput = {
  width: number;
  height: number;
  time: number;
  /** 0 at the top of the page, 1 once the canvas has scrolled away. */
  scroll: number;
};
export type View = {
  x: number;
  y: number;
  /** Distance to the hole, in horizon radii. */
  radius: number;
  /** The brightest point: where the gas races towards the camera. */
  light: number[];
  focal: number;
  camera: number[];
  right: number[];
  up: number[];
  exposure: number;
  shade: number[];
  shadeGain: number;
  /** 0…1: how far the core has flared up. */
  surge: number;
  /** The opening. How far round the hole the first ring of light has run, 0…1 and beyond. */
  kindle: number;
  /** How far out from the hole the light has travelled across the disk, in horizon radii. */
  front: number;
  /** Light in the air between here and there, 0…1. */
  power: number;
  /** 1 while the opening plays, 0 afterwards. */
  opening: number;
  /** The small world: x, y and radius. */
  world: number[];
};

const mix = (a: number, b: number, t: number) => a + (b - a) * Math.min(Math.max(t, 0), 1);
/** Where the approach ends. Close enough that the disk runs underneath the camera. */
const RADIUS = 7.2;
/** Tangent of the shadow's apparent radius, seen from r. */
const shadowAt = (r: number) => Math.tan(Math.asin((Math.sqrt(27) / 2) * Math.sqrt(1 - 1 / r) / r));

/**
 * The opening, "first light". Darkness; a ring of light runs round the hole; the core fires, and
 * the light travels outwards over the clouds while the camera dives in. Text on top of it can be
 * timed to these moments.
 */
const RING = 0.3, FIRE = 1.7;
/** From then on nothing of the opening is left. */
export const SETTLED = 8;
const smooth = (t: number) => { const x = Math.min(Math.max(t, 0), 1); return x * x * x * (x * (x * 6 - 15) + 10); };

/**
 * The core flares up when it fires, and then again every twenty seconds or so, never quite
 * evenly. Little happens in between, so there is something to wait for.
 */
const surgeAt = (t: number) => {
  const first = Math.exp(-(((t - FIRE - 1.35) / 1.15) ** 2));
  const wave = 0.5 + 0.5 * Math.cos((t - 17) * 0.31 + Math.sin(t * 0.07) * 0.9);
  return Math.min(first + (t > SETTLED ? wave ** 9 : 0), 1);
};

/** Up to this width the hole sits low in the frame, which leaves the top free for text. */
const PHONE = 720;

/** Change this function to compose your own shot. */
export function frame({ width, height, time, scroll }: ViewInput): View {
  const phone = width <= PHONE;
  // 0 for a portrait tablet, 1 for a desktop window.
  const wide = mix(0, 1, (width / height - 0.7) / 0.8);
  // Size of the shadow once the approach is over. It is meant to outgrow the frame.
  const shadow = phone
    ? width * 0.46
    : Math.min(height * 0.38, width * mix(0.33, 0.25, wide));

  // What is left of the opening flight, from high above and far out down to the cloud tops. It
  // moves like a heavy thing on a spring: sets off without a push and never quite stops.
  const glide = Math.max(time, 0) * 1.12;
  const flight = (1 + glide + glide * glide / 2) * Math.exp(-glide);
  // The camera really flies in, so near gas slides past far gas. Scrolling dives further.
  const radius = RADIUS + 1.7 * Math.exp(-time / 11) + 3.7 * flight - scroll * 1.3;
  const incline = 0.150 + 0.17 * flight + Math.sin(time * 0.043) * 0.006 + scroll * 0.05;
  const turn = Math.sin(time * 0.031) * 0.02;
  const roll = (phone ? 0.24 : 0.17) + 0.20 * flight + Math.sin(time * 0.037) * 0.006;

  const ci = Math.cos(incline), si = Math.sin(incline), ct = Math.cos(turn), st = Math.sin(turn);
  const camera = [ci * ct, ci * st, si];
  const across = [-st, ct, 0];
  const above = [-si * ct, -si * st, ci];
  const cr = Math.cos(roll), sr = Math.sin(roll);
  // Short phones: text takes more of the screen, so the hole moves down.
  const phoneY = height < 700 ? 0.82 : 0.735;
  const x = width * mix(phone ? 0.60 : 0.71, 0.52, flight);
  const y = height * mix(phone ? phoneY : mix(0.36, 0.43, wide), phone ? 0.62 : 0.42, flight);
  const focal = shadow / shadowAt(RADIUS);
  const reach = focal * shadowAt(radius) * 1.28;
  const near = RADIUS / radius;
  return {
    x,
    y,
    radius,
    light: [x - reach * cr, y - reach * sr],
    focal,
    camera,
    right: across.map((v, i) => v * cr + above[i] * sr),
    up: above.map((v, i) => v * cr - across[i] * sr),
    kindle: smooth((time - RING) / 2.1) * 1.5 - 0.08,
    front: time < FIRE ? 0 : 2 + 32 * ((time - FIRE) / 3.1) ** 2,
    power: smooth((time - FIRE) / 3),
    opening: 1 - smooth((time - 4.5) / 2),
    surge: surgeAt(time),
    // Like an eye, the exposure closes a moment after the light hits it.
    exposure: 1 - 0.40 * surgeAt(time - 0.5),
    shade: phone ? [0.3, 0.75, 0.9, 0.3] : [0.29, 0.25, 0.50, 0.29],
    // The gas brightens behind the text as the camera dives, so shade it more.
    shadeGain: 0.76 + scroll * 0.18,
    world: [
      x - shadow * 2.05 * near + time * 0.10,
      y - shadow * 0.74 * near + time * 0.03,
      Math.max(shadow * 0.027, 5) * near,
    ],
  };
}
