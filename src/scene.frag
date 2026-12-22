#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
// Compiled four times:
//   HAZE_PASS     only the haze, at a fraction of the size, because it is that soft
//   CLOUD_PASS    only the clouds, one ray for every four pixels, moved a little each frame
//   RESOLVE_PASS  collects those rays over time into a full-size picture of the clouds
//   (none)        everything else, reading the results of the others
//
// The black hole. Each pixel finds the plane its light travelled in, reads the exact curved
// path from uPath, and adds up the glowing gas where that path passes through the disk.
// Distances are in horizon radii; the disk lies in the z = 0 plane.
uniform sampler2D uPath;    // (b, ψ) → 1/r, with ψ counted from infinity
uniform sampler2D uEscape;  // b → ψ where the ray is back at infinity
uniform sampler2D uStart;   // b → ψ where the camera sits
uniform sampler2D uGas;
uniform sampler2D uRelief;  // height and shadow of the cloud tops, see relief.frag
uniform sampler3D uPuffs;   // billows, see puffs.frag
uniform sampler2D uFlow;    // the pointer's disturbance, see flow.frag
uniform vec2 uRange;        // log radius at the edges of uFlow
uniform vec4 uBody;         // the pointer as a body in the stream: angle, log radius, size, presence
uniform vec2 uCenter;       // where the hole sits, in pixels
uniform float uFocal;       // focal length in pixels
uniform vec3 uCam;          // unit vector from the hole to the camera
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uCamR;
uniform float uBMax;
uniform float uTime;
uniform float uOrbit;       // orbital speed at r = 1, in radians per second
uniform float uGasGain;
uniform float uBlaze;       // extra light from the core while it surges
uniform float uWind;        // strength of the wind, 0–1
uniform float uKindle;      // the opening: how far the first ring of light has run, 0–1
uniform float uFront;       // and how far out the light of the core has travelled
uniform float uSpark;
uniform float uTrail;       // keeps sparks the same length on screen at any resolution
uniform float uHaze;
uniform sampler2D uMist;    // the haze, from the small pass
uniform vec2 uSize;
uniform sampler2D uClouds;  // light and transparency of the clouds
uniform vec2 uOffset;       // where inside its pixel each cloud ray goes this frame, 0–1
uniform float uFrame;
uniform int uMargin;        // the clouds are drawn this many pixels wider than the picture
uniform float uRatio;       // full-size pixels per cloud ray
// For RESOLVE_PASS: the rays of this frame, the picture so far, and the camera it was seen by.
uniform sampler2D uTrace;
uniform sampler2D uStartOld;
uniform vec2 uCenterOld;
uniform float uFocalOld;
uniform vec3 uCamOld;
uniform vec3 uRightOld;
uniform vec3 uUpOld;
uniform float uCamROld;
uniform float uDt;
uniform float uBlend;       // share of the new frame; 1 forgets the past
uniform vec3 uWorld;        // the small world: centre and radius in pixels
uniform vec2 uLight;        // the brightest point, in pixels
out vec4 outColor;

const float PI = 3.14159265;
const float B_CRIT = 2.59807621;
const float PHI_MAX = 10.0;
const float R_IN = 2.35;
const float R_OUT = 24.0;
const float THICK = 0.020;  // scale height of the disk as a slope
const float TEX_R = 0.52;   // texture repeats per e-fold of radius
const float CYCLE = 60.0;   // seconds before a sheared copy of the gas is swapped out
const float LAYER = 0.85;    // height of the outer sheets, in scale heights
const float DEPTH = 9.0;     // how opaque the disk is
#ifndef STEPS
#define STEPS 8
#endif

float column(float b) {
  float x = b < B_CRIT
    ? 0.5 - 0.5 * pow(max(1.0 - b / B_CRIT, 0.0), 1.0 / 3.0)
    : 0.5 + 0.5 * pow((b - B_CRIT) / (uBMax - B_CRIT), 1.0 / 3.0);
  float w = float(textureSize(uPath, 0).x);
  return (x * (w - 1.0) + 0.5) / w;
}
float gStart;  // ψ of the camera on this pixel's path
float pathU(float col, float phi) {
  float h = float(textureSize(uPath, 0).y);
  return textureLod(uPath, vec2(col, ((phi + gStart) / PHI_MAX * (h - 1.0) + 0.5) / h), 0.0).r;
}
// Filtered by hand with a smooth kernel: star positions show any kink in these curves.
float curve(sampler2D tex, float col) {
  float w = float(textureSize(tex, 0).x);
  float t = col * w - 0.5;
  int i = int(floor(t));
  float f = t - float(i);
  int m = int(w) - 1;
  float a = texelFetch(tex, ivec2(clamp(i - 1, 0, m), 0), 0).r;
  float b = texelFetch(tex, ivec2(clamp(i, 0, m), 0), 0).r;
  float c = texelFetch(tex, ivec2(clamp(i + 1, 0, m), 0), 0).r;
  float d = texelFetch(tex, ivec2(clamp(i + 2, 0, m), 0), 0).r;
  if (c < 0.0) return -1.0;
  if (a < 0.0 || b < 0.0) return b < 0.0 ? c : mix(b, c, f);
  return b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)));
}

// Colour of a black body, normalised so only the hue changes. Fitted to the Planck curve.
vec3 blackbody(float kelvin) {
  float t = clamp(kelvin, 1200.0, 40000.0) / 100.0;
  vec3 c = t <= 66.0
    ? vec3(1.0, 0.3900816 * log(t) - 0.6318414, t <= 19.0 ? 0.0 : 0.5432068 * log(t - 10.0) - 1.1962540)
    : vec3(1.2929362 * pow(t - 60.0, -0.1332048), 1.1298909 * pow(t - 60.0, -0.0755148), 1.0);
  c = pow(clamp(c, 0.0, 1.0), vec3(2.2));
  return c / dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// The palette: indigo where the gas is cool or receding, azure, then ice white at the core.
vec3 plasma(float t) {
  vec3 c = mix(vec3(0.150, 0.110, 0.270), vec3(0.120, 0.200, 0.520), smoothstep(0.16, 0.48, t));
  c = mix(c, vec3(0.360, 0.540, 0.920), smoothstep(0.38, 0.82, t));
  c = mix(c, vec3(0.780, 0.880, 1.000), smoothstep(0.66, 1.25, t));
  return c / dot(c, vec3(0.30, 0.45, 0.25));
}

// Rings and gaps swept into the gas: the disk's own silhouette.
float gap(float r, float at, float width) { float d = (r - at) / width; return exp(-d * d); }
// x is how much matter there is, y how much of it glows. Lanes keep dark dust that blocks
// whatever lies behind them.
vec2 profile(float r) {
  float d = smoothstep(R_IN, 3.5, r) * (1.0 - smoothstep(12.0, R_OUT, r));
  d *= d;
  float glow = 1.0 - 0.50 * gap(r, 4.7, 0.12);
  glow *= 1.0 - 0.93 * gap(r, 7.9, 0.62);  // the wide lane that sets the outer ring free
  glow *= 1.0 + 0.55 * gap(r, 9.2, 0.55);
  glow *= 1.0 - 0.75 * gap(r, 11.2, 0.40);
  return vec2(d, glow);
}

// Gas turning at orbital speed. Inner gas laps outer gas, which would wind the texture up
// for ever, so two copies half a cycle apart fade into each other. The weights keep the
// contrast constant, which hides the hand-over.
//
// With fine set, a second, much smaller copy adds the detail seen from close by.
vec4 gas(vec2 p, vec2 px, vec2 py, vec2 moved, float layer, bool fine) {
  float r2 = dot(p, p);
  float r = sqrt(r2);
  // Footprint of a pixel as (angle, log radius).
  vec2 gx = vec2((p.x * px.y - p.y * px.x) / (2.0 * PI), dot(p, px) * TEX_R) / r2;
  vec2 gy = vec2((p.x * py.y - p.y * py.x) / (2.0 * PI), dot(p, py) * TEX_R) / r2;
  float angle = atan(p.y, p.x) / (2.0 * PI);
  float omega = uOrbit * pow(r, -1.5) / (2.0 * PI);
  vec4 sum = vec4(0.0);
  const vec2 ZOOM = vec2(9.0, 7.0);
  // Far away the small copy is finer than a pixel.
  float texel = sqrt(length(gx) * length(gy)) * 7.0 * float(textureSize(uGas, 0).x);
  fine = fine && texel < 48.0 && r > 2.9;
  float close = fine ? (1.0 - smoothstep(8.0, 48.0, texel)) * smoothstep(2.9, 3.8, r) : 0.0;
  for (int i = 0; i < 2; i++) {
    float cycle = uTime / CYCLE + 0.5 * float(i);
    float lap = floor(cycle), phase = cycle - lap;
    float weight = cos((phase - 0.5) * PI) / 0.36;
    float turn = omega * ((phase - 0.5) * CYCLE + 52.0);
    vec2 uv = vec2(angle - turn - moved.x / (2.0 * PI), (log(r) - moved.y) * TEX_R);
    vec2 slip = vec2(lap * 0.381 + float(i) * 0.5 + layer * 0.021, lap * 0.273 + float(i) * 0.37 + layer * 0.013);
    float shear = 1.5 * turn / TEX_R;
    vec2 dx = vec2(gx.x + shear * gx.y, gx.y), dy = vec2(gy.x + shear * gy.y, gy.y);
    vec4 big = textureGrad(uGas, uv + slip, dx, dy) - 0.5;
    if (!fine) { sum += big * weight; continue; }
    vec4 small = textureGrad(uGas, uv * ZOOM + slip.yx, dx * ZOOM, dy * ZOOM) - 0.5;
    sum += (big * mix(vec4(1.0), vec4(0.80, 0.55, 1.0, 0.8), close) + small * vec4(0.62, 0.80, 0.30, 0.6) * close) * weight;
  }
  return sum;
}

// The core has only just fired: its light sweeps outwards, brightest along the front.
float arrived(float r) {
  float behind = uFront - r;
  float crest = (behind - 2.0) / 2.6;
  return smoothstep(-0.3, 4.6, behind) * (1.0 + 1.5 * exp(-crest * crest));
}

// ---- Clouds ---------------------------------------------------------------------------
// Away from the core the gas has cooled into a layer of real, three-dimensional cloud. Light
// from the core grazes it, scatters several times inside, and leaks out along thin edges.
const float TOP = 0.066;    // highest cloud tops, as a slope
const float PUFFS = 104.0;   // billows repeat this often round the disk; whole, so they meet
#ifndef CLOUD_STEPS
#define CLOUD_STEPS 12
#endif

float cloudNoise(ivec2 p) {
  uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  n ^= n >> 15u;
  n *= 2246822519u;
  return float(n ^ (n >> 13u)) / 4294967296.0;
}
float forward(float mu, float g) {
  float d = 1.0 + g * g - 2.0 * g * mu;
  return (1.0 - g * g) / (d * sqrt(d));
}

// How deep a point is inside the cloud: positive inside, negative outside, in units of TOP.
// shade returns the height of the shadow there.
float cloud(float angle, float lr, float h, float omega, vec2 moved, float lod, float area, out float shade) {
  float tops = 0.44, puff = 0.0, crumbs = 0.0;
  shade = 0.62;
  float a = angle - moved.x / (2.0 * PI), l = lr - moved.y;
  vec3 fade, age;
  vec2 slips[2];
  for (int i = 0; i < 2; i++) {
    float cycle = uTime / CYCLE + 0.5 * float(i);
    float lap = floor(cycle), phase = cycle - lap;
    fade[i] = cos((phase - 0.5) * PI);
    age[i] = (phase - 0.5) * CYCLE;
    slips[i] = vec2(lap * 0.381 + float(i) * 0.5, lap * 0.273 + float(i) * 0.37);
    vec2 land = textureLod(uRelief, vec2(a - omega * (age[i] + 52.0), l * TEX_R) + slips[i], lod).rg;
    tops += (land.r - 0.44) * fade[i];
    shade += (land.g - 0.62) * fade[i];
  }
  // Too high above the tops for any billow to reach.
  float level = tops * area - h;
  if (level < -0.45) return level;
  for (int i = 0; i < 2; i++) {
    // Billows are wound up less than the bands, or they would smear into streaks.
    vec3 q = vec3((a - omega * age[i]) * PUFFS, l * PUFFS / (2.0 * PI), h * TOP * PUFFS / (2.0 * PI));
    q += vec3(slips[i] * 7.0, float(i) * 0.5);
    vec2 n = textureLod(uPuffs, q, max(lod + 0.5, 0.0)).rg - vec2(0.52, 0.50);
    puff += n.r * fade[i];
    crumbs += n.g * fade[i];
  }
  // Valleys are smooth, tops boil.
  float rough = 0.30 + 0.70 * smoothstep(0.0, 0.6, h);
  return level + (puff * 0.56 + crumbs * 0.36) * rough;
}

vec3 clouds(float col, float mid, float slope, float last, vec3 e2, vec3 dir, float lz, vec2 moved, float stirred, float hollow, inout float clear) {
  float from = max(mid - asin(TOP * 1.25 / slope), 0.02);
  float to = min(mid + asin(0.006 / slope), last);
  if (to <= from) return vec3(0.0);
  // First find where the ray comes near the cloud tops, looking only at the landscape. The
  // careful steps start there instead of being spent on clear air.
  //
  // Every ray starts at a random point of its first step, and at another one each frame.
  // Collected over time that is as good as many more steps, and leaves no pattern behind.
  float dither = fract(cloudNoise(ivec2(gl_FragCoord.xy)) + uFrame * 0.61803399);
  const int LOOK = 8;
  float reach = (to - from) / float(LOOK);
  from = max(from - reach * dither, 0.02);
  for (int i = 1; i < LOOK; i++) {
    float phi = from + reach;
    float r = 1.0 / clamp(pathU(col, phi), 0.02, 1.0);
    vec3 p = r * (cos(phi) * uCam + sin(phi) * e2);
    float angle = atan(p.y, p.x) / (2.0 * PI), lr = log(r), omega = uOrbit * pow(r, -1.5) / (2.0 * PI);
    float tops = 0.44;
    for (int k = 0; k < 2; k++) {
      float cycle = uTime / CYCLE + 0.5 * float(k);
      float lap = floor(cycle), phase = cycle - lap;
      vec2 slip = vec2(lap * 0.381 + float(k) * 0.5, lap * 0.273 + float(k) * 0.37);
      vec2 at = vec2(angle - moved.x / (2.0 * PI) - omega * ((phase - 0.5) * CYCLE + 52.0), (lr - moved.y) * TEX_R);
      tops += (textureLod(uRelief, at + slip, 3.0).r - 0.44) * cos((phase - 0.5) * PI);
    }
    if (tops + 0.30 > p.z / (r * TOP)) break;
    from = phi;
  }
  vec3 sum = vec3(0.0), before = vec3(0.0);
  float was = -1.0;
  for (int i = 0; i <= CLOUD_STEPS; i++) {
    // Short steps first, longer ones where most of the light is already blocked.
    float s = clamp((float(i) - dither) / float(CLOUD_STEPS - 1), 0.0, 1.0);
    float phi = from + (to - from) * s * (0.42 + 0.58 * s);
    float u = pathU(col, phi);
    if (u >= 1.0) break;
    float r = 1.0 / max(u, 0.02);
    vec3 p = r * (cos(phi) * uCam + sin(phi) * e2);
    float area = smoothstep(3.2, 5.4, r) * (1.0 - smoothstep(12.0, R_OUT, r));
    if (area <= 0.0) { was = -1.0; before = p; continue; }
    float stride = i == 0 ? 0.0 : distance(p, before);
    before = p;
    float eye = distance(p, uCam * uCamR);
    float lr = log(r), angle = atan(p.y, p.x) / (2.0 * PI);
    float omega = uOrbit * pow(r, -1.5) / (2.0 * PI);
    float h = p.z / (r * TOP);
    float lod = max(log2(max(eye / (uFocal * uRatio), stride * 0.07) * 590.0 / r), 0.0);
    float shade;
    float now = cloud(angle, lr, h, omega, moved, lod, area, shade) - hollow * 0.9;
    // The part of this step that lies inside the cloud, exact for a surface that is straight
    // between two samples. That is what keeps the steps from showing as terraces.
    float a = max(was, 0.0), b = max(now, 0.0);
    float inside = was * now >= 0.0 ? 0.5 * (a + b) : 0.5 * (a + b) * (a + b) / max(abs(was) + abs(now), 1e-4);
    was = i == 0 ? min(now, 0.0) : now;
    if (inside <= 0.0005 || i == 0) continue;
    float alpha = 1.0 - exp(-min(inside, 0.22) * stride / r * 1300.0);

    // Looking a little way towards the core tells ridges from hollows at the scale of billows.
    float skip;
    float ahead = clear * alpha < 0.035 ? now : cloud(angle, lr - 0.0085, h + 0.045, omega, moved, lod + 0.5, area, skip);
    float depth = max(shade * area - h, 0.0) * 8.5 + max(ahead, 0.0) * 11.0;
    // Light scattered once is sharp and strongest against the light. Light scattered many
    // times reaches deeper and has forgotten its direction.
    float mu = dot(-dir, p / r);
    float phase = 0.30 + 0.30 * forward(mu, 0.55) + 0.09 * forward(mu, 0.82);
    float glow = phase * exp(-depth) + 0.055 * exp(-0.36 * depth) + 0.010 * exp(-0.10 * depth);

    float shift = sqrt(max(1.0 - 1.5 / r, 0.02)) / (1.0 - 0.70710678 * pow(r, -1.5) * lz);
    float heat = pow(3.2 / r, 0.75);
    float power = pow(heat, 4.2) * pow(shift, 3.2) * (1.0 + stirred) * (1.0 + 0.6 * uBlaze * (1.0 - smoothstep(3.5, 7.0, r))) * arrived(r);
    // Dust in the shade swallows blue first and leaves a trace of rose and ash.
    vec3 tint = mix(plasma(heat * shift * 1.08), vec3(1.20, 0.94, 1.02), 0.30 * (1.0 - exp(-0.5 * depth)));
    vec3 ambient = plasma(0.50) * 0.0035 * (0.25 + 0.75 * clamp(h, 0.0, 1.0)) * min(arrived(r), 1.0);
    sum += clear * alpha * (tint * power * glow * uGasGain * 0.95 + ambient);
    clear *= 1.0 - alpha;
    if (clear < 0.01) break;
  }
  return sum;
}

// ---- Sky ----------------------------------------------------------------------------
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 rnd(ivec3 c) { return vec3(pcg(uvec3(c + 4096))) / 4294967296.0; }

// Stars are points, so each one is drawn at a constant size on screen. Lensing moves it and
// changes its brightness by how much the sky is magnified there.
vec3 stars(vec3 d, vec3 ddx, vec3 ddy, float density, float seed) {
  vec3 a = abs(d);
  int axis = a.x > a.y && a.x > a.z ? 0 : a.y > a.z ? 1 : 2;
  vec3 s = axis == 0 ? d.yzx : axis == 1 ? d.zxy : d;
  vec3 sx = axis == 0 ? ddx.yzx : axis == 1 ? ddx.zxy : ddx;
  vec3 sy = axis == 0 ? ddy.yzx : axis == 1 ? ddy.zxy : ddy;
  vec2 uv = s.xy / s.z;
  vec2 jx = (sx.xy - uv * sx.z) / s.z * density, jy = (sy.xy - uv * sy.z) / s.z * density;
  uv *= density;
  float det = jx.x * jy.y - jx.y * jy.x;
  float area = max(abs(det), 1e-9);
  // Where one pixel spans whole cells the stars blend into the glow of the sky.
  float fade = 1.0 - smoothstep(0.05, 0.22, max(dot(jx, jx), dot(jy, jy)));
  if (fade <= 0.0) return vec3(0.0);
  ivec2 cell = ivec2(floor(uv));
  vec3 sum = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = cell + ivec2(x, y);
    vec3 h = rnd(ivec3(c, axis * 2 + (s.z > 0.0 ? 1 : 0) + int(seed) * 8));
    vec3 k = rnd(ivec3(c.yx, 97 + int(seed)));
    if (k.x > 0.42) continue;
    vec2 delta = vec2(c) + 0.1 + 0.8 * h.xy - uv;
    vec2 px = vec2(delta.x * jy.y - delta.y * jy.x, jx.x * delta.y - jx.y * delta.x) / (det + sign(det) * 1e-12);
    float flux = 0.030 / (h.z * h.z * 34.0 + 0.020);
    float rad = dot(px, px);
    float gain = min(density * density / (uFocal * uFocal * area), 5.0);
    sum += blackbody(mix(5600.0, 13000.0, k.y)) * flux * gain * exp(-rad * 1.1);
  }
  return sum * fade;
}

float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  ivec3 c = ivec3(i);
  vec4 l = vec4(rnd(c).x, rnd(c + ivec3(1, 0, 0)).x, rnd(c + ivec3(0, 1, 0)).x, rnd(c + ivec3(1, 1, 0)).x);
  vec4 h = vec4(rnd(c + ivec3(0, 0, 1)).x, rnd(c + ivec3(1, 0, 1)).x, rnd(c + ivec3(0, 1, 1)).x, rnd(c + ivec3(1, 1, 1)).x);
  vec4 m = mix(l, h, f.z);
  vec2 n = mix(m.xz, m.yw, f.x);
  return mix(n.x, n.y, f.y);
}
vec3 sky(vec3 d) {
  vec3 pole = normalize(vec3(0.32, -0.55, 0.77));
  float band = dot(d, pole);
  float n = vnoise(d * 3.1 + 7.0) * 0.6 + vnoise(d * 7.3) * 0.28 + vnoise(d * 16.0) * 0.12;
  float glow = exp(-band * band * 7.0) * smoothstep(0.28, 0.85, n);
  return mix(vec3(0.010, 0.016, 0.040), vec3(0.030, 0.040, 0.075), n) * glow * 0.62 + vec3(0.0003, 0.0004, 0.0008);
}

// Sparks riding the gas. Each thin ring of cells turns at its own orbital speed, so sparks
// keep their shape for ever; each one flashes for a moment and goes dark again.
float embers(vec2 p, vec2 px, vec2 py) {
  const float ROWS = 72.0, COLS = 452.0;
  float r2 = dot(p, p);
  float lr = 0.5 * log(r2) * ROWS;
  float turn = atan(p.y, p.x) / (2.0 * PI);
  vec2 jx = vec2((p.x * px.y - p.y * px.x) / (2.0 * PI) * COLS, dot(p, px) * ROWS) / r2;
  vec2 jy = vec2((p.x * py.y - p.y * py.x) / (2.0 * PI) * COLS, dot(p, py) * ROWS) / r2;
  float fade = 1.0 - smoothstep(0.10, 0.45, max(dot(jx, jx), dot(jy, jy)));
  if (fade <= 0.0) return 0.0;
  float det = jx.x * jy.y - jx.y * jy.x;
  det += (det < 0.0 ? -1.0 : 1.0) * 1e-9;
  // Direction of the orbit on screen: sparks smear along it.
  vec2 way = normalize(vec2(jy.y, -jy.x) * sign(det) + 1e-9);
  float sum = 0.0;
  for (int y = -1; y <= 1; y++) {
    float row = floor(lr) + float(y);
    float w = uOrbit * exp(-1.5 * (row + 0.5) / ROWS) / (2.0 * PI);
    float u = fract(turn - w * uTime) * COLS;
    for (int x = -1; x <= 1; x++) {
      float cell = floor(u) + float(x);
      vec3 h = rnd(ivec3(int(mod(cell, COLS)), int(row), 31));
      vec3 k = rnd(ivec3(int(row), int(mod(cell, COLS)), 57));
      if (k.x > 0.16) continue;
      vec2 d = vec2(cell + 0.15 + 0.7 * h.x - u, row + 0.15 + 0.7 * h.y - lr);
      vec2 q = vec2(d.x * jy.y - d.y * jy.x, jx.x * d.y - jx.y * d.x) / det;
      float flash = pow(0.5 + 0.5 * sin(uTime * mix(0.7, 2.4, k.y) + k.z * 6.2831853), 14.0);
      float ahead = dot(q, way), across = q.x * way.y - q.y * way.x;
      float size = 0.42 + 0.55 * step(h.z, 0.05);
      sum += flash * exp(-(across * across * 1.6 + ahead * ahead * 0.13 * uTrail) / size) / (0.03 + h.z * h.z * 15.0);
    }
  }
  return sum * fade;
}

// Knots of gas that ignite and smear out along the orbit. Each time one swings round to the
// side that races towards us, the whole scene lights up.
float flares(float r, float angle) {
  float sum = 0.0;
  for (int i = 0; i < 3; i++) {
    float at = 3.35 + 0.75 * float(i);
    float w = uOrbit * pow(at, -1.5);
    float behind = mod(w * uTime + float(i) * 2.3 + 0.4 - angle - (r - at) * 0.55, 2.0 * PI);
    float d = (r - at) / (0.34 + 0.10 * float(i));
    sum += exp(-d * d) * smoothstep(0.0, 0.22, behind) * exp(-behind * 1.25);
  }
  return sum;
}

// Something to measure against: a whole world, a speck here, coming apart in the tide. The
// hole pulls harder on its near side than its far side, so it bleeds two streams of debris.
vec3 world(vec3 light) {
  float sunrise = min(arrived(11.0), 2.0);
  vec2 q = (gl_FragCoord.xy - uWorld.xy) / uWorld.z;
  vec2 to = normalize(uLight - uWorld.xy);
  float d = length(q);
  if (abs(q.y) < 60.0 && d < 90.0) {
    // The streams follow the orbit, which from this low runs almost along the horizon.
    const vec2 ORBIT_WAY = vec2(0.9848, -0.1736);
    float s = dot(q, ORBIT_WAY), n = ORBIT_WAY.x * q.y - ORBIT_WAY.y * q.x;
    float t = abs(s);
    float bend = n - 0.0034 * s * s * (s < 0.0 ? 1.0 : -0.6);
    float width = 0.24 + 0.030 * t;
    float grit = 0.55 + 0.9 * textureLod(uGas, vec2(t * 0.006 - uTime * 0.0012 * sign(s), bend / width * 0.02 + 0.3), 0.0).g;
    float tail = exp(-bend * bend / (width * width)) * exp(-t / (s > 0.0 ? 10.0 : 9.0)) * smoothstep(0.4, 2.4, t);
    light = light * (1.0 - 0.35 * tail) + sunrise * tail * grit * vec3(0.90, 1.05, 1.30) * 0.60;
  }
  float aa = 1.4 / uWorld.z;
  float body = 1.0 - smoothstep(1.0 - aa * 0.5, 1.0 + aa * 0.5, d);
  if (d < 3.0) {
    vec3 normal = vec3(q, sqrt(max(1.0 - dot(q, q), 0.0)));
    float day = max(dot(normal, normalize(vec3(to, -0.12))), 0.0);
    light = mix(light, vec3(0.004, 0.005, 0.009) + vec3(1.0, 1.05, 1.15) * day * 3.4 * sunrise, body);
    light += (1.0 - body) * exp(-(d - 1.0) * 5.5) * pow(max(dot(q / d, to), 0.0), 1.6) * vec3(0.45, 0.68, 1.15) * 1.1 * sunrise;
  }
  return light;
}

// Thin luminous haze hanging above and below the disk, lit by the core. Returns the light in
// front of the disk (x) and behind it (y).
vec2 haze(float col, float last, float split, vec3 e2, float lz) {
  vec2 sum = vec2(0.0);
  float stop = min(last, PI * 1.35);
  const int N = 20;
  for (int i = 0; i < N; i++) {
    float phi = (float(i) + 0.5) / float(N) * stop;
    float u = pathU(col, phi);
    if (u >= 1.0) break;
    if (u < 0.035) continue;
    float r = 1.0 / u;
    vec3 p = r * (cos(phi) * uCam + sin(phi) * e2);
    float tall = p.z / (r * 0.24);
    float a = atan(p.y, p.x) / (2.0 * PI) - uOrbit * 0.55 * pow(5.0, -1.5) * uTime / (2.0 * PI);
    vec2 at = vec2(a, log(r) * 0.30 + p.z * 0.060 - uTime * 0.0016);
    vec4 wisp = textureLod(uGas, at, 3.5) - 0.5;
    float smoke = wisp.b + 0.45 * wisp.r;
    float body = exp(-tall * tall) * smoothstep(2.0, 4.6, r) * smoothstep(0.0, 0.5, phi) * exp(smoke * 15.0 - 1.6);
    float shift = 1.0 / (1.0 - 0.70710678 * pow(r, -1.5) * lz);
    float glow = min(arrived(r), 1.0) * body * pow(3.0 / r, 2.1) * shift * shift * (stop / float(N));
    if (phi < split) sum.x += glow; else sum.y += glow;
  }
  return sum;
}

// The wind: gas torn off the disk and driven outwards, skimming the cloud tops like snow over
// ice. It flies in a sheet above the disk, so it slides against the slow clouds underneath.
vec3 wind(float col, float mid, vec3 e2, float beam, float footprint) {
  const float HEIGHT = 0.052;  // of the sheet, as a slope
  float slope = length(vec2(uCam.z, e2.z));
  if (HEIGHT > slope * 0.9) return vec3(0.0);
  float phi = mid - asin(HEIGHT / slope);
  if (phi <= 0.0) return vec3(0.0);
  float u = pathU(col, phi);
  vec2 p = (cos(phi) * uCam.xy + sin(phi) * e2.xy) / clamp(u, 1.0 / 60.0, 1.0);
  float r = length(p);
  if (r < 2.6 || r > 20.0) return vec3(0.0);
  float turn = atan(p.y, p.x) / (2.0 * PI), lr = log(r);
  // Wisps follow a shallow spiral: along the bands and slowly outwards. The whole numbers
  // make them meet where the angle wraps, and the slow bend tears them into rags.
  float bend = textureLod(uGas, vec2(turn - uTime * 0.004, lr * 0.45), 4.5).b - 0.5;
  vec2 far = vec2(turn * 2.0 + lr * 0.30 - uTime * 0.020, turn * 2.0 - lr * 1.15 + bend * 0.22);
  vec2 near = vec2(turn * 5.0 + lr * 0.55 - uTime * 0.044, turn * 4.0 - lr * 2.10 + bend * 0.40 + 0.37);
  float reach = footprint / r * 0.16;
  float lod = max(log2(reach * 6.0 * float(textureSize(uGas, 0).x)), 0.0);
  vec4 a = textureLod(uGas, far, max(lod, 4.6)) - 0.5, b = textureLod(uGas, near, max(lod + 1.0, 4.4)) - 0.5;
  // Gusts come and go in fronts that travel with the wind.
  float gust = smoothstep(-0.30, 0.55, sin(lr * 5.0 - uTime * 0.31 + sin(turn * 12.566 + uTime * 0.05) * 1.6) * 0.5 + a.b);
  float streak = max(a.r * 2.0 + b.r * 1.7 + a.b * 2.4 + b.b * 1.2 - 0.20, 0.0);
  float dist = length(vec3(p, 0.0) - uCam * uCamR);
  float veil = streak * streak * gust * smoothstep(2.6, 4.6, r) * (1.0 - smoothstep(9.0, 20.0, r)) * smoothstep(0.7, 2.6, dist);
  return veil * uWind * pow(3.4 / r, 1.25) * plasma(0.88) * (1.15 + 8.0 * beam * (1.0 + 0.15 * uBlaze));
}

// Highlights are squeezed while frames are averaged, so one bright ray can't flicker.
vec3 squeeze(vec3 c) { return c / (1.0 + 0.25 * max(c.r, max(c.g, c.b))); }
vec3 release(vec3 c) { return c / max(1.0 - 0.25 * max(c.r, max(c.g, c.b)), 0.05); }

// The place in the disk seen at a pixel, for any camera.
vec2 seen(vec2 pixel, vec2 center, float focal, vec3 cam, vec3 right, vec3 up, float camR, sampler2D start) {
  vec2 px = pixel - center;
  vec3 dir = normalize(right * px.x + up * px.y - cam * focal);
  vec3 side = dir + cam * dot(dir, -cam);
  float sinA = max(length(side), 1e-6);
  vec3 e2 = side / sinA;
  float col = column(min(camR * sinA / sqrt(1.0 - 1.0 / camR), uBMax));
  gStart = curve(start, col);
  float mid = atan(cam.z, -e2.z);
  return (cos(mid) * cam.xy + sin(mid) * e2.xy) / clamp(pathU(col, mid), 1.0 / 60.0, 1.0);
}

#ifdef RESOLVE_PASS
#ifndef PULL
#define PULL 0.12
#endif
// A sharp cubic filter from five lookups; a plain one would blur the picture a bit more with
// every frame it is carried along.
vec4 past(vec2 at, float sharp) {
  vec2 c = floor(at - 0.5) + 0.5, f = at - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, m = (c + w2 / w12) / uSize, l = (c - 1.0) / uSize, h = (c + 2.0) / uSize;
  vec4 sum = textureLod(uClouds, m, 0.0) * w12.x * w12.y
    + textureLod(uClouds, vec2(l.x, m.y), 0.0) * w0.x * w12.y + textureLod(uClouds, vec2(h.x, m.y), 0.0) * w3.x * w12.y
    + textureLod(uClouds, vec2(m.x, l.y), 0.0) * w12.x * w0.y + textureLod(uClouds, vec2(m.x, h.y), 0.0) * w12.x * w3.y;
  sum /= w12.x * w12.y + (w0.x + w3.x) * w12.y + w12.x * (w0.y + w3.y);
  // Sharp filters overshoot, and an overshoot repeated every frame grows into a dark speck. So
  // the result may never leave the range of the four pixels it lies between.
  ivec2 i = ivec2(floor(at - 0.5)), top = ivec2(uSize) - 1;
  vec4 a = texelFetch(uClouds, clamp(i, ivec2(0), top), 0), b = texelFetch(uClouds, clamp(i + ivec2(1, 0), ivec2(0), top), 0);
  vec4 d = texelFetch(uClouds, clamp(i + ivec2(0, 1), ivec2(0), top), 0), e = texelFetch(uClouds, clamp(i + ivec2(1), ivec2(0), top), 0);
  vec4 plain = mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
  return mix(plain, clamp(sum, min(min(a, b), min(d, e)), max(max(a, b), max(d, e))), sharp);
}
void main() {
  vec2 p = seen(gl_FragCoord.xy, uCenter, uFocal, uCam, uRight, uUp, uCamR, uStart);
  // The same pixel through the camera of the last frame. Differences between neighbours have to
  // be taken here, before any pixel may stop early.
  vec2 q = seen(gl_FragCoord.xy, uCenterOld, uFocalOld, uCamOld, uRightOld, uUpOld, uCamROld, uStartOld);
  mat2 grid = mat2(dFdx(q), dFdy(q));
  // Clouds right below are large, soft and quick, so they take rays from a wider area.
  float close = 1.0 - smoothstep(1.4, 4.6, length(vec3(p, 0.0) - uCam * uCamR));
  float tight = mix(0.80, 0.16, close);
  // The rays that landed near this pixel, and how much they vary around here.
  vec2 cell = gl_FragCoord.xy / uRatio;
  ivec2 size = textureSize(uTrace, 0);
  vec4 sum = vec4(0.0), wide = vec4(0.0), mean = vec4(0.0), square = vec4(0.0);
  float total = 0.0, all9 = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 t = floor(cell) + vec2(x, y);
    vec4 c = texelFetch(uTrace, clamp(ivec2(t), ivec2(0), size - 1), 0);
    c.rgb = squeeze(c.rgb);
    vec2 d = (t + uOffset) * uRatio - gl_FragCoord.xy;
    float w = exp(-dot(d, d) * tight);
    sum += c * w;
    total += w;
    float broad = exp(-dot(d, d) * 0.11);
    wide += c * broad;
    all9 += broad;
    mean += c / 9.0;
    square += c * c / 9.0;
  }
  vec4 now = total > 0.02 ? sum / total : textureLod(uTrace, cell / vec2(size), 0.0);
  if (total <= 0.02) now.rgb = squeeze(now.rgb);
  outColor = now;
  if (uBlend >= 1.0) return;
  vec4 same = texelFetch(uClouds, ivec2(gl_FragCoord.xy), 0);
  // Clear sky or the shadow, now and before: no need to look back.
  if (mean.a > 0.9999 && same.a > 0.9999) return;
  // A still simply averages.
  if (uDt <= 0.0) {
    outColor = mix(same, now, uBlend * clamp(total * 1.2, 0.15, 1.0));
    return;
  }

  // Where was this gas one frame ago? Turn it back along its orbit, then search the old view
  // for the pixel that saw that place. One step is plenty for such small movements.
  float turn = -uOrbit * pow(dot(p, p), -0.75) * uDt;
  p = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  vec2 at = gl_FragCoord.xy;
  float det = determinant(grid);
  if (abs(det) > 1e-9) {
    mat2 back = inverse(grid);
    at += clamp(back * (p - q), -40.0, 40.0);
  }
  // Clouds that just drifted into the picture have no past yet: they start from the average.
  bool known = all(greaterThan(at, vec2(1.0))) && all(lessThan(at, uSize - 1.0));
  // Whatever the past says must be plausible here, or clouds would drag ghosts behind them.
  vec4 spread = sqrt(max(square - mean * mean, 0.0)) * 2.2 + 0.004;
  // One frame of rays is a rough guess, though. So the past is only nudged towards that range:
  // a ghost is gone within a few frames, while a wisp that nine rays missed survives.
  vec4 old = wide / all9;
  if (known) {
    old = past(at, 0.8 - 0.6 * close);
    old = mix(old, clamp(old, mean - spread, mean + spread), PULL);
  }
  outColor = mix(old, now, uBlend * clamp(total * 1.2, 0.3, 1.0) * (1.0 - 0.35 * close));
}
#else
void main() {
#ifdef CLOUD_PASS
  vec2 px = floor(gl_FragCoord.xy) + uOffset - uCenter;
#else
  vec2 px = gl_FragCoord.xy - uCenter;
#endif
  vec3 dir = normalize(uRight * px.x + uUp * px.y - uCam * uFocal);

  // The plane this light travels in: uCam and e2 span it.
  float along = dot(dir, -uCam);
  vec3 side = dir + uCam * along;
  float sinA = length(side);
  vec3 e2 = side / max(sinA, 1e-6);
  float b = uCamR * sinA / sqrt(1.0 - 1.0 / uCamR);
  float col = column(min(b, uBMax));
  gStart = curve(uStart, col);
  float end = curve(uEscape, col);
  if (end > 0.0) end -= gStart;
  float last = end < 0.0 ? PHI_MAX - gStart : end;

  float slope = length(vec2(uCam.z, e2.z));
  float cross0 = atan(uCam.z, -e2.z);
  float spread = asin(min(2.3 * THICK / slope, 1.0));

  float lz = -b * (uCam.x * e2.y - uCam.y * e2.x);

#ifdef HAZE_PASS
  outColor = vec4(haze(col, last, cross0, e2, lz) * uHaze, 0.0, 1.0);
  return;
#endif

  // How directly this pixel looks towards the core.
  vec2 aim = (gl_FragCoord.xy - uLight) / uFocal;
  float beam = 1.0 / (1.0 + dot(aim, aim) * 26.0);
  beam *= beam;

#ifdef CLOUD_PASS
  {
    vec2 p = (cos(cross0) * uCam.xy + sin(cross0) * e2.xy) / clamp(pathU(col, cross0), 1.0 / 60.0, 1.0);
    float r = length(p), thin = 1.0;
    // The pointer: gas it moved, and the hollow and bright bow around its body.
    vec4 stir = textureLod(uFlow, vec2(atan(p.y, p.x) / (2.0 * PI), (log(r) - uRange.x) / (uRange.y - uRange.x)), 0.0);
    vec2 off = vec2(atan(p.y, p.x) - uBody.x, log(r) - uBody.y);
    off.x -= 2.0 * PI * floor(off.x / (2.0 * PI) + 0.5);
    float reach = length(vec2(off.x > 0.0 ? off.x / 1.7 : off.x, off.y)) / uBody.z;
    float give = uBody.w * mix(0.16, 1.0, smoothstep(1.15, 2.05, uBody.y)), crest = (reach - 0.98) / 0.30;
    float hollow = 0.80 * give * exp(-pow(reach, 3.0) * 1.5);
    float bow = give * exp(-crest * crest) * (0.5 - 0.5 * off.x / (length(off) + 1e-4));
    vec3 glow = vec3(0.0);
    if (cross0 < last + 0.4) glow = clouds(col, cross0, slope, last, e2, dir, lz, stir.zw, min(dot(stir.xy, stir.xy) * 34.0, 1.8) + bow * 1.5, hollow, thin);
    outColor = vec4(min(glow, vec3(80.0)), thin);
    return;
  }
#endif

  vec4 cover = texelFetch(uClouds, ivec2(gl_FragCoord.xy) + uMargin, 0);
  vec3 light = release(cover.rgb);
  float clear = cover.a;
  float lift = asin(min(LAYER * THICK / slope, 1.0));

  // The direct view of the disk, then its far side and underside bent around the hole.
  // Where the ray meets two sheets inside the disk, for both crossings. Sampling the turbulence
  // there keeps it sharp; the march below only shapes the volume around it. The differences
  // between neighbouring pixels have to be taken here, before any pixel may stop early.
  vec2 p0s[2], p1s[2], dx0s[2], dy0s[2], dx1s[2], dy1s[2];
  vec2 levels[2];
  for (int k = 0; k < 2; k++) {
    float mid = cross0 + PI * float(k);
    vec2 sheet = vec2(mid - lift, mid);
    levels[k] = clamp(vec2(pathU(col, sheet.x), pathU(col, sheet.y)), 1.0 / 60.0, 1.0);
    p0s[k] = (cos(sheet.x) * uCam.xy + sin(sheet.x) * e2.xy) / levels[k].x;
    p1s[k] = (cos(sheet.y) * uCam.xy + sin(sheet.y) * e2.xy) / levels[k].y;
    dx0s[k] = dFdx(p0s[k]); dy0s[k] = dFdy(p0s[k]);
    dx1s[k] = dFdx(p1s[k]); dy1s[k] = dFdy(p1s[k]);
  }
  // Air between here and there. It scatters light forwards, so it glows towards the core and
  // swallows the distance, while the gas at your feet stays dark and clear. It hangs in front
  // of the clouds, so it is there however solid they are.
  if (cross0 - lift < last) {
    float r = length(p0s[0]), far = length(vec3(p0s[0], 0.0) - uCam * uCamR);
    float air = (1.0 - exp(-max(far - 2.2, 0.0) * 0.085)) * (1.0 - smoothstep(9.0, R_OUT, r));
    // It has to be gone before the inner rim of the disk.
    air *= smoothstep(R_IN + 0.12, 4.4, r);
    float here = min(arrived(r), 1.6);
    light += here * air * (plasma(0.55) * 0.032 + plasma(1.0) * beam * (0.42 + 0.10 * uBlaze));
    light += here * wind(col, cross0, e2, beam, sqrt(length(dx0s[0]) * length(dy0s[0])));
  }

  for (int k = 0; k < 2; k++) {
    if (clear < 0.004) break;
    float mid = cross0 + PI * float(k);
    vec2 su = levels[k], p0 = p0s[k], p1 = p1s[k], dx0 = dx0s[k], dy0 = dy0s[k], dx1 = dx1s[k], dy1 = dy1s[k];
    // Depth of field, only just: the lens is focused far away, so the gas right under the
    // camera goes a little soft. Widening the texture footprint does that without a blur
    // pass. Any more of it and the scene would look like a miniature.
    float away0 = length(vec3(p0, 0.0) - uCam * uCamR);
    float soft = k == 0 ? 1.0 + 5.0 * max(3.6 / max(away0, 0.5) - 1.0, 0.0) : 1.0;
    if (mid - spread > last) break;

    float u0 = pathU(col, mid - spread), u1 = pathU(col, mid + spread);
    if (max(u0, max(su.y, u1)) < 1.0 / R_OUT) continue;
    if (min(u0, min(su.y, u1)) > 1.0 / R_IN) { if (u0 >= 1.0) break; continue; }

    float flip = k == 0 ? 1.0 : -1.0;
    // What the pointer did to the gas here. The far side and the arcs show it as well,
    // because they are images of the same disk.
    float r0 = length(p0);
    vec4 stir = textureLod(uFlow, vec2(atan(p0.y, p0.x) / (2.0 * PI), (log(r0) - uRange.x) / (uRange.y - uRange.x)), 0.0);
    float shift0 = exp(-stir.w);
    float heatUp = min(dot(stir.xy, stir.xy) * 34.0, 1.8);
    // The body leaves a dark hollow, and gas piles up and glows on the side facing the stream.
    vec2 off = vec2(atan(p0.y, p0.x) - uBody.x, log(r0) - uBody.y);
    off.x -= 2.0 * PI * floor(off.x / (2.0 * PI) + 0.5);
    float reach = length(vec2(off.x > 0.0 ? off.x / 1.7 : off.x, off.y)) / uBody.z;
    float give = mix(0.16, 1.0, smoothstep(1.15, 2.05, uBody.y));
    float hollow = 0.80 * uBody.w * give * exp(-pow(reach, 3.0) * 1.5);
    float crest = (reach - 0.98) / 0.30;
    float bow = uBody.w * give * exp(-crest * crest) * (0.5 - 0.5 * off.x / (length(off) + 1e-4));
    vec4 g0 = gas(p0, dx0 * soft, dy0 * soft, stir.zw, flip, k == 0 && r0 < 5.0), g1 = gas(p1, dx1 * soft, dy1 * soft, stir.zw, 0.0, false);

    float knot = flares(length(p0), atan(p0.y, p0.x));
    float before = clear;
    // Clouds lie on top of the glowing gas and take over from it further out. What is left of
    // it down there only smoulders.
    float deck = k == 0 ? smoothstep(3.1, 4.7, r0) : 0.0;
    float lit = mix(1.0, 0.012, deck);
    float dPhi = 2.0 * spread / float(STEPS);
    for (int i = 0; i < STEPS; i++) {
      float phi = mid - spread + (float(i) + 0.5) * dPhi;
      if (phi <= 0.0 || phi >= last || clear < 0.004) continue;
      float u = pathU(col, phi);
      if (u >= 1.0) break;
      float r = 1.0 / max(u, 1e-3);
      if (r <= R_IN || r >= R_OUT) continue;
      float h = slope * sin(phi - mid) / THICK;  // height in scale heights, near side negative
      vec4 g = mix(g1, g0, clamp(-h / LAYER, 0.0, 1.0));

      // The inner disk is solid; further out the turbulence tears it into loose strands.
      vec2 body = profile(r * shift0);
      float loose = smoothstep(8.5, 14.0, r);
      float tex = g.r * 0.95 + g.g * 0.50 + g.b * 0.60;
      float dens = body.x * exp(tex * mix(0.35, 1.7, loose) - mix(0.0, 1.0, loose));
      float puff = 1.0 + 0.30 * g.b;
      dens *= exp(-h * h / (puff * puff));

      // Doppler shift and gravity: gas coming at us is brighter and bluer.
      float shift = sqrt(max(1.0 - 1.5 / r, 0.02)) / (1.0 - 0.70710678 * pow(r, -1.5) * lz);
      float heat = pow(3.2 / r, 0.75);
      float power = body.y * pow(heat, 5.2) * pow(shift, 3.6) * (lit * (1.0 + 3.0 * knot + heatUp) * (1.0 - hollow) + bow * 0.55) * exp(1.25 * g.r + 0.55 * g.g + 0.55 * g.a + 0.75 * g.b - 0.95);
      power *= (1.0 + uBlaze * (1.0 - smoothstep(2.7, 5.2, r))) * arrived(r);
      vec3 tint = plasma(heat * shift * (1.0 + 0.16 * g.a + 0.10 * g.g));

      // Optical depth is set per crossing, so the disk is as solid seen flat or edge-on.
      float a = 1.0 - exp(-dens * DEPTH * (spread / float(STEPS)) * slope / THICK);
      light += clear * a * tint * power * uGasGain;
      clear *= 1.0 - a;
    }
    if (k == 0) {
      float r = length(p0);
      float shift = 1.0 / (1.0 - 0.70710678 * pow(r, -1.5) * lz);
      float spark = embers(p0, dx0, dy0) * smoothstep(R_IN, 3.4, r) * (1.0 - smoothstep(10.0, R_OUT, r));
      light += before * spark * (1.0 + 5.0 * heatUp) * shift * shift * pow(3.2 / r, 1.5) * uSpark * plasma(1.15) * min(arrived(r), 1.0);
    }
    if (clear < 0.004) break;
  }

  // Light that circled the hole at least once piles up in a ring thinner than a pixel.
  // Drawn as a line of known brightness, it can't break into dots.
  float pxB = uCamR / uFocal;
  float ring = (b - B_CRIT * 1.0035) / (pxB * 0.85 + 0.006);
  float spin = clamp(lz / B_CRIT, -1.0, 1.0);
  // It is the first thing to light up: a spark that runs round both sides and meets itself.
  vec2 there = normalize(uLight - uCenter), here = px / max(length(px), 1e-3);
  float round_ = acos(clamp(dot(there, here), -1.0, 1.0)) / PI;
  float spark = (round_ - uKindle) / 0.055;
  float burning = (1.0 - smoothstep(-0.16, 0.02, round_ - uKindle)) + 4.5 * exp(-spark * spark);
  // It grows out of nothing and is under way before it can be seen.
  burning *= smoothstep(-0.08, 0.10, uKindle);
  light += clear * plasma(1.05 + 0.5 * spin) * exp(-ring * ring) * 2.6 * pow(1.0 + 0.72 * spin, 2.2) * burning;

  vec2 mist = textureLod(uMist, gl_FragCoord.xy / uSize, 0.0).rg;
  // Nothing may veil the shadow: rays that end in the hole keep only a trace of haze.
  mist *= mix(0.03, 1.0, smoothstep(0.98, 1.45, b / B_CRIT)) * (0.7 + (1.7 + 0.5 * uBlaze) * beam);
  light += (mist.x + mist.y * clear) * mix(plasma(0.34), plasma(0.95), clamp((mist.x + mist.y) * 1.6, 0.0, 1.0));

  vec3 away = cos(last) * uCam + sin(last) * e2;
  vec3 ddx = dFdx(away), ddy = dFdy(away);
  if (end > 0.0 && clear > 0.004) {
    light += clear * (sky(away) * min(arrived(8.0), 1.0) + stars(away, ddx, ddy, 26.0, 0.0) + stars(away, ddx, ddy, 60.0, 1.0) * 0.35);
  }
  light = world(light);
  outColor = vec4(min(light, vec3(220.0)), 1.0);
}
#endif
