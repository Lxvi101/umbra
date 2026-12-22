#version 300 es
precision highp float;
// Dust between the camera and the hole, each grain at its own depth. All of it stays tiny and
// sharp: large blurred specks would read as a macro lens and make the scene look small.
uniform vec2 uSize;     // scene size in pixels
uniform vec2 uOrigin;   // the light, 0–1
uniform float uShift;   // how far the page has scrolled
uniform float uTime;
uniform float uUnit;    // scene pixels per CSS pixel
uniform float uWind;
out vec4 vTint;
out vec3 vWay;          // direction of a streak, and how long it is for its width
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
void main() {
  vec3 a = vec3(pcg(uvec3(gl_VertexID, 11, 5))) / 4294967296.0;
  vec3 b = vec3(pcg(uvec3(gl_VertexID, 29, 83))) / 4294967296.0;
  float aspect = uSize.x / uSize.y;

  // One grain in three is caught by the wind: born near the core, it accelerates towards and
  // past the camera and smears into a streak on the way.
  if (gl_VertexID % 3 == 0) {
    float pace = mix(0.045, 0.11, a.z);
    float life = fract(uTime * pace + b.x);
    float trip = floor(uTime * pace + b.x);
    float angle = 6.2831853 * fract(a.x + trip * 0.618);
    vec2 way = normalize(vec2(cos(angle), sin(angle) * 0.62 - 0.10));
    float out0 = mix(0.05, 0.30, fract(a.y + trip * 0.377));
    float dist = out0 * exp(life * 3.1);
    vec2 p = uOrigin + way * dist * vec2(1.0 / aspect, 1.0);
    float gust = 0.55 + 0.45 * sin(uTime * 0.31 + angle);
    float length_ = clamp(dist * pace * 150.0, 1.5, 15.0);
    float width = 1.15;
    vTint = vec4(vec3(0.70, 0.84, 1.08) * smoothstep(0.0, 0.18, life) * (1.0 - smoothstep(0.72, 1.0, life))
      * (0.10 + b.y * b.y * 1.1) * uWind * gust / (1.0 + dist * dist * 2.2), 1.0);
    vWay = vec3(way, length_ / width);
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    gl_PointSize = max(length_ * 2.0 * uUnit, 3.0);
    return;
  }

  vWay = vec3(1.0, 0.0, 1.0);
  float depth = mix(0.6, 3.0, a.z);

  // Everything drifts with the orbiting gas: leftwards and slightly down, near motes faster.
  vec2 p = a.xy + uTime * vec2(-0.0052, -0.0016 + 0.002 * (b.x - 0.5)) / depth;
  p += 0.012 * vec2(sin(uTime * 0.21 + b.x * 40.0), cos(uTime * 0.17 + b.y * 40.0)) / depth;
  p.y += uShift * 0.18 / depth;
  p = fract(p) * 1.16 - 0.08;

  float far = length((p - uOrigin) * vec2(aspect, 1.0));
  float lit = 1.0 / (1.0 + far * far * 14.0);
  float tumble = 0.5 + 0.5 * sin(uTime * mix(0.5, 1.9, b.z) + b.y * 6.2831853);
  float flash = 0.10 + 0.90 * pow(tumble, 9.0);

  float radius = mix(0.6, 1.0, b.x);
  float strength = 2.2 * (0.2 + b.y * b.y * b.y);
  // Fade at the edge of the frame so nothing pops in.
  vec2 edge = smoothstep(vec2(-0.07), vec2(0.02), p) * (1.0 - smoothstep(vec2(0.98), vec2(1.07), p));
  vTint = vec4(mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.96, 0.92), b.z * 0.7) * lit * flash * strength * edge.x * edge.y, 1.0);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = max(radius * 2.0 * uUnit, 2.0) * 1.7;
}
