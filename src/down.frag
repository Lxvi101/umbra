#version 300 es
precision highp float;
// Halves the image with a 13-tap filter, which keeps small bright points from flickering.
uniform sampler2D uSource;
uniform vec2 uTexel;  // one source pixel
uniform vec2 uSize;   // target size
uniform float uFirst;
out vec4 outColor;
vec3 tap(vec2 uv, float x, float y) { return textureLod(uSource, uv + vec2(x, y) * uTexel, 0.0).rgb; }
vec3 calm(vec3 c) { return uFirst > 0.5 ? c / (1.0 + 0.035 * max(c.r, max(c.g, c.b))) : c; }
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 mid = calm(tap(uv, -1., -1.)) + calm(tap(uv, 1., -1.)) + calm(tap(uv, -1., 1.)) + calm(tap(uv, 1., 1.));
  vec3 e = tap(uv, 0., 0.);
  vec3 cross4 = tap(uv, 0., -2.) + tap(uv, -2., 0.) + tap(uv, 2., 0.) + tap(uv, 0., 2.);
  vec3 corner = tap(uv, -2., -2.) + tap(uv, 2., -2.) + tap(uv, -2., 2.) + tap(uv, 2., 2.);
  outColor = vec4(mid * 0.125 + calm(e) * 0.125 + calm(cross4 * 0.25) * 0.25 + calm(corner * 0.25) * 0.125, 1.0);
}
