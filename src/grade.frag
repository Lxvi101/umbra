#version 300 es
precision highp float;
// Lens and film: bloom, shafts, streak, edge fringing, vignette, exposure, a soft highlight
// roll-off, and grain that hides banding.
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uShafts;
uniform sampler2D uStreak;
uniform vec2 uSize;
uniform vec2 uSceneTexel;
uniform vec3 uLens;   // strength of bloom, shafts, streak
uniform vec2 uLight;  // the brightest point, 0–1
uniform float uGlare; // strength of the glare around it
uniform float uExposure;
uniform float uSeed;
uniform vec4 uShade;  // darkens the sky behind the text: centre xy, radius xy (0–1)
uniform float uShadeGain;
uniform vec3 uMenu;    // the menu words: height on screen and reach, 0–1, and whether they show
out vec4 outColor;

// Compresses highlights towards white while keeping the hue of mid-tones.
vec3 film(vec3 x) {
  const mat3 enter = mat3(0.842479, 0.042328, 0.042376, 0.078434, 0.878469, 0.078434, 0.079224, 0.079166, 0.879143);
  const mat3 leave = mat3(1.196879, -0.052897, -0.052972, -0.098021, 1.151903, -0.098043, -0.099030, -0.098961, 1.151074);
  x = enter * max(x, 0.0);
  x = clamp((log2(max(x, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = x * x, x4 = x2 * x2;
  x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  // Add contrast back so the blacks stay black.
  x = pow(max(x, 0.0), vec3(1.78));
  float l = dot(x, vec3(0.2126, 0.7152, 0.0722));
  x = l + (x - l) * 1.32;
  return clamp(leave * x, 0.0, 1.0);
}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
// What a blinding light does inside a lens: a hot veil around it and broad, uneven rays with
// no edge anywhere. It
// feeds on the light that really arrives there, so it swells and fades with the core.
vec3 glare(vec2 uv) {
  float source = dot(textureLod(uBloom, uLight, 0.0).rgb, vec3(0.333)) * 0.034;
  source = source / (1.0 + 0.16 * source) * uGlare;
  vec2 q = (uv - uLight) * vec2(uSize.x / uSize.y, 1.0);
  float r = length(q), a = atan(q.y, q.x);
  float veil = 0.018 / (r * r + 0.016) * exp(-r * 4.2);
  float spikes = pow(abs(cos(a * 1.5 + 0.62)), 14.0) + 0.6 * pow(abs(cos(a * 2.5 - 0.35)), 18.0);
  spikes *= 0.011 / (r + 0.09) * exp(-r * 4.6) * (0.75 + 0.25 * cos(a * 5.0 + 1.0));
  // Film lets the strongest light bleed into its base, which leaves a faint warm rim.
  vec3 rim = vec3(1.0, 0.52, 0.42) * exp(-pow((r - 0.23) / 0.12, 2.0)) * 0.010;
  return source * (vec3(0.74, 0.87, 1.10) * veil + vec3(0.80, 0.90, 1.05) * spikes + rim);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  // Real glass bends red and blue a little differently towards the edge of the frame.
  vec2 lean = uv - 0.5;
  vec2 fringe = lean * dot(lean, lean) * 0.0020;
  vec3 c = vec3(
    textureLod(uScene, uv + fringe, 0.0).r,
    textureLod(uScene, uv, 0.0).g,
    textureLod(uScene, uv - fringe, 0.0).b);
  // The scene is drawn a little smaller than the screen. This gives the edges back, measured
  // against the neighbours and never beyond them, so nothing gets a halo.
  vec2 n = uSceneTexel;
  vec3 e0 = textureLod(uScene, uv + vec2(n.x, 0.0), 0.0).rgb, e1 = textureLod(uScene, uv - vec2(n.x, 0.0), 0.0).rgb;
  vec3 e2 = textureLod(uScene, uv + vec2(0.0, n.y), 0.0).rgb, e3 = textureLod(uScene, uv - vec2(0.0, n.y), 0.0).rgb;
  vec3 low = min(c, min(min(e0, e1), min(e2, e3))), high = max(c, max(max(e0, e1), max(e2, e3)));
  c = clamp(c + (c - (e0 + e1 + e2 + e3) * 0.25) * 0.35, low, high);
  vec3 glow = textureLod(uBloom, uv, 0.0).rgb;
  vec3 shafts = textureLod(uShafts, uv, 0.0).rgb;
  vec3 streak = textureLod(uStreak, uv, 0.0).rgb;
  c = c * 0.92 + glow * uLens.x;
  c += shafts * vec3(0.72, 0.86, 1.10) * uLens.y;
  c += dot(streak, vec3(0.333)) * vec3(0.30, 0.52, 1.0) * uLens.z;
  c += glare(uv);
  c *= 1.0 - 0.85 * dot(lean, lean);
  vec2 q = (uv - uShade.xy) / uShade.zw;
  float shade = uShadeGain * exp(-dot(q, q));
  c *= 1.0 - shade;
  // Bright cloud tops give way a little more than dark ones, so the words stay readable while
  // the picture behind them keeps its depth.
  c *= pow(max(max(c.r, max(c.g, c.b)) / 0.12, 1.0), -0.75 * shade);
  // The menu words sit on the arc, which is many times brighter than white. A soft pool around
  // them pulls the light down to a level they can be read on. Working on the exponent makes
  // that fade even, where plain dimming would cut a hard edge into the glow.
  vec2 pool = vec2((uv.x - 0.5) / 0.15, (uv.y - uMenu.x) / uMenu.y);
  float menu = exp(-dot(pool, pool) * dot(pool, pool) * 0.6) * uMenu.z;
  float peak = max(c.r, max(c.g, c.b));
  c *= pow(max(peak / 0.34, 1.0), -menu);
  c = film(c * uExposure);
  float grain = hash(gl_FragCoord.xy + uSeed) + hash(gl_FragCoord.xy + uSeed + 71.7) - 1.0;
  float l = dot(c, vec3(0.333));
  c += grain * (1.0 / 255.0 + 0.010 * sqrt(l) * (1.0 - l));
  outColor = vec4(c, 1.0);
}
