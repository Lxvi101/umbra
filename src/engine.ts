import FULLSCREEN from './fullscreen.vert?raw';
import GAS from './gas.frag?raw';
import RELIEF from './relief.frag?raw';
import PUFFS from './puffs.frag?raw';
import SCENE from './scene.frag?raw';
import DOWN from './down.frag?raw';
import FLOW from './flow.frag?raw';
import UP from './up.frag?raw';
import RAYS from './rays.frag?raw';
import MOTES_VERTEX from './motes.vert?raw';
import MOTES from './motes.frag?raw';
import GRADE from './grade.frag?raw';
import { B_MAX, cameraStart, solveGeodesics, touchDisk } from './geodesics';
import { frame, SETTLED, type View } from './view';

/**
 * Renders the black hole.
 *
 *   once        geodesics.ts solves every light path on the CPU (about 15 ms) → uPath, uEscape
 *               gas.frag bakes the turbulence of the disk → uGas, with mipmaps
 *               relief.frag bakes the height and shadows of the cloud tops → uRelief
 *               puffs.frag bakes three-dimensional billows → uPuffs
 *   per frame   flow.frag   a small fluid simulation of what the pointer does to the gas
 *               scene.frag  the haze in a quarter-size pass, then the HDR image at an adaptive resolution
 *               scene.frag  the clouds, a quarter of the rays per frame, collected over time
 *               motes       dust between the camera and the hole, added to the same image
 *               down/up     bloom pyramid
 *               rays.frag   light shafts and the anamorphic streak
 *               grade.frag  tone curve and grain at full canvas resolution
 */
export type UmbraOptions = {
  canvas: HTMLCanvasElement;
  onReady?: () => void;
  onError?: (error: Error) => void;
  onContextRestored?: () => void;
  /** Fixed scene scale and no resizing by load; used to render stills. */
  fixedScale?: number;
  /** Darken the picture behind a headline at the lower left and a menu at the top centre. */
  textShade?: boolean;
};
export type UmbraHandle = {
  destroy: () => void;
  setPlaying: (value: boolean) => void;
  /** Leave out the opening and start with everything in place. */
  skipOpening: () => void;
  /** Draw a single frame at a given time. */
  draw: (seconds: number, dt?: number) => void;
  stats: () => { scale: number; refresh: number; every: number; width: number; height: number };
};

const LEVELS = 6;
const GAS_SIZE = 2048;
const START_TIME = 40;
/** Smallest share of the canvas resolution the scene may be drawn at. */
const LOWEST = 0.4;
/** Clouds are drawn this many pixels beyond the picture, so they have settled before they enter it. */
const MARGIN = 28;
const MOTES_COUNT = 540;
/** Orbital speed of the gas at the horizon, in radians per second. */
const ORBIT = 0.34;
/** Part of the disk the pointer can stir, in horizon radii. */
const STIR_INNER = 2.2, STIR_OUTER = 24;
const STIR_RANGE = [Math.log(STIR_INNER), Math.log(STIR_OUTER)] as const;
/** Radius of the pointer's push, in CSS pixels. */
const BRUSH = 42;
/** How promptly that body follows the pointer, per second. Lower is heavier. */
const HEFT = 1.7;

type Target = { texture: WebGLTexture; fbo: WebGLFramebuffer; width: number; height: number };

export function createUmbra(options: UmbraOptions): UmbraHandle {
  const { canvas } = options;
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance',
  })!;
  if (!gl) throw new Error('WebGL 2 is not available');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
    throw new Error('No HDR render targets');
  }
  const linearFloat = !!gl.getExtension('OES_texture_float_linear');
  const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
  const parallel = gl.getExtension('KHR_parallel_shader_compile');

  // ---- Programs ------------------------------------------------------------------------
  const compile = (source: string, type: number) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const fullscreen = compile(FULLSCREEN, gl.VERTEX_SHADER);
  const link = (source: string, vertex = fullscreen) => {
    const program = gl.createProgram()!;
    const fragment = compile(source, gl.FRAGMENT_SHADER);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    const places = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      at(name: string) {
        if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
        return places.get(name)!;
      },
      check() {
        if (gl.getProgramParameter(program, gl.LINK_STATUS)) return;
        throw new Error(gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || 'Shader failed');
      },
    };
  };
  const variant = (name: string) => SCENE.replace('precision highp int;', `precision highp int;\n#define ${name}`);
  const programs = {
    gas: link(GAS),
    swirl: link(GAS.replace('precision highp float;', 'precision highp float;\n#define SWIRL_PASS')), relief: link(RELIEF), puffs: link(PUFFS),
    scene: link(SCENE),
    haze: link(variant('HAZE_PASS')), clouds: link(variant('CLOUD_PASS')), resolve: link(variant('RESOLVE_PASS')),
    flow: link(FLOW), down: link(DOWN), up: link(UP), rays: link(RAYS), grade: link(GRADE),
    motes: link(MOTES, compile(MOTES_VERTEX, gl.VERTEX_SHADER)),
  };
  const vao = gl.createVertexArray();

  // ---- Textures ------------------------------------------------------------------------
  const texture = (filter: number, wrap: number) => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  };
  const target = (width: number, height: number, format: number = gl.RGBA16F): Target => {
    const t = texture(gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { texture: t, fbo, width, height };
  };
  const release = (t: Target) => { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.fbo); };

  let path: WebGLTexture, escape: WebGLTexture, start: WebGLTexture, startOld: WebGLTexture, gasTexture: WebGLTexture, reliefTexture: WebGLTexture, puffsTexture: WebGLTexture;
  let table: ReturnType<typeof solveGeodesics>, startAngles: Float32Array;
  async function bake() {
    table = solveGeodesics();
    startAngles = new Float32Array(table.width);
    path = texture(gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, linearFloat ? gl.R32F : gl.R16F, table.width, table.height, 0, gl.RED, gl.FLOAT, table.path);
    escape = texture(gl.NEAREST, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, table.width, 1, 0, gl.RED, gl.FLOAT, table.escape);
    [start, startOld] = [0, 1].map(() => {
      const t = texture(gl.NEAREST, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, table.width, 1, 0, gl.RED, gl.FLOAT, startAngles);
      return t;
    });

    flow = [0, 1].map(() => {
      const t = target(640, 256);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      return t;
    });

    // The gas and its relief are large, so they are drawn in strips with a pause in between.
    // That keeps scrolling smooth while they load, on slow phones as well.
    const size = Math.min(GAS_SIZE, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const swirl = target(512, 512);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    into(swirl);
    gl.useProgram(programs.swirl.program);
    gl.uniform2f(programs.swirl.at('uSize'), 512, 512);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const surface = async (p: typeof programs.gas, input: WebGLTexture, name: string) => {
      const t = texture(gl.LINEAR, gl.REPEAT);
      gl.texStorage2D(gl.TEXTURE_2D, Math.log2(size) + 1, gl.RGBA8, size, size);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      const strips = 16;
      for (let i = 0; i < strips; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, size, size);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, i * size / strips, size, size / strips);
        gl.useProgram(p.program);
        bindTexture(0, input, p.at(name));
        gl.uniform2f(p.at('uSize'), size, size);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.SCISSOR_TEST);
        gl.flush();
        await new Promise(resolve => setTimeout(resolve, 6));
        if (disposed || gl.isContextLost()) return t;
      }
      gl.deleteFramebuffer(fbo);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (anisotropy) {
        const most = gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, most));
      }
      return t;
    };
    gasTexture = await surface(programs.gas, swirl.texture, 'uSwirl');
    if (!disposed) reliefTexture = await surface(programs.relief, gasTexture, 'uGas');
    release(swirl);
    if (!disposed) await billows();
  }

  /** The three-dimensional billows of the clouds, drawn slice by slice. */
  async function billows() {
    const size = 128;
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texStorage3D(gl.TEXTURE_3D, Math.log2(size) + 1, gl.RG8, size, size, size);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, axis, gl.REPEAT);
    puffsTexture = t;
    const p = programs.puffs, fbo = gl.createFramebuffer();
    for (let i = 0; i < size; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, i);
      gl.viewport(0, 0, size, size);
      gl.useProgram(p.program);
      gl.uniform2f(p.at('uSize'), size, size);
      gl.uniform1f(p.at('uLayer'), (i + 0.5) / size);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (i % 16 === 15) {
        gl.flush();
        await new Promise(resolve => setTimeout(resolve, 4));
        if (disposed || gl.isContextLost()) return;
      }
    }
    gl.deleteFramebuffer(fbo);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.generateMipmap(gl.TEXTURE_3D);
  }

  // ---- Size ----------------------------------------------------------------------------
  let scale = options.fixedScale ?? (devicePixelRatio < 1.5 ? 0.9 : 0.85);  // scene pixels per canvas pixel
  let scene: Target | undefined;
  let bloom: Target[] = [];
  let mist: Target | undefined;
  /** Cloud rays of one frame, and the picture collected from them: the current one and the last. */
  let rays: Target | undefined;
  let sky: Target[] = [];
  /** Frames collected since the picture was last thrown away. */
  let collected = 0;
  let shafts: Target[] = [];
  /** The stirred gas, unrolled to angle × log radius. Two copies, written in turn. */
  let flow: Target[] = [];
  let streaks: Target[] = [];
  let cssWidth = 1, cssHeight = 1;
  function resize() {
    const box = canvas.parentElement!;
    cssWidth = Math.max(box.clientWidth, 1);
    cssHeight = Math.max(box.clientHeight, 1);
    // More pixels than this can't be told apart in clouds and glow; the words are not part of it.
    const density = Math.min(devicePixelRatio || 1, options.fixedScale ? 3 : 1.5);
    const width = Math.round(cssWidth * density), height = Math.round(cssHeight * density);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const w = Math.max(Math.round(width * scale), 2), h = Math.max(Math.round(height * scale), 2);
    if (scene?.width === w && scene.height === h) return;
    if (scene) release(scene);
    scene = target(w, h);
    if (mist) release(mist);
    mist = target(Math.ceil(w / 4), Math.ceil(h / 4));
    if (rays) release(rays);
    sky.forEach(release);
    const wide = w + 2 * MARGIN, tall = h + 2 * MARGIN;
    rays = target(Math.ceil(wide / 2), Math.ceil(tall / 2));
    sky = [target(wide, tall), target(wide, tall)];
    collected = 0;
    // The bloom keeps one size whatever the scene scale, so its reach never changes.
    const bw = Math.max(Math.round(cssWidth / 2), 2), bh = Math.max(Math.round(cssHeight / 2), 2);
    if (bloom[0]?.width === bw && bloom[0].height === bh) return;
    [...bloom, ...shafts, ...streaks].forEach(release);
    bloom = [];
    const quarter = () => target(Math.max(bw >> 1, 2), Math.max(bh >> 1, 2));
    shafts = [quarter(), quarter()];
    streaks = [quarter(), quarter()];
    for (let i = 0; i < LEVELS; i++) {
      bloom.push(target(Math.max(bw >> i, 2), Math.max(bh >> i, 2)));
    }
  }

  // ---- Frame ---------------------------------------------------------------------------
  const bindTexture = (unit: number, t: WebGLTexture, place: WebGLUniformLocation | null) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform1i(place, unit);
  };
  const into = (t: Target | null) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t?.fbo ?? null);
    gl.viewport(0, 0, t?.width ?? canvas.width, t?.height ?? canvas.height);
  };
  const pointer = { x: 0, y: 0, on: false };
  /** The pointer as a heavy body in the gas: place and speed in the disk, size, and presence. */
  const body = { angle: 0, log: 1, turning: 0, rising: 0, size: 0.1, presence: 0 };
  let scroll = 0;
  let lastView: View | undefined;
  let ticks = 0;

  function stir(view: View, dt: number) {
    const box = pointer.on ? canvas.getBoundingClientRect() : undefined;
    const hit = box && pointer.y < box.bottom
      ? touchDisk(table, startAngles, view, pointer.x - box.left - view.x, view.y - (pointer.y - box.top), STIR_INNER, STIR_OUTER)
      : undefined;
    // From the body to the pointer, the short way round the disk.
    const reach = (h: { angle: number; log: number }) => {
      const turn = h.angle - body.angle;
      return [turn - Math.PI * 2 * Math.round(turn / (Math.PI * 2)), h.log - body.log];
    };
    if (hit && body.presence < 0.02) Object.assign(body, { angle: hit.angle, log: hit.log, turning: 0, rising: 0 });
    let pull = hit ? reach(hit) : [0, 0];
    // Crossing the edge of the hole lands on a distant part of the disk. The body can't jump
    // there: it lets go, fades, and starts again.
    const held = !!hit && Math.hypot(...pull) < 0.9;
    if (!held) pull = [0, 0];

    // A heavy mass on a soft, critically damped spring. It sets off late, trails the pointer,
    // and coasts on when it is let go.
    const spring = held ? HEFT * HEFT : 0, drag = held ? 2 * HEFT : 0.5;
    body.turning += (pull[0] * spring - body.turning * drag) * dt;
    body.rising += (pull[1] * spring - body.rising * drag) * dt;
    const from = [body.angle, body.log];
    body.angle += body.turning * dt;
    body.log = Math.min(Math.max(body.log + body.rising * dt, STIR_RANGE[0]), STIR_RANGE[1]);
    // Same size on screen wherever it is.
    if (held) {
      const size = Math.min(Math.max(BRUSH * hit.distance / view.focal / hit.r, 0.065), 0.21);
      body.size += (size - body.size) * (body.presence < 0.02 ? 1 : 1 - Math.exp(-dt * 2));
    }
    body.presence += ((held ? 1 : 0) - body.presence) * (1 - Math.exp(-dt * (held ? 0.9 : 0.8)));
    // Even a firm drag moves the gas slowly.
    const speed = Math.hypot(body.turning, body.rising);
    const push = [body.turning, body.rising].map((v) => v * 0.3 / (0.3 + speed));

    const p = programs.flow;
    gl.useProgram(p.program);
    into(flow[1]);
    bindTexture(0, flow[0].texture, p.at('uPrevious'));
    gl.uniform2f(p.at('uSize'), flow[1].width, flow[1].height);
    gl.uniform2f(p.at('uRange'), ...STIR_RANGE);
    gl.uniform1f(p.at('uOrbit'), ORBIT);
    gl.uniform1f(p.at('uDt'), dt);
    gl.uniform4f(p.at('uStroke'), from[0], from[1], body.angle, body.log);
    gl.uniform2fv(p.at('uPush'), push);
    gl.uniform1f(p.at('uBrush'), body.size);
    gl.uniform1f(p.at('uTouch'), body.presence);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    flow.reverse();
  }

  function render(time: number, dt = 0) {
    if (!scene) return;
    const view: View = frame({ width: cssWidth, height: cssHeight, time, scroll });
    const px = scene.width / cssWidth;
    // Moving the camera only changes where it joins each light path.
    [start, startOld] = [startOld, start];
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, start);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, table.width, 1, gl.RED, gl.FLOAT, cameraStart(table, view.radius, startAngles));

    if (dt > 0) stir(view, dt);

    const trace = (p: typeof programs.scene, to: Target, extra?: (p: typeof programs.scene) => void) => {
      // Pixels of this target per CSS pixel, and where the picture starts inside it.
      const clouds = to === rays || to === sky[0];
      const ratio = to === rays ? sky[0].width / to.width : 1;
      const unit = clouds ? px / ratio : to.width / cssWidth;
      const margin = clouds ? MARGIN / ratio : 0;
      gl.useProgram(p.program);
      into(to);
      bindTexture(0, path, p.at('uPath'));
      bindTexture(1, escape, p.at('uEscape'));
      bindTexture(2, gasTexture, p.at('uGas'));
      gl.uniform2f(p.at('uSize'), to.width, to.height);
      gl.uniform2f(p.at('uCenter'), view.x * unit + margin, (cssHeight - view.y) * unit + margin);
      gl.uniform1f(p.at('uFocal'), view.focal * unit);
      gl.uniform3fv(p.at('uCam'), view.camera);
      gl.uniform3fv(p.at('uRight'), view.right);
      gl.uniform3fv(p.at('uUp'), view.up);
      gl.uniform1f(p.at('uCamR'), view.radius);
      gl.uniform1f(p.at('uBMax'), B_MAX);
      gl.uniform3f(p.at('uWorld'), view.world[0] * unit, (cssHeight - view.world[1]) * unit, view.world[2] * unit);
      gl.uniform2f(p.at('uLight'), view.light[0] * unit, (cssHeight - view.light[1]) * unit);
      bindTexture(4, start, p.at('uStart'));
      gl.uniform1f(p.at('uTime'), time + START_TIME);
      gl.uniform1f(p.at('uOrbit'), ORBIT);
      gl.uniform2f(p.at('uRange'), ...STIR_RANGE);
      bindTexture(5, flow[0].texture, p.at('uFlow'));
      bindTexture(6, reliefTexture, p.at('uRelief'));
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_3D, puffsTexture);
      gl.uniform1i(p.at('uPuffs'), 7);
      gl.uniform4f(p.at('uBody'), body.angle, body.log, body.size, body.presence);
      gl.uniform1f(p.at('uGasGain'), 8.5);
      gl.uniform1f(p.at('uBlaze'), 0.9 + 4.2 * view.surge);
      gl.uniform1f(p.at('uWind'), 0.65 + 0.6 * view.surge);
      gl.uniform1f(p.at('uKindle'), view.kindle);
      gl.uniform1f(p.at('uFront'), view.front);
      gl.uniform1f(p.at('uSpark'), 1.0);
      gl.uniform1f(p.at('uTrail'), Math.min(Math.max(1.5 / unit, 1), 2) ** 2);
      gl.uniform1f(p.at('uHaze'), 0.007);
      gl.uniform1f(p.at('uRatio'), ratio);
      if (to === scene) {
        bindTexture(3, mist!.texture, p.at('uMist'));
        bindTexture(8, sky[0].texture, p.at('uClouds'));
        gl.uniform1i(p.at('uMargin'), MARGIN);
      }
      extra?.(p);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    trace(programs.haze, mist!);

    // A still has no past to build on, so it collects all its frames at once.
    const old = lastView ?? view;
    for (let i = 0; i < (dt > 0 ? 1 : options.fixedScale ? 24 : 8); i++) {
      if (dt === 0 && i === 0) collected = 0;
      // A sequence that fills the pixel evenly, however many frames it has run.
      const offset = [(0.5 + ticks * 0.7548777) % 1, (0.5 + ticks * 0.5698403) % 1] as const;
      const frameIndex = ticks % 1024;
      ticks++;
      trace(programs.clouds, rays!, p => {
        gl.uniform2f(p.at('uOffset'), ...offset);
        gl.uniform1f(p.at('uFrame'), frameIndex);
      });
      sky.reverse();
      trace(programs.resolve, sky[0], p => {
        const before = dt > 0 ? old : view;
        bindTexture(8, sky[1].texture, p.at('uClouds'));
        bindTexture(9, rays!.texture, p.at('uTrace'));
        bindTexture(10, dt > 0 ? startOld : start, p.at('uStartOld'));
        gl.uniform1f(p.at('uRatio'), sky[0].width / rays!.width);
        gl.uniform2f(p.at('uOffset'), ...offset);
        gl.uniform2f(p.at('uCenterOld'), before.x * px + MARGIN, (cssHeight - before.y) * px + MARGIN);
        gl.uniform1f(p.at('uFocalOld'), before.focal * px);
        gl.uniform3fv(p.at('uCamOld'), before.camera);
        gl.uniform3fv(p.at('uRightOld'), before.right);
        gl.uniform3fv(p.at('uUpOld'), before.up);
        gl.uniform1f(p.at('uCamROld'), before.radius);
        gl.uniform1f(p.at('uDt'), dt);
        gl.uniform1f(p.at('uBlend'), Math.max(1 / (collected + 1), // While light races over the clouds, the past is out of date sooner.
          dt > 0 ? 1 - Math.exp(-dt * (3.7 + 7 * view.opening)) : 0.04));
      });
      collected++;
    }
    lastView = view;
    trace(programs.scene, scene);

    const light = [view.light[0] / cssWidth, 1 - view.light[1] / cssHeight] as const;
    let p = programs.motes;
    gl.useProgram(p.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform2f(p.at('uSize'), scene.width, scene.height);
    gl.uniform2f(p.at('uOrigin'), ...light);
    gl.uniform1f(p.at('uShift'), scroll);
    gl.uniform1f(p.at('uTime'), time);
    gl.uniform1f(p.at('uUnit'), px);
    gl.uniform1f(p.at('uWind'), (0.75 + 0.75 * view.surge) * view.power);
    gl.drawArrays(gl.POINTS, 0, Math.round(MOTES_COUNT * Math.min(cssWidth / 1200, 1.4)));
    gl.disable(gl.BLEND);

    p = programs.down;
    gl.useProgram(p.program);
    let source = scene;
    for (let i = 0; i < LEVELS; i++) {
      into(bloom[i]);
      bindTexture(0, source.texture, p.at('uSource'));
      gl.uniform2f(p.at('uTexel'), 1 / source.width, 1 / source.height);
      gl.uniform2f(p.at('uSize'), bloom[i].width, bloom[i].height);
      gl.uniform1f(p.at('uFirst'), i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      source = bloom[i];
    }
    // Before the pyramid is folded back up, level 1 still holds only the sharp bright shapes.
    p = programs.rays;
    gl.useProgram(p.program);
    gl.uniform2f(p.at('uOrigin'), ...light);
    const smear = (from: Target, to: Target, radial: boolean, step: number, cut: number) => {
      into(to);
      bindTexture(0, from.texture, p.at('uSource'));
      gl.uniform2f(p.at('uSize'), to.width, to.height);
      gl.uniform1f(p.at('uRadial'), radial ? 1 : 0);
      gl.uniform2f(p.at('uStep'), step / cssWidth, 0);
      gl.uniform1f(p.at('uCut'), cut);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    smear(bloom[1], shafts[0], true, 0, 0.7);
    smear(shafts[0], shafts[1], true, 0, 0);
    smear(bloom[1], streaks[0], false, 4, 22);
    smear(streaks[0], streaks[1], false, 16, 0);
    smear(streaks[1], streaks[0], false, 46, 0);

    p = programs.up;
    gl.useProgram(p.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = LEVELS - 1; i > 0; i--) {
      into(bloom[i - 1]);
      bindTexture(0, bloom[i].texture, p.at('uSource'));
      gl.uniform2f(p.at('uTexel'), 1 / bloom[i].width, 1 / bloom[i].height);
      gl.uniform2f(p.at('uSize'), bloom[i - 1].width, bloom[i - 1].height);
      gl.uniform1f(p.at('uGain'), 0.72);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    p = programs.grade;
    gl.useProgram(p.program);
    into(null);
    bindTexture(0, scene.texture, p.at('uScene'));
    bindTexture(1, bloom[0].texture, p.at('uBloom'));
    bindTexture(2, shafts[1].texture, p.at('uShafts'));
    bindTexture(3, streaks[0].texture, p.at('uStreak'));
    gl.uniform3f(p.at('uLens'), 0.038, 0.08 * view.power, 0.8);
    gl.uniform2f(p.at('uLight'), ...light);
    gl.uniform1f(p.at('uGlare'), 0.8 + 1.1 * view.surge);
    gl.uniform2f(p.at('uSize'), canvas.width, canvas.height);
    gl.uniform2f(p.at('uSceneTexel'), 1 / scene.width, 1 / scene.height);
    gl.uniform1f(p.at('uExposure'), view.exposure);
    gl.uniform1f(p.at('uSeed'), options.fixedScale ? 0 : (time * 60) % 512);
    gl.uniform4fv(p.at('uShade'), view.shade);
    gl.uniform1f(p.at('uShadeGain'), options.textShade ? view.shadeGain : 0);
    // On phones a menu is usually behind a button.
    gl.uniform3f(p.at('uMenu'), 1 - 50 / cssHeight, 62 / cssHeight, options.textShade && cssWidth > 720 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---- Loop ----------------------------------------------------------------------------
  let raf = 0, disposed = false, ready = false, wanted = false, visible = true;
  let elapsed = 0, before = 0;
  let slow = 0, counted = 0;

  // ---- Rhythm --------------------------------------------------------------------------
  // An even beat looks smoother than a higher but uneven one. So before the show the time between
  // two refreshes of the screen and the cost of a frame are measured, and from those follow the
  // resolution and how many refreshes each frame may take.
  let refresh = 1000 / 60, every = 1, waited = 0;
  const intervals: number[] = [];
  function listen() {
    let last = 0;
    const beat = (now: number) => {
      if (last) intervals.push(now - last);
      last = now;
      if (!ready && !disposed) requestAnimationFrame(beat);
    };
    requestAnimationFrame(beat);
  }
  /** Resolves when the graphics chip has finished everything asked of it so far. */
  const finished = () => new Promise<void>(resolve => {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (!fence || disposed || gl.isContextLost()) return resolve();
      if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) return void setTimeout(poll, 1);
      gl.deleteSync(fence);
      resolve();
    };
    poll();
  });
  /** Milliseconds the chip needs for one frame at the current resolution, in the busiest view. */
  async function cost(first: boolean) {
    const run = async (frames: number) => {
      const from = performance.now();
      for (let i = 0; i < frames; i++) render(SETTLED + i / 60, 1 / 60);
      await finished();
      return (performance.now() - from) / frames;
    };
    if (first) await run(1);  // The first frame also prepares the shaders.
    return run(4);
  }
  async function rehearse() {
    const steady = intervals.filter(t => t > 3 && t < 60).sort((a, b) => a - b);
    if (steady.length > 8) refresh = steady[Math.floor(steady.length * 0.25)];
    const goal = 10;
    let ms = await cost(true);
    for (let i = 0; i < 2 && ms > goal * 1.1 && scale > LOWEST && !disposed; i++) {
      scale = Math.max(scale * Math.max(Math.sqrt(goal / ms), 0.6) * 0.97, LOWEST);
      resize();
      ms = await cost(false);
    }
    every = Math.max(Math.ceil(ms * 1.2 / refresh), 1);
    // The rehearsal must leave no trace in the picture.
    collected = 0;
    lastView = undefined;
  }

  /** Later on, step down once if frames keep coming late. Never during the opening. */
  function measure(ms: number) {
    if (options.fixedScale || ms > 250 || elapsed < SETTLED) return;
    counted++;
    if (ms > refresh * (every + 0.5)) slow++;
    if (counted < 90) return;
    if (slow > 27) {
      if (scale > LOWEST) { scale = Math.max(scale * 0.85, LOWEST); resize(); }
      else if (refresh * every < 30) every++;
    }
    slow = counted = 0;
  }
  function tick(now: number) {
    raf = 0;
    if (disposed || !wanted || !visible) return;
    if (before && ++waited < every) { raf = requestAnimationFrame(tick); return; }
    waited = 0;
    const ms = before ? now - before : refresh * every;
    before = now;
    measure(ms);
    // Whole refreshes only: the tiny errors in the clock would show as a tremble.
    const dt = Math.min(Math.max(Math.round(ms / refresh), 1) * refresh, 50) / 1000;
    elapsed += dt;
    const passed = Math.min(Math.max(window.scrollY / cssHeight, 0), 1);
    scroll += (passed - scroll) * (1 - Math.exp(-dt * 7));
    render(elapsed, dt);
    raf = requestAnimationFrame(tick);
  }
  function wake() {
    before = 0;
    if (ready && wanted && visible && !raf && !disposed) raf = requestAnimationFrame(tick);
  }

  const onPointer = (event: PointerEvent) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.on = true;
  };
  // A finger that lifts, or starts scrolling, lets go of the gas. So does a mouse that leaves.
  const onRelease = (event: PointerEvent) => {
    if (event.type === 'pointerup' && event.pointerType !== 'touch') return;
    pointer.on = false;
  };
  const pointerEvents = [
    ['pointermove', onPointer], ['pointerdown', onPointer],
    ['pointerup', onRelease], ['pointercancel', onRelease],
  ] as const;
  const onVisibility = () => { visible = !document.hidden && inView; wake(); };
  let inView = true;
  const seen = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; onVisibility(); });
  const sized = new ResizeObserver(() => {
    if (!ready) return;
    resize();
    // Resizing clears the canvas; draw again now so it never flashes.
    render(elapsed);
  });
  const onLost = (event: Event) => { event.preventDefault(); cancelAnimationFrame(raf); raf = 0; ready = false; };
  const onRestored = () => options.onContextRestored?.();
  pointerEvents.forEach(([name, handler]) => addEventListener(name, handler, { passive: true }));
  document.documentElement.addEventListener('pointerleave', onRelease);
  document.addEventListener('visibilitychange', onVisibility);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  seen.observe(canvas.parentElement!);

  // Shaders compile in the background where the browser allows it, so the page stays responsive.
  async function begin() {
    if (disposed) return;
    const all = Object.values(programs);
    if (parallel && !all.every(p => gl.getProgramParameter(p.program, parallel.COMPLETION_STATUS_KHR))) {
      setTimeout(begin, 16);
      return;
    }
    try {
      all.forEach(p => p.check());
      gl.bindVertexArray(vao);
      await bake();
      if (disposed) return;
      resize();
      if (!options.fixedScale) await rehearse();
      if (disposed || gl.isContextLost()) return;
      ready = true;
      render(0);
      if (!options.fixedScale) await finished();
      sized.observe(canvas.parentElement!);
      options.onReady?.();
      wake();
    } catch (error) {
      options.onError?.(error as Error);
    }
  }
  listen();
  begin();

  return {
    skipOpening() { elapsed = Math.max(elapsed, SETTLED); collected = 0; if (ready) render(elapsed); },
    setPlaying(value) { wanted = value; wake(); },
    draw(seconds, dt = 0) { elapsed = seconds; if (ready) render(seconds, dt); },
    stats: () => ({ scale, refresh, every, width: scene?.width ?? 0, height: scene?.height ?? 0 }),
    destroy() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      seen.disconnect();
      sized.disconnect();
      pointerEvents.forEach(([name, handler]) => removeEventListener(name, handler));
      document.documentElement.removeEventListener('pointerleave', onRelease);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      Object.values(programs).forEach(p => gl.deleteProgram(p.program));
      if (scene) release(scene);
      if (mist) release(mist);
      if (rays) release(rays);
      [...sky, ...flow, ...bloom, ...shafts, ...streaks].forEach(release);
      [path, escape, start, startOld, gasTexture, reliefTexture, puffsTexture].forEach(t => t && gl.deleteTexture(t));
      gl.deleteVertexArray(vao);
    },
  };
}
