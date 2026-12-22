#version 300 es
precision highp float;
in vec4 vTint;
in vec3 vWay;
out vec4 outColor;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.y = -q.y;
  float along = dot(q, vWay.xy), across = q.x * vWay.y - q.y * vWay.x;
  across *= vWay.z;
  float shape = exp(-(along * along * (vWay.z > 1.01 ? 3.2 : 5.0) + across * across * 5.0)) * (1.0 - smoothstep(0.85, 1.0, length(q)));
  outColor = vec4(vTint.rgb * shape, 1.0);
}
