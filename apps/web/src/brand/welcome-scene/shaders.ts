import { LEANS } from "./cel.ts";

/**
 * The scene's shaders. Everything is lit in linear light by one sun with a shadow map and a soft sky,
 * then written as sRGB. Growing, moving, unfurling and wind happen in the vertex shader, so the
 * buffers are filled once and a frame costs JavaScript almost nothing.
 */
export const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

export const RAMP = `
float ramp(float front, float key, float width) {
  return clamp((front * (1.0 + width) - key) / width, 0.0, 1.0);
}
float smooth5(float x) { return x * x * x * (x * (x * 6.0 - 15.0) + 10.0); }
`;

/** One instanced shader for everything that grows, drifts or lies about. `uKind` picks how. */
export const THING_VERTEX = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aTint;   // along, across, part
layout(location = 3) in vec4 iFrom;   // xyz: where it starts (a flower's place in the bunch)
layout(location = 4) in vec4 iTo;     // xyz: where it belongs; w: when it sets off (a blade: when the gust gets to it)
layout(location = 5) in vec4 iSize;   // xyz; w: yaw
layout(location = 6) in vec4 iTilt;   // xy: lean; z: when it arrives; w: when it goes
layout(location = 7) in vec4 iColA;   // w: gloss
layout(location = 8) in vec4 iColB;   // w: glow
layout(location = 9) in vec2 aSketch; // where the drawing has it, half the picture's height being 1
uniform mat4 uView, uModel;
uniform vec4 uStage;                  // in, out, move
uniform float uTime;
uniform int uKind;
uniform float uAspect, uAir, uSprout, uDrawn;
uniform vec3 uSway, uFold;             // the drawn flower's pose, which it brings from its film (cel.ts)
out vec3 vWorld, vNormal, vTint;
out vec4 vColA, vColB;
out vec2 vSketch;
${RAMP}
vec2 wind(vec2 at) {
  return uAir * vec2(sin(uTime * 1.15 + at.x * 0.8 + at.y * 0.45), cos(uTime * 0.93 + at.x * 0.35 - at.y * 0.7));
}
float gust(vec2 at) {
  float g = sin(dot(at, vec2(0.75, 0.5)) - uTime * 1.9) * 0.5 + 0.5;
  return g * g;
}
// How far up its stem a flower of the bunch is, while the bunch comes up out of the paper.
float risen(vec2 head) { return smoothstep(0.0, 1.0, ramp(uSprout, length(head) / 2.55, 0.75)); }
vec3 along(vec3 root, vec3 head, float s) {
  vec3 mid = vec3(mix(root.x, head.x, 0.35), head.y * 0.62, mix(root.z, head.z, 0.35));
  return mix(mix(root, mid, s), mix(mid, head, s), s);
}
mat3 lean(vec2 tilt, float yaw) {
  vec3 up = normalize(vec3(tilt.x, 1.0, tilt.y));
  float c = cos(yaw), s = sin(yaw);
  vec3 f = vec3(s, 0.0, c);
  vec3 z = normalize(f - up * dot(f, up));
  return mat3(cross(up, z), up, z);
}
void main() {
  float arrive = ramp(uStage.x, iTilt.z, 0.34);
  float leave = ramp(uStage.y, iTilt.w, 0.26);
  float back = arrive - 1.0;
  float grow = (1.0 + 2.2 * back * back * back + 1.2 * back * back) * (1.0 - leave * leave);
  grow = max(grow, 0.0);
  float open = smoothstep(0.1, 1.0, arrive) * (1.0 - leave);
  vec3 p = aPos, n = aNormal, w;
  if (uKind == 0) {                                   // a flower head
    float m = smooth5(ramp(uStage.z, iTo.w, 0.5));
    float air = sin(3.14159 * m);
    if (aTint.z < 0.5) {                              // petals fold up into a bud
      float r = length(p.xz);
      vec2 o = p.xz / max(r, 1e-4);
      float e = (1.0 - open) * 1.25 + air * 0.28 + uFold.x + dot(o, uFold.yz);
      float c = cos(e), s = sin(e);
      p = vec3(o.x * (r * c - p.y * s), r * s + p.y * c, o.y * (r * c - p.y * s));
      float nr = dot(n.xz, o);
      n.xz += o * (nr * c - n.y * s - nr);
      n.y = nr * s + n.y * c;
    }
    vec2 blow = wind(iFrom.xz) * 0.05 * iFrom.y;
    vec3 bed = iFrom.xyz + vec3(blow.x, 0.0, blow.y) + uSway;
    if (uDrawn < 0.5 && uSprout < 1.0) bed = along(vec3(iFrom.x * 0.55, 0.0, iFrom.z * 0.55), bed, risen(iFrom.xz));
    vec3 at = mix(bed, iTo.xyz, m);
    float turn = air * 0.5;
    at.xz = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * at.xz;
    at.y += air * (0.35 + iTo.w * 0.9);
    vec2 tilt = mix(iFrom.xz * 0.36 + blow + uSway.xz * ${LEANS.toFixed(2)}, iTilt.xy + wind(iTo.xz) * 0.035, m) + wind(iTo.zx) * air * 0.3;
    mat3 r = lean(tilt, iSize.w + air * 1.4 + wind(iTo.xz).x * 0.03);
    w = at + r * (p * iSize.xyz * grow);
    n = r * n;
  } else if (uKind == 1) {                            // a leaf, lying down as it unfurls
    float pitch = mix(1.45, iTilt.x, smoothstep(0.0, 1.0, open)) + wind(iTo.xz * 1.7).x * 0.05 + uFold.x;
    p.x *= mix(0.3, 1.0, open);
    p.y += (1.0 - open) * p.z * p.z * 0.5;
    p *= iSize.xyz * grow;
    float c = cos(pitch), s = sin(pitch);
    p = vec3(p.x, p.y * c + p.z * s, p.z * c - p.y * s);
    n = vec3(n.x, n.y * c + n.z * s, n.z * c - n.y * s);
    float cy = cos(iSize.w), sy = sin(iSize.w);
    mat3 r = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
    float up = uDrawn > 0.5 ? 1.0 : risen(iTo.xz);    // the bunch's come up with its stems
    w = iTo.xyz * vec3(mix(0.6, 1.0, up), up, mix(0.6, 1.0, up)) + r * p;
    n = r * n;
  } else if (uKind == 2) {                            // a blade of grass
    // Held down by the leaves, it springs up when the gust takes them, and is bowled over by it.
    float freed = ramp(uStage.z, iTo.w, 0.5);
    float up = smoothstep(0.1, 0.75, freed) + 0.2 * sin(3.14159 * smoothstep(0.45, 1.0, freed));
    float s = p.y, h = iSize.y * grow * mix(0.18, 1.0, up);
    float g = gust(iTo.xz);
    vec2 bend = iTilt.xy + wind(iTo.xz * 1.3) * 0.09 + vec2(0.42, 0.26) * g + vec2(0.95, 0.12) * sin(3.14159 * freed);
    vec2 side = vec2(cos(iSize.w), sin(iSize.w));
    w = iTo.xyz + vec3(side.x * p.x * iSize.x, 0.0, side.y * p.x * iSize.x) * min(1.0, grow * 2.0);
    w += vec3(bend.x * s * s, s * (1.0 - 0.22 * dot(bend, bend) * s), bend.y * s * s) * h;
    n = normalize(vec3(-side.y * 0.5 + bend.x * -0.4, 1.0, side.x * 0.5 + bend.y * -0.4));
  } else if (uKind == 3) {                            // a stem, from its root to a swaying head
    vec2 blow = wind(iFrom.xz) * 0.05 * iFrom.y;
    vec3 head = iFrom.xyz + vec3(blow.x, 0.0, blow.y) + uSway;
    float thick = 1.0;
    if (uDrawn < 0.5) {                               // a thin shoot first, pointed until it's up
      float up = risen(iFrom.xz);
      grow = min(grow, 1.0) * up;
      thick = min(1.0, up * 4.0) * mix(1.0 - p.y * 0.85, 1.0, smoothstep(0.65, 1.0, up));
    }
    float s = p.y * min(grow, 1.0);
    w = along(iTo.xyz, head, s);
    w.xz += p.xz * iSize.x * thick;
  } else {                                            // a made thing: parts, tools
    float m = 1.0 - uStage.z;
    m = 1.0 - m * m * m;
    mat3 r = lean(iTilt.xy, iSize.w);
    w = mix(iFrom.xyz, iTo.xyz, m) + r * (p * iSize.xyz * min(grow, 1.0));
    w.y += (1.0 - arrive) * 0.9 + leave * 0.5;
    n = r * (n / iSize.xyz);
  }
  vec4 world = uModel * vec4(w, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * n;
  vTint = aTint;
  vColA = iColA;
  vColB = iColB;
  vSketch = vec2(aSketch.x / max(uAspect, 0.1), aSketch.y) * 0.5 + 0.5;
  if (uKind == 2) vColB.w = gust(iTo.xz);
  gl_Position = uView * world;
  if (grow <= 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

export const DEPTH_FRAGMENT = `${HEAD}
void main() {}`;

export const LIGHT = `
uniform vec3 uEye, uSun, uSunColour, uSky, uBounce;
uniform mat4 uLight;
uniform highp sampler2DShadow uShadow;
float sunlight(vec3 world, vec3 n) {
  vec3 c = (uLight * vec4(world + n * 0.045, 1.0)).xyz * 0.5 + 0.5;
  if (any(greaterThan(abs(c.xy - 0.5), vec2(0.495)))) return 1.0;
  c.z -= 0.0012;
  float t = 1.3 / float(textureSize(uShadow, 0).x);
  return 0.25 * (texture(uShadow, c + vec3(-t, -0.4 * t, 0.0)) + texture(uShadow, c + vec3(0.4 * t, -t, 0.0))
    + texture(uShadow, c + vec3(t, 0.4 * t, 0.0)) + texture(uShadow, c + vec3(-0.4 * t, t, 0.0)));
}
vec3 lit(vec3 albedo, vec3 world, vec3 normal, float ao, float thin, float gloss) {
  vec3 v = normalize(uEye - world);
  vec3 n = normalize(normal);
  if (dot(n, v) < 0.0) n = -n;
  float d = dot(n, uSun);
  float sun = sunlight(world, n);
  float front = clamp((d + 0.3 * thin) / (1.0 + 0.3 * thin), 0.0, 1.0);
  vec3 c = albedo * (mix(uBounce, uSky, n.y * 0.5 + 0.5) * ao + uSunColour * sun * front * mix(0.55, 1.0, ao));
  c += albedo * uSunColour * thin * max(-d, 0.0) * 0.75 * mix(0.35, 1.0, sun);
  float s = pow(max(dot(n, normalize(uSun + v)), 0.0), mix(14.0, 90.0, gloss));
  return c + uSunColour * sun * s * gloss * 0.55;
}
vec3 srgb(vec3 c) {
  c = max(c, 0.0);
  vec3 over = max(c - 0.8, 0.0);                      // a soft shoulder, so highlights keep their hue
  c = min(c, 0.8) + 0.2 * (1.0 - exp(-over * 3.5));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
`;

export const THING_FRAGMENT = `${HEAD}
in vec3 vWorld, vNormal, vTint;
in vec4 vColA, vColB;
in vec2 vSketch;
uniform int uKind;
uniform float uTime;
uniform float uAlive;                 // 1 but for the drawn flower, whose colour is still the drawing's
uniform sampler2D uSketch;
uniform vec3 uPaper;
out vec4 colour;
${LIGHT}
void main() {
  vec3 c = vColA.rgb;
  float ao = 1.0, thin = 0.0, gloss = vColA.w, s = vTint.x, q = vTint.y;
  if (uKind == 0) {
    if (vTint.z < 0.5) {
      float veins = 0.5 + 0.5 * cos(q * 15.0);
      c = mix(c * c * 0.75, c, smoothstep(0.0, 0.55, s));
      c = mix(c, c * 0.8, veins * 0.35 * (1.0 - s * 0.6));
      c = mix(c, sqrt(c), smoothstep(0.7, 1.0, s) * 0.3);
      ao = mix(0.42, 1.0, smoothstep(0.0, 0.7, s));
      thin = 0.8;
    } else {
      c = mix(vColB.rgb * 0.45, vColB.rgb, s) * (0.8 + 0.35 * sin(q * 61.0) * sin(s * 29.0));
      ao = mix(0.6, 1.0, s);
    }
  } else if (uKind == 1) {
    float rib = 1.0 - smoothstep(0.02, 0.09, abs(q));
    float vein = 1.0 - smoothstep(0.0, 0.22, abs(fract(s * 7.0 - abs(q) * 1.6) - 0.5));
    c = mix(c * 0.72, c, smoothstep(0.0, 0.5, s + abs(q) * 0.3));
    c = mix(c, vColB.rgb, max(rib * 0.75, vein * 0.22));
    ao = mix(0.4, 1.0, smoothstep(0.0, 0.32, vWorld.y));
    thin = 0.7;
  } else if (uKind == 2) {
    c = mix(vColB.rgb, c, smoothstep(0.05, 0.95, s)) * (1.0 + 0.3 * vColB.w * s);
    ao = mix(0.22, 1.0, s);
    thin = 0.5;
  } else if (uKind == 3) {
    ao = mix(0.35, 0.95, s);
    thin = 0.3;
  } else {
    c = mix(c, vColB.rgb, step(0.5, vTint.z));
    if (vTint.z > 1.5) c = mix(c, vec3(0.012, 0.02, 0.016), step(s, 0.46)); // a pad's drilled hole
    ao = 0.9;
  }
  vec3 l = lit(c, vWorld, vNormal, ao, thin, gloss);
  if (uKind == 4 && vColB.w > 0.0)
    l += vColA.rgb * vColB.w * (0.65 + 0.35 * sin(uTime * 5.0 + vWorld.x * 9.0));
  vec3 shown = srgb(l);
  if (uAlive < 1.0) {                                 // out from its heart, then down the stem
    float far = uKind == 0 ? (vTint.z < 0.5 ? s * 0.55 : 0.0) : uKind == 1 ? 0.45 + s * 0.3 : 0.3 + 0.7 * (1.0 - s);
    vec4 drawn = texture(uSketch, vSketch);
    float life = smoothstep(0.0, 1.0, (uAlive * 1.45 - far) / 0.45);
    // What the flower hid of its leaf and stem was never drawn, so nothing red shows on them.
    if (uKind != 0) life = max(life, smoothstep(0.0, 0.12, drawn.r - drawn.g));
    if (life <= 0.0 && drawn.a < 0.02) discard;
    shown = mix(uPaper * (1.0 - drawn.a) + drawn.rgb, shown, life);
  }
  colour = vec4(shown, 1.0);
}`;

/** Flat strips that draw themselves along their length: copper traces, ink lines, compass arcs. */
export const STRIP_VERTEX = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aLine;   // along, across (-1..1), length, when (negative: with the front)
layout(location = 2) in vec4 aInk;    // rgb, w: 1 for copper
uniform mat4 uView;
out vec3 vWorld;
out vec4 vLine, vInk;
void main() {
  vWorld = aPos;
  vLine = aLine;
  vInk = aInk;
  gl_Position = uView * vec4(aPos, 1.0);
}`;

export const STRIP_FRAGMENT = `${HEAD}
in vec3 vWorld;
in vec4 vLine, vInk;
uniform vec4 uStage;
uniform float uTime, uInk;
out vec4 colour;
${RAMP}
${LIGHT}
void main() {
  float drawn = vLine.w < 0.0 ? uStage.x : ramp(uStage.x, vLine.w, 0.4);
  float gone = vLine.w < 0.0 ? uStage.y : ramp(uStage.y, vLine.w, 0.25);
  float u = vLine.x / vLine.z;
  if (u > drawn || u < gone || drawn <= 0.0) discard;
  float tip = exp(-(drawn - u) * vLine.z * 5.0) * step(drawn, 0.999);
  if (vInk.w > 0.5) {
    vec3 n = vec3(0.0, 1.0, 0.0);
    vec3 l = lit(vInk.rgb * (1.0 - 0.35 * vLine.y * vLine.y), vWorld, n, 1.0, 0.0, 0.35);
    float run = fract(uTime * 0.55 + vLine.z * 7.31) * (vLine.z + 1.6) - 0.8;
    float d = vLine.x - run;
    l += vec3(1.0, 0.82, 0.42) * (exp(-d * d * 26.0) * 1.5 + tip * 2.0);
    colour = vec4(srgb(l), 1.0);
  } else {
    float soft = fwidth(vLine.y);
    colour = vec4(srgb(vInk.rgb * uInk), 0.9 * (1.0 - smoothstep(1.0 - soft, 1.0, abs(vLine.y))));
  }
}`;

/** Drafted glyphs on the pieces, and the pollen in the air. */
export const SPRITE_VERTEX = `${HEAD}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 iPlace;  // xyz, size
layout(location = 2) in vec4 iLook;   // cell (-1: pollen), turn, arrive key, leave key
uniform mat4 uView;
uniform vec4 uStage;
uniform vec3 uRight, uUp;
uniform float uTime;
out vec2 vUv;
out float vAlpha;
flat out float vCell;
${RAMP}
void main() {
  vCell = iLook.x;
  vec3 at = iPlace.xyz;
  float shown = ramp(uStage.x, iLook.z, 0.2) * (1.0 - ramp(uStage.y, iLook.w, 0.12));
  if (vCell < 0.0) {
    float t = uTime * 0.16 + iLook.y;
    at += vec3(sin(t * 2.1 + iLook.z * 40.0), 0.0, cos(t * 1.7 + iLook.z * 23.0)) * 0.5;
    at.y = mod(at.y + uTime * 0.12, 3.6);
    float life = at.y / 3.6;
    vAlpha = uStage.x * sin(life * 3.14159) * (0.5 + 0.5 * sin(t * 9.0));
    vUv = aCorner;
    at += (uRight * aCorner.x + uUp * aCorner.y) * iPlace.w;
  } else {
    float c = cos(iLook.y), s = sin(iLook.y);
    vec2 o = mat2(c, s, -s, c) * aCorner * iPlace.w * mix(0.6, 1.0, shown);
    at.xz += o;
    vAlpha = shown;
    vUv = vec2((mod(vCell, 4.0) + aCorner.x * 0.5 + 0.5) / 4.0, (floor(vCell / 4.0) + aCorner.y * 0.5 + 0.5) / 4.0);
  }
  gl_Position = uView * vec4(at, 1.0);
}`;

export const SPRITE_FRAGMENT = `${HEAD}
in vec2 vUv;
in float vAlpha;
flat in float vCell;
uniform sampler2D uGlyphs;
uniform vec4 uPollen;
out vec4 colour;
void main() {
  if (vCell < 0.0) {
    float r = dot(vUv, vUv);
    colour = vec4(uPollen.rgb, uPollen.a * vAlpha * exp(-r * 4.5) * step(r, 1.0));
  } else {
    colour = vec4(0.9, 0.95, 1.0, texture(uGlyphs, vUv).a * vAlpha);
  }
}`;

/** The seamless ground: the app's own canvas colour, a pool of warm light, and the shadows. */
export const GROUND_VERTEX = `${HEAD}
out vec2 vAt;
void main() {
  vAt = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(vAt, 1.0, 1.0);
}`;

export const GROUND_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform vec3 uForward, uRight, uUp;   // right and up are scaled to the lens
uniform float uShift;
uniform vec3 uGround, uPool, uShade;
uniform vec3 uGlow;                   // the haze behind the bunch, the shade under the mark, the turf
uniform sampler2D uField;
uniform float uDay;                   // the light and the shadows, once it's no longer paper
out vec4 colour;
${RAMP}
${LIGHT}
void main() {
  vec3 dir = uForward + uRight * vAt.x + uUp * (vAt.y - uShift);
  float haze = exp(-dot(vAt * vec2(0.8, 1.0), vAt * vec2(0.8, 1.0)) * 1.6) * uGlow.x;
  vec3 c = uGround;
  float pool = haze;
  pool *= uDay;
  if (dir.y < -0.0005) {
    vec3 w = uEye - dir * (uEye.y / dir.y);
    float r = length(w.xz);
    float near = 1.0 - smoothstep(4.0, 9.0, r);
    pool = max(pool, exp(-r * r / 22.0) * uDay);
    float shade = (1.0 - sunlight(w, vec3(0.0, 1.0, 0.0))) * near * uDay;
    float edge = texture(uField, (w.xz * 100.0 + 505.0) / 1024.0).r;
    float contact = exp(-max(0.0, -edge) / 16.0) * uGlow.y * near;
    c = mix(c, uPool, pool);
    // Turf comes out from the caret with the grass, so no pale ground shows between the blades.
    float turf = ramp(uGlow.z, clamp(length(w.xz - vec2(0.0, 1.33)) / 6.2, 0.0, 1.0), 0.3);
    c = mix(c, vec3(0.03, 0.075, 0.015), turf * smoothstep(0.0, 6.0, edge));
    c *= mix(vec3(1.0), uShade, clamp(shade * 0.85 + contact * 0.4, 0.0, 1.0));
  } else {
    c = mix(c, uPool, pool);
  }
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  vec3 s = mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  colour = vec4(s + grain * pool * 1.6 / 255.0, 1.0);
}`;
