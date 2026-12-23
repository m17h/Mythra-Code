import { buildAutumn } from "./autumn.ts";
import { etchCircuit } from "./circuit.ts";
import { COMPASS, glyphSheet, SET_SQUARE, setTable } from "./drafting.ts";
import { plantGarden, SOWN } from "./garden.ts";
import {
  cross,
  type Drawable,
  LENS,
  linear,
  type Mesh,
  multiply,
  normalize,
  orthographic,
  type Program,
  perspective,
  program,
  standAt,
  turnAbout,
  upload,
  type Vec3,
  viewMatrix,
} from "./gl.ts";
import type { Moved } from "./hero.ts";
import { INSTANCE_LAYOUT, type Instance, pack } from "./instances.ts";
import { buildField, FIELD_SIZE, seeded } from "./mark.ts";
import {
  bladeMesh,
  boxMesh,
  drumMesh,
  flowerMeshes,
  frameMesh,
  leafMesh,
  slabMesh,
  tubeMesh,
  VERTEX_LAYOUT,
} from "./meshes.ts";
import { buildOpening, SKETCH_UNIT } from "./opening.ts";
import * as shaders from "./shaders.ts";
import { SLAB_DEPTH_FRAGMENT, SLAB_FRAGMENT, SLAB_VERTEX } from "./slab-shaders.ts";
import { STRIP_LAYOUT } from "./strips.ts";
import { breath, camera, type Score, SETTLED_AT, score } from "./timeline.ts";

export interface Look {
  dark: boolean;
  /** The canvas colour behind the scene, sRGB 0..1, so its edges melt into the app's window. */
  ground: Vec3;
}

/** Everything on the graphics card, and `draw(t)`: any moment of the scene, in any order. */
export interface Scene {
  draw(t: number, width: number, height: number, look: Look): void;
  setShadowSize(size: number): void;
  triangles: number;
}

const KIND = { flower: 0, leaf: 1, blade: 2, stem: 3, made: 4 } as const;
type Stage = readonly [arrive: number, leave: number, move: number];
interface Batch {
  thing: Drawable;
  kind: number;
  stage: (s: Score) => Stage;
  model?: (s: Score, t: number) => Float32Array;
  casts?: boolean;
  /** The flower drawn at the start: it wears the drawing until it has turned real, and has a pose. */
  moved?: (t: number) => Moved;
}

const SUN = normalize([-0.62, 1, -0.5]);
const STILL = turnAbout(0, 0, 0);
const standing = (y: number) => Float32Array.from(STILL, (v, i) => (i === 13 ? y : v));
const UNMOVED: Moved = { sway: [0, 0, 0], fold: [0, 0, 0] };
const POLLEN = 70;
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const scaled = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];

export function buildScene(gl: WebGL2RenderingContext): Scene {
  const thing = program(gl, shaders.THING_VERTEX, shaders.THING_FRAGMENT);
  const thingDepth = program(gl, shaders.THING_VERTEX, shaders.DEPTH_FRAGMENT);
  const slab = program(gl, SLAB_VERTEX, SLAB_FRAGMENT);
  const slabDepth = program(gl, SLAB_VERTEX, SLAB_DEPTH_FRAGMENT);
  const strip = program(gl, shaders.STRIP_VERTEX, shaders.STRIP_FRAGMENT);
  const sprite = program(gl, shaders.SPRITE_VERTEX, shaders.SPRITE_FRAGMENT);
  const ground = program(gl, shaders.GROUND_VERTEX, shaders.GROUND_FRAGMENT);

  const random = seeded(SOWN);
  const field = buildField();
  const garden = plantGarden(field, random);
  const autumn = buildAutumn(gl, field);
  const opening = buildOpening(gl, garden);
  const circuit = etchCircuit(field, random);
  const table = setTable(field, random);
  const flowers = flowerMeshes();
  const [leaf, box, drum] = [leafMesh(), boxMesh(), drumMesh(1)];

  const batches: Batch[] = [];
  const add = (
    mesh: Mesh,
    list: readonly Instance[],
    kind: number,
    stage: Batch["stage"],
    more?: Partial<Batch>,
  ) => {
    const instances = { data: pack(list), layout: INSTANCE_LAYOUT };
    batches.push({ thing: upload(gl, mesh, VERTEX_LAYOUT, instances), kind, stage, ...more });
  };
  const bunch = (s: Score): Stage => [s.bloom, s.flowersOut, s.gather];
  for (const kind of ["gerbera", "poppy", "dahlia", "daisy"] as const)
    add(flowers[kind], garden[kind], KIND.flower, bunch);
  for (const { kind, thing, model, moved } of opening.things)
    batches.push({
      thing,
      kind: KIND[kind],
      stage: kind === "flower" ? (s) => [1, s.flowersOut, s.gather] : (s) => [1, s.stems, 0],
      model,
      moved,
    });
  add(tubeMesh(), garden.stems, KIND.stem, (s) => [1, s.stems, 0]);
  add(leaf, garden.bedLeaves, KIND.leaf, (s) => [s.leafy, s.stems, 0]);
  add(bladeMesh(), garden.grass, KIND.blade, (s) => [s.grassIn, s.grassOut, s.gust]);
  // The caret's daisies lie on the leaves, then come down into the grass as the gust passes them.
  const lying = (s: Score) => standing(0.36 * (1 - Math.min(1, Math.max(0, s.gust * 3 - 1))));
  const caret = (s: Score): Stage => [s.leavesIn, s.grassOut, 1];
  add(flowers.daisy, garden.meadow, KIND.flower, caret, { model: lying });
  add(flowers.gerbera, garden.garland, KIND.flower, (s) => [s.garland, 0, 1]);
  add(flowers.dahlia, garden.garlandDahlias, KIND.flower, (s) => [s.garland, 0, 1]);
  add(leaf, garden.garlandLeaves, KIND.leaf, (s) => [s.garland, 0, 0]);
  const parts = (s: Score): Stage => [s.parts, s.partsOut, 1];
  add(box, circuit.boxes, KIND.made, parts);
  add(drumMesh(2), circuit.pads, KIND.made, parts, { casts: false });
  const slid = (s: Score): Stage => [s.tools > 0 ? 1 : 0, 0, s.tools];
  add(box, table.boxes, KIND.made, slid);
  add(frameMesh(SET_SQUARE, 0.23, 0.05), table.square, KIND.made, slid);
  const compass = (s: Score): Stage => [Math.min(1, s.tools * 1.4), 0, 1];
  const turning = (s: Score) => turnAbout(-s.arc * Math.PI * 2, COMPASS.x, COMPASS.z);
  add(box, table.compassBoxes, KIND.made, compass, { model: turning });
  add(drum, table.compassDrums, KIND.made, compass, { model: turning });

  const slabs = upload(gl, slabMesh(), VERTEX_LAYOUT);
  const traces = upload(gl, circuit.traces, STRIP_LAYOUT);
  const lines = upload(gl, table.lines, STRIP_LAYOUT);
  const arc = upload(gl, table.arc, STRIP_LAYOUT);
  const corners: Mesh = {
    vertices: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    indexes: new Uint32Array([0, 1, 2, 2, 1, 3]),
  };
  const motes: number[] = [];
  for (let i = 0; i < POLLEN; i++) {
    motes.push((random() - 0.5) * 9, random() * 3.6, (random() - 0.5) * 7);
    motes.push(0.018 + random() ** 3 * 0.06, -1, random() * 40, random(), 0);
  }
  const glyphs = upload(gl, corners, [2], { data: table.glyphs, layout: [4, 4] });
  const pollen = upload(gl, corners, [2], { data: new Float32Array(motes), layout: [4, 4] });
  const empty = gl.createVertexArray();

  const texture = (unit: number, shrink: number) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, shrink);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return made;
  };
  texture(1, gl.LINEAR);
  // biome-ignore format: one call
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, FIELD_SIZE, FIELD_SIZE, 0, gl.RED, gl.FLOAT, field.data);
  texture(2, gl.LINEAR_MIPMAP_LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, glyphSheet());
  gl.generateMipmap(gl.TEXTURE_2D);
  const shadow = texture(0, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  const target = gl.createFramebuffer();
  let shadowSize = 0;
  const setShadowSize = (size: number) => {
    if (size === shadowSize) return;
    shadowSize = size;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    // biome-ignore format: one call
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  setShadowSize(2048);

  const sunForward = scaled(SUN, -1);
  const sunRight = normalize(cross(sunForward, [0, 1, 0]));
  const sunView = viewMatrix(scaled(SUN, 12), sunRight, cross(sunRight, sunForward), sunForward);
  const light = multiply(orthographic(6.4, 2, 24), sunView);

  function things(p: Program, view: Float32Array, s: Score, t: number, casting: boolean) {
    p.use();
    gl.uniformMatrix4fv(p.at("uView"), false, view);
    gl.uniform1f(p.at("uTime"), t);
    gl.uniform1f(p.at("uAir"), s.air);
    gl.uniform1f(p.at("uSprout"), s.sprout);
    for (const batch of batches) {
      const [arrive, leave, move] = batch.stage(s);
      gl.uniform1f(p.at("uAlive"), batch.moved ? s.alive : 1);
      gl.uniform1f(p.at("uDrawn"), batch.moved ? 1 : 0);
      if (arrive <= 0 || leave >= 1 || (casting && batch.casts === false)) continue;
      gl.uniformMatrix4fv(p.at("uModel"), false, batch.model?.(s, t) ?? STILL);
      const { sway, fold } = batch.moved?.(t) ?? UNMOVED;
      gl.uniform3fv(p.at("uSway"), sway);
      gl.uniform3fv(p.at("uFold"), fold);
      gl.uniform4f(p.at("uStage"), arrive, leave, move, 0);
      gl.uniform1i(p.at("uKind"), batch.kind);
      batch.thing.draw();
    }
  }

  function pieces(p: Program, view: Float32Array, s: Score, t: number) {
    p.use();
    gl.uniformMatrix4fv(p.at("uView"), false, view);
    gl.uniform3fv(p.at("uPiece"), breath(t));
    gl.uniform3f(p.at("uFront"), s.board, s.blueprint, s.enamel);
    const rest = Math.max(0, t - SETTLED_AT + 0.35);
    gl.uniform1f(p.at("uSheen"), ((rest % 7.5) / 7.5) * 4.6 - 0.35);
    gl.uniform1f(p.at("uCaret"), -0.09 + 0.09 * Math.cos(rest * 2.4));
    slabs.draw();
  }

  function draw(t: number, width: number, height: number, { dark, ground: canvas }: Look) {
    const s = score(t);
    const awake = opening.awake(t);
    const drawing = s.alive < 1;
    if (drawing) opening.sketch(t, width, height, dark);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, shadowSize, shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    if (awake) things(thingDepth, light, s, t, true);
    autumn.draw(autumn.depth, light, s, t, width / height);
    if (s.board > 0) pieces(slabDepth, light, s, t);

    const look = camera(t);
    // A narrow window steps back until the mark's width fits as its height would.
    const aspect = width / height;
    const narrow = Math.max(1, 1.12 / aspect);
    const away = (6.95 / look.fill / (2 * LENS)) * (t < 0 ? 1 + (narrow - 1) * s.air : narrow);
    const { eye, right, up, forward } = standAt(
      [look.x, look.target, look.z],
      look.height,
      look.turn,
      away,
    );
    const view = multiply(
      perspective(LENS, aspect, 1, 60, look.shift),
      viewMatrix(eye, right, up, forward),
    );
    const lighting = (p: Program) => {
      p.use();
      gl.uniformMatrix4fv(p.at("uView"), false, view);
      gl.uniformMatrix4fv(p.at("uLight"), false, light);
      gl.uniform3fv(p.at("uEye"), eye);
      gl.uniform3fv(p.at("uSun"), SUN);
      gl.uniform3fv(p.at("uSunColour"), dark ? [0.92, 0.8, 0.64] : [0.82, 0.76, 0.66]);
      gl.uniform3fv(p.at("uSky"), dark ? [0.3, 0.32, 0.38] : [0.46, 0.47, 0.5]);
      gl.uniform3fv(p.at("uBounce"), dark ? [0.2, 0.15, 0.12] : [0.4, 0.35, 0.29]);
      gl.uniform1f(p.at("uInk"), dark ? 1.9 : 0.8);
      gl.uniform1i(p.at("uShadow"), 0);
      gl.uniform1i(p.at("uField"), 1);
      gl.uniform1i(p.at("uGlyphs"), 2);
      gl.uniform1f(p.at("uTime"), t);
      gl.uniform1f(p.at("uAspect"), aspect);
      gl.uniform1i(p.at("uSketch"), SKETCH_UNIT);
      gl.uniform3fv(p.at("uPaper"), canvas);
    };

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    lighting(ground);
    gl.uniform3fv(ground.at("uForward"), forward);
    gl.uniform3fv(ground.at("uRight"), scaled(right, LENS * aspect));
    gl.uniform3fv(ground.at("uUp"), scaled(up, LENS));
    gl.uniform1f(ground.at("uShift"), look.shift);
    gl.uniform3fv(ground.at("uGround"), canvas.map(toLinear));
    gl.uniform3fv(ground.at("uPool"), linear(dark ? 0x38302a : 0xfdf0dc));
    gl.uniform3fv(ground.at("uShade"), dark ? [0.2, 0.18, 0.2] : [0.56, 0.45, 0.4]);
    const low = 1 - Math.min(1, Math.max(0, (look.height - 20) / 50));
    gl.uniform3f(
      ground.at("uGlow"),
      low * 0.9,
      Math.max(s.board, s.settled),
      s.board < 1 ? s.grassIn : 0,
    );
    gl.uniform1f(ground.at("uDay"), s.light);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const held = drawing ? opening.lay(t, s, aspect, dark, empty) : [];
    gl.enable(gl.DEPTH_TEST);

    lighting(thing);
    if (awake) things(thing, view, s, t, false);
    opening.hold(thing, held, KIND.made);
    if (s.leavesIn > 0) lighting(autumn.shown);
    autumn.draw(autumn.shown, view, s, t, aspect);
    if (s.board > 0) {
      lighting(slab);
      pieces(slab, view, s, t);
    }

    const strips = (what: Drawable, arrive: number, leave: number) => {
      if (arrive <= 0 || leave >= 1) return;
      gl.uniform4f(strip.at("uStage"), arrive, leave, 0, 0);
      what.draw();
    };
    lighting(strip);
    strips(traces, s.parts, s.partsOut);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    strips(lines, s.glyphs, s.enamel);
    strips(arc, s.arc, s.enamel);
    lighting(sprite);
    gl.uniform3fv(sprite.at("uRight"), right);
    gl.uniform3fv(sprite.at("uUp"), up);
    gl.uniform4fv(sprite.at("uPollen"), dark ? [1, 0.82, 0.5, 0.75] : [0.86, 0.6, 0.2, 0.55]);
    if (s.glyphs > 0 && s.enamel < 1) {
      gl.uniform4f(sprite.at("uStage"), s.glyphs, s.enamel, 0, 0);
      glyphs.draw();
    }
    gl.uniform4f(sprite.at("uStage"), s.light, 0, 0, 0);
    pollen.draw();
    gl.depthMask(true);
  }

  return {
    draw,
    setShadowSize,
    triangles: batches.reduce((sum, b) => sum + b.thing.triangles, autumn.triangles),
  };
}
