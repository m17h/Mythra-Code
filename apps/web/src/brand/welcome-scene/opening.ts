import type { Garden } from "./garden.ts";
import { type Program, program, upload } from "./gl.ts";
import { type Hero, pickHero } from "./hero.ts";
import { INSTANCE_LAYOUT, pack } from "./instances.ts";
import { VERTEX_LAYOUT } from "./meshes.ts";
import { PAPER_FRAGMENT, RIBBON_FRAGMENT, RIBBON_VERTEX } from "./opening-shaders.ts";
import { type Held, holdPencil, pencilMeshes } from "./pencils.ts";
import { GROUND_VERTEX } from "./shaders.ts";
import { drawSketch, PAINT, type PencilName, RIBBON_LAYOUT } from "./sketch.ts";
import { DRAWN, type Score, WAKES_AT } from "./timeline.ts";

/** The texture unit the drawing lives on. */
export const SKETCH_UNIT = 3;
const NAMES = Object.keys(DRAWN) as PencilName[];

/**
 * How the scene opens: a flower drawn in graphite on the app's own canvas colour, then coloured in.
 * The drawing is a picture the size of the canvas. The real flower first appears wearing it, line on
 * line, so it can turn real and be looked at from anywhere while the bunch grows up round it.
 */
export function buildOpening(gl: WebGL2RenderingContext, garden: Garden) {
  const ribbon = program(gl, RIBBON_VERTEX, RIBBON_FRAGMENT);
  const paper = program(gl, GROUND_VERTEX, PAPER_FRAGMENT);
  const hero = pickHero(garden);
  const { ribbons, tracks } = drawSketch(hero);
  const lines = upload(gl, ribbons, RIBBON_LAYOUT);
  const things = hero.things.map(({ kind, mesh, sketch, one }) => ({
    kind,
    one,
    thing: upload(gl, mesh, VERTEX_LAYOUT, one, sketch),
  }));

  const { shaft, lead } = pencilMeshes();
  const wood = [0.72, 0.46, 0.25] as const;
  const pencils = NAMES.map((name) => {
    const { body, lead: core } = PAINT[name];
    const one = { to: [0, 0, 0], size: [1, 1, 1] } as const;
    const made = (mesh: typeof shaft, colour: typeof body, gloss: number) =>
      upload(gl, mesh, VERTEX_LAYOUT, {
        data: pack([{ ...one, colour, gloss, second: wood }]),
        layout: INSTANCE_LAYOUT,
      });
    return { name, parts: [made(shaft, body, 0.3), made(lead, core, 0.1)] };
  });

  const picture = gl.createTexture();
  const target = gl.createFramebuffer();
  let size = "";
  const fit = (width: number, height: number) => {
    if (size === `${width} ${height}`) return;
    size = `${width} ${height}`;
    gl.activeTexture(gl.TEXTURE0 + SKETCH_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    // biome-ignore format: one call
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0);
  };

  /** What of the drawing is there at `t`, into its picture. */
  function sketch(t: number, width: number, height: number, dark: boolean) {
    fit(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    ribbon.use();
    gl.uniform1f(ribbon.at("uAspect"), width / height);
    gl.uniform1f(ribbon.at("uTime"), t);
    // On a dark canvas graphite shows as it does on black paper: by its silver.
    gl.uniform3fv(ribbon.at("uGraphite"), dark ? [0.8, 0.79, 0.78] : [0.2, 0.2, 0.23]);
    lines.draw();
    gl.disable(gl.BLEND);
  }

  /** Lays the drawing and the pencils' shadows over the ground. */
  function lay(t: number, s: Score, aspect: number, dark: boolean, blank: WebGLVertexArrayObject) {
    const held = NAMES.map((name) => holdPencil(name, tracks[name], t));
    paper.use();
    gl.uniform1i(paper.at("uSketch"), SKETCH_UNIT);
    gl.uniform1f(paper.at("uAspect"), aspect);
    gl.uniform1f(paper.at("uShown"), s.sketch);
    gl.uniform1f(paper.at("uDark"), dark ? 1 : 0);
    const tips = held.flatMap((it) => (it ? [...it.tip, it.lift, s.sketch] : [0, 0, 0, 0]));
    gl.uniform4fv(paper.at("uTip"), tips);
    gl.uniform2fv(
      paper.at("uLean"),
      held.flatMap((it) => it?.lean ?? [1, 0]),
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(blank);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    return held;
  }

  /** The pencils, with the scene's own light on them: `p` is ready to draw things. */
  function hold(p: Program, held: readonly (Held | null)[], kind: number) {
    gl.uniform4f(p.at("uStage"), 1, 0, 1, 0);
    gl.uniform1i(p.at("uKind"), kind);
    held.forEach((it, i) => {
      if (!it) return;
      gl.uniformMatrix4fv(p.at("uModel"), false, it.model);
      for (const part of pencils[i]?.parts ?? []) part.draw();
    });
  }

  return {
    things,
    sketch,
    lay,
    hold,
    awake: (t: number) => t >= WAKES_AT,
    /** The leaves are held up beside the flower, and go down to their own places. */
    slid:
      ({ at, held, size }: Hero["things"][number]["one"]) =>
      (s: Score) => {
        const left = 1 - s.slide;
        const k = 1 + (size - 1) * left;
        const to = (i: 0 | 1 | 2) => at[i] * (1 - k) + held[i] * left;
        // biome-ignore format: one column a line
        return new Float32Array([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, to(0), to(1), to(2), 1]);
      },
  };
}
