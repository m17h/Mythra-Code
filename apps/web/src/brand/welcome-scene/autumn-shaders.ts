import { HEAD, LIGHT, RAMP } from "./shaders.ts";
import { GUST_AT } from "./timeline.ts";

/**
 * An autumn leaf: it drops into place turning, lies there, shivers as the gust nears, and is blown away
 * to the right. Its flight is worked out from the seconds since the gust took it, so any moment can be drawn.
 */
export const AUTUMN_VERTEX = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aTint;   // how near the edge, side, stalk
layout(location = 3) in vec4 iChance; // xyz: its own luck, 0..1
layout(location = 4) in vec4 iTo;     // xyz: where its middle lies; w: seconds after the gust starts that it goes
layout(location = 5) in vec4 iSize;   // width, curl, length; w: yaw
layout(location = 6) in vec4 iTilt;   // xy: lean; z: when it lands; w: how far it has turned
layout(location = 7) in vec4 iColA;   // w: gloss
layout(location = 8) in vec4 iColB; // w: how much of its stalk it has kept
uniform mat4 uView;
uniform float uIn, uTime, uAspect;
out vec3 vWorld, vNormal, vTint;
out vec2 vLeaf;
out vec4 vColA, vColB;
out vec3 vChance;
flat out float vTurned;
${RAMP}
mat3 about(vec3 a, float angle) {
  float c = cos(angle), s = sin(angle), k = 1.0 - c;
  return mat3(
    a.x * a.x * k + c, a.y * a.x * k + a.z * s, a.z * a.x * k - a.y * s,
    a.x * a.y * k - a.z * s, a.y * a.y * k + c, a.z * a.y * k + a.x * s,
    a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, a.z * a.z * k + c);
}
mat3 lean(vec2 tilt, float yaw) {
  vec3 up = normalize(vec3(tilt.x, 1.0, tilt.y));
  vec3 f = vec3(sin(yaw), 0.0, cos(yaw));
  vec3 z = normalize(f - up * dot(f, up));
  return mat3(cross(up, z), up, z);
}
void main() {
  float down = ramp(uIn, iTilt.z, 0.4);
  float gone = uTime - ${GUST_AT.toFixed(2)} - iTo.w;
  float fly = max(gone, 0.0);
  vec3 r = iChance.xyz, d = r * 2.0 - 1.0;
  vec3 q = aTint.z > 0.5 ? mix(vec3(0.0, aPos.y, 0.04), aPos, iColB.w) : aPos;
  vec3 p = (q - vec3(0.0, 0.0, 0.45)) * iSize.xyz;
  vec3 n = aNormal / iSize.xyz;
  // Flapping in the air: the tip and the stalk beat together.
  float beat = sin(fly * (11.0 + 6.0 * r.y) + r.x * 6.3) * min(1.0, fly * 4.0);
  p.y += beat * p.z * p.z / iSize.z * 0.7;
  n.z -= beat * p.z * 1.4 / iSize.z * n.y;

  // Falling in: a loose turn that ends flat.
  float high = 1.0 - smoothstep(0.0, 1.0, down);
  mat3 turn = lean(iTilt.xy + d.xy * high * 1.3, iSize.w + d.z * high * 2.6);
  vec3 at = iTo.xyz + vec3(d.x * 0.35, 1.5 + r.y, d.y * 0.35) * high * high;

  // The gust gets under its near side first, then rolls it over and over as it goes.
  float shiver = smoothstep(-0.55, 0.0, gone) * (1.0 - smoothstep(0.0, 0.2, gone));
  float roll = shiver * (0.1 + 0.1 * sin(uTime * 31.0 + r.x * 40.0));
  float spun = fly * fly / (fly + 0.22);              // it takes a moment to get going
  roll += spun * (4.5 + 6.5 * r.y);
  vec3 axis = normalize(vec3(d.x * 0.55, d.z * 0.5, -1.0));
  turn = about(vec3(0.0, 1.0, 0.0), spun * d.y * 4.0) * about(axis, roll) * turn;
  float fast = (10.5 + 4.0 * r.z) * max(1.0, uAspect / 1.78);
  at.x += fast * fly * fly / (fly + 0.45);
  at.y += shiver * 0.03 + (0.7 + 3.0 * r.x * r.x) * (1.0 - exp(-2.6 * fly)) + 0.28 * sin(fly * (5.0 + 3.0 * r.z) + r.y * 6.3) * min(1.0, fly * 3.0);
  at.z += (d.y * 1.1 - 0.5) * fly * fly / (fly + 0.5) + 0.3 * sin(fly * (4.0 + 3.0 * r.x)) * d.z;

  float grown = smoothstep(0.0, 0.45, down);
  vWorld = at + turn * p * grown;
  vNormal = turn * n;
  vTint = aTint;
  vLeaf = aPos.xz;
  vColA = iColA;
  vColB = iColB;
  vChance = r;
  vTurned = iTilt.w;
  gl_Position = grown <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : uView * vec4(vWorld, 1.0);
}`;

export const AUTUMN_FRAGMENT = `${HEAD}
in vec3 vWorld, vNormal, vTint, vChance;
in vec2 vLeaf;
in vec4 vColA, vColB;
flat in float vTurned;
uniform int uShape;                   // maple, oak, beech
out vec4 colour;
${LIGHT}
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 9437.31); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
// A main vein, tapering, and the small ones that leave it.
vec2 vein(vec2 p, vec2 from, vec2 to) {
  vec2 a = to - from;
  float l = length(a), s = clamp(dot(p - from, a) / (l * l), 0.0, 1.0);
  float d = length(p - from - a * s);
  float soft = fwidth(p.x) + fwidth(p.y);
  float main = 1.0 - smoothstep(0.0, 0.007 + soft, d - 0.012 * (1.0 - s * 0.8));
  float side = abs(fract((s * l - d * 0.9) * 9.0) - 0.5) / 9.0;
  float fine = (1.0 - smoothstep(0.0, 0.004 + soft, side - 0.003)) * (1.0 - smoothstep(0.05, 0.03 + 0.3 * l, d));
  return vec2(main, fine * step(0.02, s) * step(s, 0.97));
}
void main() {
  vec2 p = vec2(abs(vLeaf.x), vLeaf.y);
  vec2 v = vein(p, vec2(0.0, 0.0), vec2(0.0, 0.97));
  if (uShape == 0) {
    vec2 b = vein(p, vec2(0.0, 0.05), vec2(0.53, 0.5)), c = vein(p, vec2(0.0, 0.05), vec2(0.3, 0.03));
    v = vec2(max(v.x, max(b.x, c.x)), p.y > p.x * 1.6 + 0.1 ? v.y : b.y);
  }
  // It turned from the edge inwards, unevenly, and has a few brown spots.
  float mottle = noise(vLeaf * 5.0 + vChance.xy * 40.0) * 0.6 + noise(vLeaf * 13.0 + vChance.yz * 40.0) * 0.4;
  float ripe = smoothstep(0.25, 0.95, vTint.x * 0.6 + mottle * 0.7 + vTurned - 0.5);
  vec3 c = mix(vColA.rgb, vColB.rgb, ripe);
  c *= 0.82 + 0.36 * mottle;
  c = mix(c, vec3(0.09, 0.032, 0.012), smoothstep(0.7, 0.8, noise(vLeaf * 9.0 + vChance.zx * 60.0)) * 0.55 * vChance.y);
  vec3 pale = mix(vColA.rgb * 1.25, vec3(0.95, 0.6, 0.2), 0.32);
  c = mix(c, pale, max(v.x * 0.7, v.y * 0.24));
  c = mix(c, vec3(0.2, 0.07, 0.03), vTint.z);
  // Its back is duller.
  vec3 view = normalize(uEye - vWorld);
  float under = step(dot(normalize(vNormal), view), 0.0);
  c = mix(c, mix(c, vec3(0.5, 0.26, 0.08) * (0.4 + dot(c, vec3(0.6, 0.6, 0.1))), 0.3) * 0.9, under);
  float ao = mix(0.38, 1.0, smoothstep(0.08, 0.5, vWorld.y));
  colour = vec4(srgb(lit(c, vWorld, vNormal, ao, 0.6, vColA.w * (1.0 - under * 0.7))), 1.0);
}`;
