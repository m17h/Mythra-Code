import { HEAD } from "./shaders.ts";

/** The drawing at the start: pencil lines on paper, and the paper with the pencils' shadows. */
const TOOTH = `
float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1137));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 43.7);
}
float bumps(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
}
// The tooth of drawing paper: pencil catches its peaks and leaves its hollows.
float tooth(vec2 at) {
  return bumps(at * 300.0) * 0.6 + bumps(at.yx * 160.0 + 7.0) * 0.4;
}
`;

export const RIBBON_VERTEX = `${HEAD}
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aLine;   // across (-1..1), when
layout(location = 2) in vec4 aInk;    // rgb (graphite: below 0), how hard it presses
uniform float uAspect;
out vec2 vAt, vLine;
out vec4 vInk;
void main() {
  vAt = aPos;
  vLine = aLine;
  vInk = aInk;
  gl_Position = vec4(aPos.x / uAspect, aPos.y, 0.0, 1.0);
}`;

export const RIBBON_FRAGMENT = `${HEAD}
in vec2 vAt, vLine;
in vec4 vInk;
uniform float uTime;
uniform vec3 uGraphite;
out vec4 colour;
${TOOTH}
void main() {
  if (vLine.y > uTime) discard;
  float across = abs(vLine.x);
  float grain = tooth(vAt);
  float hard = vInk.w * (1.0 - across * across * 0.55);
  // A soft film everywhere it goes, and the peaks of the tooth on top.
  float a = mix(smoothstep(grain - 0.3, grain + 0.35, hard), 1.0, 0.45 * hard);
  a *= (1.0 - smoothstep(0.72, 1.0, across)) * (0.5 + 0.5 * vInk.w);
  vec3 ink = vInk.x < 0.0 ? uGraphite : vInk.rgb * (0.9 + 0.2 * grain);
  colour = vec4(ink * a, a);
}`;

/** Over the ground: the drawing, then the soft shadow each pencil throws on the paper. */
export const PAPER_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform sampler2D uSketch;
uniform float uAspect, uShown, uDrawn, uDark;
uniform vec4 uTip[4];                 // where a pencil's tip is, how far it's lifted, how dark its shadow
uniform vec2 uLean[4];
out vec4 colour;
${TOOTH}
void main() {
  vec2 at = vec2(vAt.x * uAspect, vAt.y);
  vec4 c = texture(uSketch, vAt * 0.5 + 0.5) * uDrawn;
  float shade = 0.0;
  for (int i = 0; i < 4; i++) {
    if (uTip[i].w <= 0.0) continue;
    // The light is up on the left, so the shadow falls to the right, further the higher the pencil is.
    vec2 from = uTip[i].xy + vec2(0.35, -0.3) * uTip[i].z;
    vec2 along = normalize(uLean[i] + vec2(0.42, -0.36)) * 1.15;
    float k = clamp(dot(at - from, along) / dot(along, along), 0.0, 1.0);
    float d = length(at - from - along * k);
    float soft = 0.014 + 0.07 * k + uTip[i].z * 0.14;
    float wide = 0.034 * min(1.0, k * 9.0);
    shade = max(shade, uTip[i].w * (1.0 - smoothstep(wide - soft * 0.4, wide + soft, d)) * mix(1.0, 0.2, k) / (1.0 + uTip[i].z * 5.0));
  }
  shade *= mix(0.24, 0.55, uDark);
  float a = c.a + (1.0 - c.a) * shade;
  colour = vec4(c.rgb * (1.0 - shade), a);
  // The paper's own tooth, hardly there.
  float rough = (tooth(at) - 0.5) * uShown * mix(0.02, 0.026, uDark);
  colour += rough > 0.0 ? vec4(uDark * rough) * vec4(1.0, 1.0, 1.0, 0.0) : vec4(0.0, 0.0, 0.0, -rough);
}`;
