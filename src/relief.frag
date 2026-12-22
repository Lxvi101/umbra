#version 300 es
precision highp float;
// Baked once from the gas: the landscape of the cloud layer.
//   R  height of the cloud tops
//   G  how high the shadow reaches at this spot. Everything below it is in the shade of a
//      cloud nearer the core, so one lookup tells any point in the volume how it is lit.
uniform sampler2D uGas;
uniform vec2 uSize;
out vec4 outColor;
float height(vec2 uv, float lod) {
  vec4 g = textureLod(uGas, uv, lod) - 0.5;
  return clamp(0.44 + g.r * 1.15 + g.b * 1.35 + g.g * 0.12, 0.0, 1.0);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  float here = height(uv, 0.0);
  // Towards the core. The orbit has sheared the gas by the time it is seen, so that direction
  // leans in the unsheared texture.
  const vec2 INWARD = vec2(-0.40, -1.0);
  float shadow = here;
  const int STEPS = 40;
  for (int i = 1; i <= STEPS; i++) {
    float t = float(i) / float(STEPS);
    float d = 0.115 * t * t;
    shadow = max(shadow, height(uv + INWARD * d, 1.0 + 3.0 * t) - d * 3.4);
  }
  outColor = vec4(here, shadow, 0.0, 1.0);
}
