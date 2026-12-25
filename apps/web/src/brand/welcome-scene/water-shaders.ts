import { HEAD } from "./shaders.ts";

/** How many drops the click throws up, and how many places can be hit in one step: its own, and theirs. */
export const DROPS = 9;
export const HITS = DROPS + 1;

/** One step of the water: a height field that waves run over, as on a real pond.
 *  r: height, g: how fast it rises, ba: its slope. Lengths are CSS pixels. */
export const STEP_FRAGMENT = `${HEAD}
uniform sampler2D uField;
uniform float uCell, uMargin, uDt;
uniform float uSpeed, uDrag, uThick;  // the waves' pace, how fast they die down, how fast the small ones do
uniform vec4 uStick;                  // the stick's way through the water in this step
uniform vec2 uStir;                   // how hard it pushes, how wide it is
uniform vec4 uHits[${HITS}];         // where, how hard, how wide
out vec4 next;
// Pushes down in the middle and up round it, so no water comes or goes.
float push(float d, float wide) {
  float k = d * d / (wide * wide);
  return (1.0 - k) * exp(-k);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uField, 0) - 1;
  #define F(x, y) texelFetch(uField, clamp(at + ivec2(x, y), ivec2(0), last), 0)
  vec4 c = F(0, 0), e = F(1, 0), w = F(-1, 0), n = F(0, 1), s = F(0, -1);
  // Nine points, so a ring comes out round and not square.
  vec2 bend = (4.0 * (e.rg + w.rg + n.rg + s.rg)
    + F(1, 1).rg + F(-1, 1).rg + F(1, -1).rg + F(-1, -1).rg - 20.0 * c.rg) / 6.0;
  float pace = uSpeed / uCell;
  float v = c.g + uDt * pace * pace * bend.r + uThick * bend.g;
  v *= exp(-uDrag * uDt);

  vec2 here = (gl_FragCoord.xy - uMargin) * uCell;
  vec2 way = uStick.zw - uStick.xy;
  float along = clamp(dot(here - uStick.xy, way) / max(dot(way, way), 1e-4), 0.0, 1.0);
  v -= uStir.x * push(length(here - uStick.xy - way * along), uStir.y);
  for (int i = 0; i < ${HITS}; i++)
    if (uHits[i].z != 0.0) v -= uHits[i].z * push(length(here - uHits[i].xy), uHits[i].w);

  float h = (c.r + uDt * v) * exp(-0.3 * uDt);
  // The field goes on past the window, where the waves run out instead of coming back.
  vec2 room = min(gl_FragCoord.xy, vec2(last + 1) - gl_FragCoord.xy);
  float open = smoothstep(0.0, uMargin, min(room.x, room.y));
  next = vec4(h * mix(0.93, 1.0, open), v * mix(0.86, 1.0, open), vec2(e.r - w.r, n.r - s.r) / (2.0 * uCell));
}`;

/** The sheet of paper the scene starts on, seen through the water, with the words lying under it. */
export const WATER_FRAGMENT = `${HEAD}
in vec2 vAt;
uniform sampler2D uField, uPaper, uWords;
uniform vec2 uSize;                   // the window, in CSS pixels
uniform float uCell, uMargin;
uniform float uWaves, uDepth;         // how much of the waves is left, and of the water's own colour
uniform vec4 uLabel;                  // where the words lie: a corner, and their size
uniform vec3 uInk;
uniform vec4 uWash;                   // where the click hit, how far its first ring is, how much of the words shows
uniform vec4 uDrops[${DROPS}];        // where, how big, how high
uniform float uDark;
out vec4 colour;

// Smooth between the field's points, slopes too: a straight blend would show its grid in every glint.
vec4 field(vec2 px) {
  vec2 size = vec2(textureSize(uField, 0));
  vec2 at = px / uCell + uMargin - 0.5;
  vec2 i = floor(at), f = at - i;
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1, g1 = 1.0 - g0;
  vec2 a = (i - 0.5 + w1 / g0) / size;
  vec2 b = (i + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * texture(uField, a) + g1.x * texture(uField, vec2(b.x, a.y)))
    + g1.y * (g0.x * texture(uField, vec2(a.x, b.y)) + g1.x * texture(uField, b));
}
float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1137));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 43.7);
}
float cloud(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
}
// What lies under the water at a place: the paper, and light that has come down through it.
vec3 under(vec2 px) {
  vec3 paper = texture(uPaper, clamp(px / uSize, 0.0, 1.0)).rgb;
  vec2 p = px / 210.0;
  p += 0.7 * vec2(cloud(p * 0.7 + 3.0), cloud(p * 0.7 + 11.0));
  float light = 0.65 * cloud(p) + 0.35 * cloud(p * 2.1 + 5.0) - 0.5;
  vec2 off = px / uSize - vec2(0.42, 0.6);
  float deep = smoothstep(0.1, 0.95, length(off * vec2(1.0, 0.8)));
  vec3 day = paper * (vec3(0.957, 0.968, 0.977) - deep * vec3(0.04, 0.03, 0.02) + light * vec3(0.016, 0.013, 0.01));
  vec3 night = paper * vec3(0.88, 0.97, 1.06) + vec3(0.004, 0.009, 0.014) * (1.4 - 1.8 * deep) + light * vec3(0.005, 0.007, 0.01);
  vec3 wet = mix(paper, mix(day, night, uDark), uDepth);

  vec2 on = (px - uLabel.xy) / uLabel.zw;
  if (uWash.w > 0.0 && all(greaterThan(on, vec2(0.0))) && all(lessThan(on, vec2(1.0)))) {
    float a = texture(uWords, vec2(on.x, 1.0 - on.y)).a * uWash.w;
    // The first ring takes the words with it.
    a *= smoothstep(-30.0, 70.0, distance(px, uWash.xy) - uWash.z);
    wet = mix(wet, uInk, a);
  }
  return wet;
}
void main() {
  vec2 px = (vAt * 0.5 + 0.5) * uSize;
  vec4 f = field(px) * uWaves;
  vec2 slope = f.ba;
  // Bent less and less as it gets steep: right under the stick the words would come apart.
  vec3 c = under(px - slope * 34.0 / (1.0 + 2.4 * length(slope)));

  // The light is up on the left, as it is over the drawing.
  float lit = dot(slope, normalize(vec2(1.0, -1.05)));
  float steep = dot(slope, slope);
  // A crest gathers the light on the paper under it, and a hollow spreads it.
  float glow = clamp(f.r * 0.035, -0.5, 0.5);
  vec3 normal = normalize(vec3(-slope * 2.2, 1.0));
  float glint = pow(max(dot(normal, normalize(vec3(-0.36, 0.38, 1.0))), 0.0), 90.0);
  float still = pow(normalize(vec3(-0.36, 0.38, 1.0)).z, 90.0);
  glint = max(glint - still, 0.0);
  float shade = lit * 0.95 + glow;
  shade /= 1.0 + abs(shade) * 0.9;
  vec3 day = c * (1.0 + min(shade, 0.0) * vec3(0.62, 0.47, 0.36)) + max(shade, 0.0) * 0.14 + glint * 0.5;
  day -= steep * vec3(0.16, 0.11, 0.07) * c;
  vec3 night = c * (1.0 + min(shade, 0.0) * 0.9) + max(shade, 0.0) * vec3(0.17, 0.2, 0.235) + glint * vec3(0.4, 0.44, 0.48);
  c = mix(day, night, uDark);

  for (int i = 0; i < ${DROPS}; i++) {
    vec4 drop = uDrops[i];
    if (drop.z <= 0.0) continue;
    // Its shadow falls to the right, as the pencils' do, and meets it as it lands.
    float far = distance(px, drop.xy + vec2(0.35, -0.3) * drop.w);
    float soft = drop.z * 0.5 + drop.w * 0.16;
    c *= 1.0 - mix(0.2, 0.5, uDark) * (1.0 - smoothstep(drop.z - soft, drop.z + soft, far)) / (1.0 + drop.w * 0.02);
    vec2 on = (px - drop.xy) / drop.z;
    float r = length(on);
    if (r > 1.3) continue;
    float edge = 1.0 - smoothstep(1.0 - 1.2 / drop.z, 1.0 + 0.6 / drop.z, r);
    // A ball of water shows what's behind it upside down, darkest at its rim.
    vec3 ball = under(drop.xy - on * drop.z * 1.7);
    float rim = smoothstep(0.45, 1.0, r);
    float back = smoothstep(0.1, 1.0, dot(on, vec2(0.68, -0.73)));
    ball = mix(ball * (1.0 - rim * vec3(0.4, 0.31, 0.24)) + back * 0.08, ball * 1.15 + rim * vec3(0.12, 0.15, 0.18) + back * vec3(0.18, 0.22, 0.26), uDark);
    ball += (1.0 - smoothstep(0.08, 0.3, distance(on, vec2(-0.36, 0.4)))) * mix(0.6, 0.75, uDark);
    c = mix(c, ball, edge);
  }
  // A dark or pale slope has too few steps in 8 bits, and would show them as bands.
  c += (hash(gl_FragCoord.xy) - 0.5) * uDepth / 255.0;
  colour = vec4(c, 1.0);
}`;
