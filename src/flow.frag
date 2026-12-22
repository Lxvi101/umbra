#version 300 es
precision highp float;
// How the pointer disturbs the gas. The disk is unrolled into (angle, log radius), where shapes
// keep their proportions, and every texel holds
//   xy  velocity of the disturbance, on top of the orbit
//   zw  how far the gas now sitting here has been pushed from its undisturbed place
// Each step carries both along with the orbit and with the disturbance itself, so a push curls
// into eddies, drifts away downstream and slowly heals.
//
// The pointer itself is a solid body in the stream: gas parts in front of it, slides past on
// both sides and closes again behind.
uniform sampler2D uPrevious;
uniform vec2 uSize;
uniform vec2 uRange;    // log radius at the inner and outer edge
uniform float uOrbit;   // orbital speed at r = 1
uniform float uDt;
uniform vec4 uStroke;   // pointer in the disk: from xy to zw
uniform vec2 uPush;     // its velocity
uniform float uBrush;   // its radius
uniform float uTouch;   // 0 when it isn't over the disk
out vec4 outColor;

const float TAU = 6.28318531;

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  float span = uRange.y - uRange.x;
  vec2 here = vec2(uv.x * TAU, uRange.x + uv.y * span);
  float orbit = uOrbit * exp(-1.5 * here.y);

  vec2 speed = textureLod(uPrevious, uv, 0.0).xy;
  vec2 from = here - (vec2(orbit, 0.0) + speed) * uDt;
  vec2 at = vec2(from.x / TAU, (from.y - uRange.x) / span);
  // A trace of blur each step keeps folds soft, so the gas never creases like cloth.
  vec2 px = 1.5 / uSize;
  vec4 s = textureLod(uPrevious, at, 0.0) * 0.92 + 0.02 * (
    textureLod(uPrevious, at + vec2(px.x, 0.0), 0.0) + textureLod(uPrevious, at - vec2(px.x, 0.0), 0.0) +
    textureLod(uPrevious, at + vec2(0.0, px.y), 0.0) + textureLod(uPrevious, at - vec2(0.0, px.y), 0.0));
  vec2 v = s.xy * exp(-uDt / 3.2);
  vec2 moved = s.zw * exp(-uDt / 9.0);

  // Gravity holds the gas tighter towards the hole: next to it, almost nothing gives.
  float firm = mix(0.16, 1.0, smoothstep(1.15, 2.05, here.y));

  if (uTouch > 0.001) {
    // Nearest point of the stroke, the short way round the disk.
    vec2 a = here - uStroke.xy, line = uStroke.zw - uStroke.xy;
    a.x -= TAU * floor(a.x / TAU + 0.5);
    line.x -= TAU * floor(line.x / TAU + 0.5);
    vec2 d = a - line * clamp(dot(a, line) / max(dot(line, line), 1e-8), 0.0, 1.0);
    float s2 = uBrush * uBrush;

    // The stream as the body feels it: the orbit, plus its own motion through the gas.
    vec2 stream = vec2(orbit * 7.0, 0.0) - uPush;
    vec2 along = stream / max(length(stream), 1e-4);
    vec2 across = vec2(-along.y, along.x);
    float x = dot(d, along), y = dot(d, across);

    // Streamlines of an ideal flow around a round body, stretched into a long tail behind.
    // A line that now passes at y came in from further inside, by this much.
    float tail = x > 0.0 ? x / 2.8 : x;
    float r2 = tail * tail + y * y;
    float part = firm * y * s2 / (r2 + 0.55 * s2) * exp(-r2 / (9.0 * s2));
    float near = exp(-r2 / (5.0 * s2));
    float grip = (1.0 - exp(-uDt * 1.1)) * near * uTouch;
    moved += across * (part - dot(moved, across)) * grip;

    // Gas dragged along flows back around the sides. Taking the curl of a soft bump gives
    // exactly that: a stream with an eddy on each flank.
    float g = exp(-dot(d, d) / s2);
    vec2 want = uPush * 0.7;
    float c = want.x * d.y - want.y * d.x;
    vec2 swirl = (want + vec2(-d.y, d.x) * (2.0 * c / s2)) * g;
    v += (swirl - v * g) * (1.0 - exp(-uDt * 1.3)) * uTouch;
  }
  // The further gas has been pushed, the harder it resists. Something this big barely yields.
  float strain = length(moved) / (0.095 * firm);
  moved += v * uDt / (1.0 + strain * strain * strain);
  // Let it rest at the rims, where the table ends.
  float rim = smoothstep(0.02, 0.24, uv.y) * (1.0 - smoothstep(0.92, 1.0, uv.y));
  outColor = vec4(v, moved) * rim;
}
