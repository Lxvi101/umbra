#version 300 es
precision highp float;
// Baked once, one slice at a time: round billows in three dimensions, tiling every way.
//   R  cauliflower lumps on three scales      G  finer crumbs
uniform vec2 uSize;
uniform float uLayer;  // depth of this slice, 0–1
out vec4 outColor;
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
// 1 in the middle of a lump, 0 in the creases between them.
float lumps(vec3 p, int period) {
  p *= float(period);
  ivec3 cell = ivec3(floor(p));
  vec3 f = p - floor(p);
  float best = 1.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec3 o = ivec3(x, y, z);
    ivec3 c = (cell + o + period) % period;
    vec3 h = vec3(pcg(uvec3(c) + uvec3(period * 71, 13, 7))) / 4294967296.0;
    vec3 d = vec3(o) + h - f;
    best = min(best, dot(d, d));
  }
  return 1.0 - sqrt(best);
}
void main() {
  vec3 p = vec3(gl_FragCoord.xy / uSize, uLayer);
  float a = lumps(p, 4), b = lumps(p, 9), c = lumps(p, 19), d = lumps(p, 37);
  outColor = vec4(a * 0.56 + b * 0.29 + c * 0.15, b * 0.30 + c * 0.40 + d * 0.30, 0.0, 1.0);
}
