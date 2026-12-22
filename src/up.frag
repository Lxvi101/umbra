#version 300 es
precision highp float;
// Widens a small level with a tent filter; blending adds it to the level above.
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform vec2 uSize;
uniform float uGain;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float w = float((2 - abs(x)) * (2 - abs(y))) / 16.0;
    c += textureLod(uSource, uv + vec2(x, y) * uTexel, 0.0).rgb * w;
  }
  outColor = vec4(c * uGain, 1.0);
}
