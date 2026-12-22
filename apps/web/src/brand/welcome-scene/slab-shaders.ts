import { HEAD, LIGHT } from "./shaders.ts";

/** The mark's own pieces, cut from its paths: a circuit board, then a blueprint, then enamel. */
export const SLAB_VERTEX = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aTint;
uniform mat4 uView;
uniform vec3 uPiece[5];
out vec3 vWorld, vNormal, vLocal;
flat out int vPiece;
void main() {
  vPiece = int(aTint.x + 0.5);
  vLocal = aPos;
  vWorld = aPos + uPiece[vPiece];
  vNormal = aNormal;
  gl_Position = uView * vec4(vWorld, 1.0);
}`;

const FRONTS = `
uniform vec3 uFront;                  // board, blueprint, enamel
float sweep(vec3 p) { return clamp((p.x * 0.9 + p.z * 0.35) / 8.6 + 0.5, 0.0, 1.0); }
float drop(vec3 p) { return clamp((p.z * 0.9 - p.x * 0.4) / 8.6 + 0.5, 0.0, 1.0); }
float ring(vec3 p) { return clamp(length(p.xz - vec2(0.0, 1.33)) / 6.2, 0.0, 1.0); }
`;

export const SLAB_DEPTH_FRAGMENT = `${HEAD}
in vec3 vLocal;
${FRONTS}
void main() { if (uFront.x * 1.02 <= sweep(vLocal)) discard; }`;

export const SLAB_FRAGMENT = `${HEAD}
in vec3 vWorld, vNormal, vLocal;
flat in int vPiece;
uniform sampler2D uField;
uniform float uTime, uSheen, uCaret;
out vec4 colour;
${LIGHT}
${FRONTS}
vec3 hex(int h) {
  vec3 c = vec3(float(h >> 16 & 255), float(h >> 8 & 255), float(h & 255)) / 255.0;
  return pow(c, vec3(2.2));
}
float line(float d, float w) { float a = fwidth(d); return 1.0 - smoothstep(w - a, w + a, abs(d)); }
float rule(vec2 p, float every, float w) {
  vec2 g = abs(fract(p / every - 0.5) - 0.5) * every;
  vec2 a = fwidth(p);
  vec2 l = 1.0 - smoothstep(vec2(w) - a, vec2(w) + a, g);
  return max(l.x, l.y) * clamp(every / (6.0 * max(a.x, a.y)), 0.0, 1.0);
}
vec3 board(vec2 m, float edge) {
  int tone[5] = int[5](0x0b4a3c, 0x137a58, 0x0a5c50, 0x15805a, 0x06201c);
  vec3 c = hex(tone[vPiece]);
  float pour = step(0.5, fract((m.x + m.y) / 18.0)) * step(0.5, fract((m.x - m.y) / 18.0));
  c *= 1.0 + 0.12 * pour * smoothstep(14.0, 18.0, edge);
  if (vPiece != 4) c = mix(c, hex(0xe9c46a), line(edge - 7.0, 1.6));
  return c;
}
vec3 blueprint(vec2 m, float edge) {
  int tone[5] = int[5](0x163a78, 0x2a62b8, 0x1d4a96, 0x2f6cc4, 0xf4ead6);
  vec3 c = hex(tone[vPiece]);
  if (vPiece == 4) return c;
  vec3 ink = hex(0xdcebff);
  c = mix(c, ink, rule(m, 20.0, 0.35) * 0.13);
  c = mix(c, ink, rule(m, 100.0, 0.6) * 0.24);
  if (vPiece == 0) {
    float h = (m.x + m.y) * 0.7071;
    float g = abs(fract(h / 11.0) - 0.5) * 11.0;
    c = mix(c, ink, (1.0 - smoothstep(0.4, 0.4 + fwidth(h), g)) * 0.3 * smoothstep(9.0, 11.0, edge));
  }
  return mix(c, ink, line(edge - 8.0, 1.3) * 0.95);
}
vec3 enamel(vec2 m) {
  if (vPiece == 4) return hex(0xfff4e6) * (1.0 + uCaret);
  if (vPiece == 0) return mix(hex(0xf96a16), hex(0xd9480a), clamp(dot(m - vec2(500, 230), vec2(320, 200)) / 142400.0, 0.0, 1.0));
  if (vPiece == 2) return mix(hex(0xff7a1f), hex(0xe8480c), clamp(dot(m - vec2(430, 400), vec2(180, 440)) / 226000.0, 0.0, 1.0));
  return mix(hex(0xffc15e), hex(0xff9a2e), clamp(dot(m - vec2(170, 180), vec2(450, 520)) / 472900.0, 0.0, 1.0));
}
void main() {
  float on = uFront.x * 1.02 - sweep(vLocal);
  if (on <= 0.0) discard;
  vec2 m = vLocal.xz * 100.0 + 505.0;
  float edge = texture(uField, m / 1024.0).r;
  float blue = uFront.y * 1.03 - drop(vLocal), last = uFront.z * 1.03 - ring(vLocal);
  vec3 c = board(m, edge);
  float gloss = 0.2;
  vec3 rim = hex(0xffd98a) * exp(-on * 55.0) * step(uFront.x, 0.999);
  if (blue > 0.0) {
    c = blueprint(m, edge);
    gloss = 0.08;
    rim = hex(0xdcebff) * exp(-blue * 70.0) * step(uFront.y, 0.999);
  }
  if (last > 0.0) {
    c = enamel(m);
    gloss = 0.3;
    rim = hex(0xfff0d0) * exp(-last * 45.0) * step(uFront.z, 0.999);
    float s = (m.x + m.y * 0.38) / 1400.0 - uSheen;
    c = mix(c, vec3(1.0, 0.9, 0.68), 0.3 * exp(-s * s * 620.0));
  }
  float side = step(vNormal.y, 0.4);
  vec3 l = lit(c, vWorld, vNormal, mix(1.0, 0.72, side), 0.0, gloss) + rim;
  colour = vec4(srgb(l), 1.0);
}`;
