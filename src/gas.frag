#version 300 es
precision highp float;
// Compiled twice. With SWIRL_PASS it writes the eddies of the gas: a flow without sources or
// sinks, as velocity. The second pass carries the gas through that flow.
//
// Baked once: the turbulence of the disk, tiling in both directions.
// x is the angle around the hole, y is log(radius).
//   R  long filaments      G  finer strands      B  broad clumps      A  hot knots
uniform vec2 uSize;
out vec4 outColor;

uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec2 grad(ivec2 c, ivec2 period, uint seed) {
  c = ivec2(mod(vec2(c), vec2(period)));
  float a = float(pcg(uvec3(uvec2(c), seed)).x) * (6.2831853 / 4294967296.0);
  return vec2(cos(a), sin(a));
}
float noise(vec2 p, ivec2 period, uint seed) {
  vec2 i = floor(p), f = p - i;
  vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 c = ivec2(i);
  float a = dot(grad(c, period, seed), f);
  float b = dot(grad(c + ivec2(1, 0), period, seed), f - vec2(1, 0));
  float d = dot(grad(c + ivec2(0, 1), period, seed), f - vec2(0, 1));
  float e = dot(grad(c + ivec2(1, 1), period, seed), f - vec2(1, 1));
  return mix(mix(a, b, w.x), mix(d, e, w.x), w.y) * 1.5;
}
float fbm(vec2 uv, ivec2 period, int octaves, float gain, uint seed) {
  float sum = 0.0, amp = 1.0, norm = 0.0;
  for (int i = 0; i < octaves; i++) {
    sum += amp * noise(uv * vec2(period), period, seed + uint(i) * 17u);
    norm += amp * amp;
    amp *= gain;
    period *= 2;
  }
  return sum / sqrt(norm);
}
// Eddies on four scales, round in the disk itself: one turn of angle is 2π across, one repeat
// of log radius 1.92.
float eddies(vec2 uv) {
  float sum = 0.0, amp = 1.0;
  ivec2 period = ivec2(10, 3);
  for (int i = 0; i < 5; i++) {
    sum += amp * noise(uv * vec2(period), period, 401u + uint(i) * 13u);
    amp *= 0.40;
    period *= 2;
  }
  return sum;
}
// Thin bright threads where the noise crosses zero, like gas strung along field lines.
float threads(vec2 uv, ivec2 period, uint seed) {
  float sum = 0.0, amp = 1.0;
  for (int i = 0; i < 4; i++) {
    float n = abs(noise(uv * vec2(period), period, seed + uint(i) * 29u));
    sum += amp * (exp(-n * n * 60.0) - 0.30);
    amp *= 0.62;
    period *= 2;
  }
  return sum;
}
const float TURN = 0.075;   // how long the gas has been stirred
#ifdef SWIRL_PASS
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  const float E = 0.0006;
  float du = eddies(uv + vec2(E, 0)) - eddies(uv - vec2(E, 0));
  float dv = eddies(uv + vec2(0, E)) - eddies(uv - vec2(0, E));
  outColor = vec4(vec2(dv, -du) / (2.0 * E) / 12.06, 0.0, 1.0);
}
#else
uniform sampler2D uSwirl;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  // Follow the flow back to where this gas came from. Bands get wound into curls, stretched
  // into filaments and folded over each other, which no plain noise can imitate.
  vec2 q = uv;
  const int STEPS = 36;
  for (int i = 0; i < STEPS; i++) {
    vec2 v = textureLod(uSwirl, q, 0.0).xy;
    v = textureLod(uSwirl, q - v * (0.5 * TURN / float(STEPS)), 0.0).xy;
    q -= v * (TURN / float(STEPS));
  }
  vec2 p = mix(uv, q, 0.8);
  vec2 bend = vec2(fbm(q, ivec2(5, 6), 4, 0.55, 3u), fbm(q, ivec2(6, 7), 4, 0.55, 41u));
  q += bend * vec2(0.030, 0.010);
  // Broad bands carry the shape; each finer layer only decorates the one above it.
  float bands = fbm(q, ivec2(3, 13), 3, 0.55, 301u);
  float strands = 0.72 * bands + 0.52 * fbm(q, ivec2(7, 44), 5, 0.60, 101u) + 0.22 * threads(q, ivec2(8, 46), 131u);
  float fine = 0.80 * fbm(q, ivec2(16, 88), 4, 0.66, 151u) + 0.30 * threads(q, ivec2(20, 96), 171u);
  float clumps = 0.55 * bands + 0.75 * fbm(p, ivec2(10, 8), 6, 0.52, 201u);
  float knots = fbm(q, ivec2(22, 48), 4, 0.62, 251u);
  outColor = vec4(strands, fine, clumps, knots) * 0.36 + 0.5;
}
#endif
