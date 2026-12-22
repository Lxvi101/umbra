#version 300 es
precision highp float;
// Smears bright light along a line. Radial: shafts streaming out of the core through the haze.
// Horizontal, run three times with growing steps: the thin streak of an anamorphic lens.
uniform sampler2D uSource;
uniform vec2 uSize;
uniform vec2 uOrigin;   // the light, 0–1
uniform vec2 uStep;     // step between taps for the streak, 0–1
uniform float uRadial;
uniform float uCut;     // light below this stays out
out vec4 outColor;
const int TAPS = 28;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  // Interleaved offsets turn banding into fine grain, which the next blur removes.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  for (int i = 0; i < TAPS; i++) {
    float t = (float(i) + jitter) / float(TAPS);
    vec2 at = uRadial > 0.5 ? mix(uv, uOrigin, t * 0.82) : uv + uStep * (t * 2.0 - 1.0) * float(TAPS) * 0.5;
    float w = uRadial > 0.5 ? exp(-t * 1.5) : exp(-abs(t * 2.0 - 1.0) * 2.6);
    vec3 c = textureLod(uSource, at, 0.0).rgb;
    float l = max(c.r, max(c.g, c.b));
    sum += c * (max(l - uCut, 0.0) / max(l, 1e-4)) * w;
    total += w;
  }
  outColor = vec4(sum / total, 1.0);
}
