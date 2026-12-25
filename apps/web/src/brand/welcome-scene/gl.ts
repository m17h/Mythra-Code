/** The little WebGL2 the scene needs: programs, meshes, instance buffers, matrices. */
export type Vec3 = readonly [number, number, number];

export interface Program {
  use(): void;
  at(name: string): WebGLUniformLocation | null;
  remove(): void;
}

/** Starts compiling at once and asks for the result only in `use`, so programs compile side by side. */
export function program(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const handle = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type) as WebGLShader;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(handle, shader);
    // It goes with the program.
    gl.deleteShader(shader);
  }
  gl.linkProgram(handle);
  const places = new Map<string, WebGLUniformLocation | null>();
  let checked = false;
  return {
    use() {
      if (!checked) {
        checked = true;
        if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
          const logs = (gl.getAttachedShaders(handle) ?? []).map((s) => gl.getShaderInfoLog(s));
          throw new Error(`${gl.getProgramInfoLog(handle)}\n${logs.join("\n")}`);
        }
      }
      // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a hook
      gl.useProgram(handle);
    },
    at(name) {
      let place = places.get(name);
      if (place === undefined) {
        place = gl.getUniformLocation(handle, name);
        places.set(name, place);
      }
      return place;
    },
    remove: () => gl.deleteProgram(handle),
  };
}

export interface Mesh {
  vertices: Float32Array;
  indexes: Uint32Array;
}

export interface Drawable {
  draw(): void;
  triangles: number;
}

/** Where a mesh's drawing coordinates go, when it has them (THING_VERTEX's `aSketch`). */
const SKETCH_AT = 9;

/** Uploads a mesh (and its instances), with one float attribute per entry of `layout`, in order. */
export function upload(
  gl: WebGL2RenderingContext,
  mesh: Mesh,
  layout: readonly number[],
  instances?: { data: Float32Array; layout: readonly number[] },
  sketch?: Float32Array,
): Drawable {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  let location = 0;
  const attributes = (data: Float32Array, sizes: readonly number[], divisor: number) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    let offset = 0;
    for (const size of sizes) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, divisor);
      offset += size * 4;
      location++;
    }
    return data.length / (stride / 4);
  };
  attributes(mesh.vertices, layout, 0);
  const count = instances ? attributes(instances.data, instances.layout, 1) : 1;
  if (sketch) {
    location = SKETCH_AT;
    attributes(sketch, [2], 0);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indexes, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return {
    triangles: (mesh.indexes.length / 3) * count,
    draw() {
      gl.bindVertexArray(vao);
      if (instances)
        gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexes.length, gl.UNSIGNED_INT, 0, count);
      else gl.drawElements(gl.TRIANGLES, mesh.indexes.length, gl.UNSIGNED_INT, 0);
    },
  };
}

export const normalize = ([x, y, z]: Vec3): Vec3 => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Column-major `a · b`. */
export function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + r] ?? 0) * (b[c * 4 + k] ?? 0);
      out[c * 4 + r] = sum;
    }
  return out;
}

/** World to a camera at `eye` whose axes are `right`, `up` and `forward`. */
export function viewMatrix(eye: Vec3, right: Vec3, up: Vec3, forward: Vec3): Float32Array {
  // biome-ignore format: one column a line
  return new Float32Array([
    right[0], up[0], -forward[0], 0,
    right[1], up[1], -forward[1], 0,
    right[2], up[2], -forward[2], 0,
    -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
  ]);
}

/** A perspective lens; `shift` moves the picture up by that much of half its height. */
export function perspective(
  tanY: number,
  aspect: number,
  near: number,
  far: number,
  shift: number,
) {
  const depth = near - far;
  // biome-ignore format: one column a line
  return new Float32Array([
    1 / (tanY * aspect), 0, 0, 0,
    0, 1 / tanY, 0, 0,
    0, -shift, (far + near) / depth, -1,
    0, 0, (2 * far * near) / depth, 0,
  ]);
}

/** Half the lens's angle, as a slope: one lens for the whole scene. */
export const LENS = Math.tan((15 * Math.PI) / 180);

export interface Stand {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/** A camera looking at `aim` from `away`, `height` degrees above the ground and `turn` round it. */
export function standAt(aim: Vec3, height: number, turn: number, away: number): Stand {
  const [h, a] = [(height * Math.PI) / 180, (turn * Math.PI) / 180];
  const back: Vec3 = [Math.cos(h) * Math.sin(a), Math.sin(h), Math.cos(h) * Math.cos(a)];
  const up: Vec3 = [-Math.sin(h) * Math.sin(a), Math.cos(h), -Math.sin(h) * Math.cos(a)];
  const forward: Vec3 = [-back[0], -back[1], -back[2]];
  const eye: Vec3 = [aim[0] + back[0] * away, aim[1] + back[1] * away, aim[2] + back[2] * away];
  return { eye, right: cross(forward, up), up, forward };
}

export function orthographic(half: number, near: number, far: number): Float32Array {
  const depth = near - far;
  // biome-ignore format: one column a line
  return new Float32Array([
    1 / half, 0, 0, 0,
    0, 1 / half, 0, 0,
    0, 0, 2 / depth, 0,
    0, 0, (far + near) / depth, 1,
  ]);
}

/** A turn about the vertical through (x, z). */
export function turnAbout(angle: number, x: number, z: number): Float32Array {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  // biome-ignore format: one column a line
  return new Float32Array([
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    x, 0, z, 1,
  ]);
}

/** A CSS hex colour as linear light. */
export function linear(hex: number): Vec3 {
  const one = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [one((hex >> 16) & 255), one((hex >> 8) & 255), one(hex & 255)];
}
