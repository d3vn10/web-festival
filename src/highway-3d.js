import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// Clip-space sky keeps the horizon fixed across split-screen and portrait layouts.
function skyMaterial(palette) {
  return new T.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { pulse: { value: 0 }, clock: { value: 0 }, aspect: { value: 1 }, shade: { value: 0 },
      skyColor: { value: new T.Color(palette.sky) }, sunColor: { value: new T.Color(palette.horizon) },
      starColor: { value: new T.Color(palette.star) } },
    vertexShader: `
      varying vec2 v;
      void main() { v = uv; gl_Position = vec4(position.xy, 1., 1.); }
    `,
    fragmentShader: `
      varying vec2 v;
      uniform float pulse, clock, aspect, shade;
      uniform vec3 skyColor, sunColor, starColor;
      void main() {
        vec2 p = (v - vec2(.5, .86)) * vec2(aspect, 1.);
        float radius = length(p);
        vec3 c = vec3(.005,.007,.015) + skyColor * exp(-abs(p.y)*6.);
        c += sunColor * .65 * exp(-radius*7.) * (1.+pulse*.38);
        vec2 cell = p * 52.;
        float seed = fract(sin(dot(floor(cell),vec2(21.4,78.3)))*4387.5);
        float star = 1.-smoothstep(.01,.095,length(fract(cell)-.5));
        c += starColor * star * step(.81,seed) * (.6+.4*sin(clock+seed*91.));
        if (radius < .102 && (p.y > .0 || fract(p.y*74.) > .34))
          c = mix(sunColor, mix(sunColor, vec3(1.), .65), smoothstep(-.08,.102,p.y));
        c = mix(c, vec3(dot(c, vec3(.2126,.7152,.0722))), shade);
        gl_FragColor = vec4(c,1.);
      }
    `,
  });
}

export function createHighway(canvas, { colors, analyser, scrollTime,
  palette = { sky: "#623393", horizon: "#f65482", star: "#79c9ff" } }) {
  const context = canvas.getContext("webgl2", { alpha: false });
  if (!context) throw new Error("WebGL2 unavailable");
  const renderer = new T.WebGLRenderer({ canvas, context });
  const scene = new T.Scene();
  scene.fog = new T.FogExp2(0x392350, .024);
  const camera = new T.PerspectiveCamera(45, 1, .1, 120);
  camera.position.set(0, 4, 8);
  const composer = new EffectComposer(renderer);
  const bloom = new UnrealBloomPass(new T.Vector2(1, 1), .36, .24, .92);
  const output = new OutputPass();
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(output);

  const resources = new Set();
  function mesh(geometry, material, parent = scene) {
    resources.add(geometry);
    resources.add(material);
    const object = new T.Mesh(geometry, material);
    parent.add(object);
    return object;
  }
  const cube = new T.BoxGeometry();
  function box(material, x, y, z, w, h, d) {
    const object = mesh(cube, material);
    object.scale.set(w, h, d);
    object.position.set(x, y, z);
    return object;
  }
  const neon = (color, power = 1) => new T.MeshBasicMaterial({
    color: new T.Color(color).multiplyScalar(power),
  });
  const sky = mesh(new T.PlaneGeometry(2, 2), skyMaterial(palette));
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  const uniforms = sky.material.uniforms;
  const grid = new T.GridHelper(120, 80, 0xffffff, 0xffffff);
  const gridColor = new T.Color(palette.sky);
  const grayGrid = new T.Color().setScalar(gridColor.r * .2126 + gridColor.g * .7152 + gridColor.b * .0722);
  scene.add(grid);
  resources.add(grid.geometry);
  resources.add(grid.material);
  scene.add(new T.HemisphereLight(0xddebff, 0x462376, 1.6));
  const light = new T.DirectionalLight(0xffdfdb, 2);
  light.position.set(-4, 9, 4);
  scene.add(light);

  const lanes = colors.length;
  const step = 6 / lanes;
  const center = lane => (lane + .5) * step - 3;
  // Project the original depth curve onto the ground. z=0 is the hit line.
  function z(delta) {
    const depth = Math.max(0, 1 - delta / scrollTime) ** 1.85;
    return 8 - 8 / (.16 + .84 * depth);
  }
  const edge = neon(0x68eaff, 2);
  const divider = neon(0x749bcc, 1.18);
  const faces = colors.map(color => new T.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: .48, roughness: .28, metalness: .28,
  }));
  const rims = colors.map(color => neon(color, 2.35));
  const warning = neon(0xff705e, 2);
  const washGeometry = new T.PlaneGeometry(step * .985, 55);
  const pads = colors.map((color, i) => {
    const floor = new T.MeshStandardMaterial({
      color: 0x172237, metalness: .52, roughness: .24, emissive: color, emissiveIntensity: .018,
    });
    box(floor, center(i), -.09, -27, step, .18, 66);
    box(rims[i], center(i), .04, 0, step * .8, .06, .46);
    box(neon(0x111c33), center(i), .08, 0, step * .74, .05, .35);
    const wash = mesh(washGeometry, new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      uniforms: { tint: { value: new T.Color(color) }, flash: { value: 0 } },
      vertexShader: `
        varying vec2 laneUV;
        void main() {
          laneUV = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }
      `,
      fragmentShader: `
        varying vec2 laneUV;
        uniform vec3 tint;
        uniform float flash;
        void main() {
          float trail = pow(1. - laneUV.y, 3.);
          float edge = pow(abs(laneUV.x * 2. - 1.), 4.);
          gl_FragColor = vec4(tint * (1. + flash * 2.), trail * (.13 + flash * (.32 + edge * .3)));
        }
      `,
    }));
    wash.position.set(center(i), .005, -23);
    wash.rotation.x = -Math.PI / 2;
    return { floor, wash };
  });
  for (let i = 0; i <= lanes; i++) {
    const outer = i === 0 || i === lanes;
    box(outer ? edge : divider, -3 + step * i, .012, -27, outer ? .044 : .015, .02, 66);
  }
  box(neon(0xfffaff, 1.25), 0, .03, .28, 6, .018, .046);
  const bars = Array.from({ length: 32 }, (_, i) => {
    const material = neon(new T.Color(0x42dfff).lerp(new T.Color(0xff449f), i / 31), 1.65);
    const depth = 8 - 8 / (1 - i * .026);
    return [-1, 1].map(side => box(material, side * 3.29, 0, depth, .22, 1, .14));
  });
  const spectrum = new Uint8Array(analyser.frequencyBinCount);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const block = new RoundedBoxGeometry(step * .72, .15, .38, 2, .065);
  const rim = new RoundedBoxGeometry(step * .76, .075, .42, 2, .035);
  const ring = new T.TorusGeometry(.35, .022, 6, 36);
  const white = neon(0xffffff, 2);
  const reflection = colors.map(color => new T.MeshBasicMaterial({
    color, transparent: true, opacity: .22, depthWrite: false, blending: T.AdditiveBlending,
  }));

  // Reuse meshes at the peak visible count. Hidden objects never retain chart data.
  const pool = [];
  let used = 0;
  function place(geometry, material, x, y, depth, w = 1, h = 1, d = 1) {
    const obj = pool[used] ??= mesh(geometry, material);
    used++;
    resources.add(material);
    resources.add(geometry);
    obj.visible = true;
    obj.geometry = geometry;
    obj.material = material;
    obj.position.set(x, y, depth);
    obj.scale.set(w, h, d);
    obj.rotation.set(0, 0, 0);
    return obj;
  }
  function gem(lane, depth, size, bob, roll = 0, tint = rims[lane], face = faces[lane]) {
    const x = center(lane);
    const y = .19 + bob;
    place(rim, tint, x, y, depth, size, size, size).rotation.x = .12 + roll;
    place(block, face, x, y + .04, depth, size, size, size).rotation.x = .12 + roll;
    place(cube, reflection[lane], x, .024, depth + .36, step * .67 * size, .01, .64);
  }
  function burst({ lane, at, kind }, now, reduced) {
    const age = (now - at) / .56;
    if (age < 0 || age >= 1) return;
    const x = center(lane);
    const hit = kind === "perfect" || kind === "hit";
    const falling = kind === "miss" || kind === "drop";
    const tint = kind === "perfect" ? white : hit || kind === "drop" ? rims[lane] : warning;
    if (hit) {
      if (!reduced && age < .55) gem(lane, 0, (1 + .42 * Math.sin(age * 8)) * (1 - age * age * 3), age * .8);
      const scale = 1 + age * 2;
      place(ring, tint, x, .14, 0, scale, scale, 1 - age).rotation.x = Math.PI / 2;
    }
    if (kind === "bad") place(ring, tint, x, .18, 0, 1 - age * .7, 1 - age * .7, 1 - age);
    if (reduced) return;
    if (falling) {
      const depth = age ** 2 * (kind === "drop" ? 9 : 4.5);
      gem(lane, depth, 1 - age * .72, -(age ** 2) * .8, age * 1.65, tint,
        kind === "miss" ? warning : faces[lane]);
    }
    if (kind === "drop") return;
    for (let i = 0; i < (kind === "perfect" ? 10 : 5); i++) {
      const angle = i * 2.4;
      const size = .068 * (1 - age);
      place(cube, tint, x + Math.cos(angle) * age, .18 + (falling ? 0 : age * (2.2 - age)),
        Math.sin(angle) * age + (falling ? age * 1.5 : 0), size, size * 2, size).rotation.z = angle + age * 5;
    }
  }

  let width, height, lastFrame;
  let slowFrames = 0;
  let pixelBudget = 1440000;
  let holds, holdChart;
  function render({ now, time, beat, notes, nextPending, pressed, effects, flare, pulse = 0, shade = 0 }) {
    if (context.isContextLost()) throw new Error("WebGL context lost");
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    // Reduce the cost of the bloom chain after sustained slow frames.
    // The separate HUD stays at native resolution and audio timing never changes.
    const interval = now - lastFrame;
    lastFrame = now;
    slowFrames = interval > .026 && interval < 1 ? slowFrames + 1 : 0;
    if (slowFrames >= 8 && canvas.width * canvas.height > 130000) {
      pixelBudget = Math.max(120000, canvas.width * canvas.height / 2);
      width = undefined;
      slowFrames = 0;
    }
    if (width !== w || height !== h) {
      width = w;
      height = h;
      const density = Math.min(devicePixelRatio, 1.5, Math.sqrt(pixelBudget / (w * h)));
      renderer.setSize(Math.round(w * density), Math.round(h * density), false);
      composer.setSize(canvas.width, canvas.height);
      uniforms.aspect.value = w / h;
      // Keep the judgment line at 81% height even in a narrow teammate column.
      const projection = camera.projectionMatrix;
      projection.elements[0] = Math.min(.8, 780 / w) * 8 / 3;
      projection.elements[5] = 2.84;
      projection.elements[9] = -.8;
      camera.projectionMatrixInverse.copy(projection).invert();
    }
    used = 0;
    const reduced = motion.matches;
    analyser.getByteFrequencyData(spectrum);
    uniforms.clock.value = reduced ? 0 : time;
    uniforms.pulse.value = reduced ? 0 : (spectrum[0] / 255) ** 3 + pulse * .7;
    uniforms.shade.value = shade;
    grid.material.color.copy(gridColor).lerp(grayGrid, shade);
    scene.fog.color.copy(grid.material.color).multiplyScalar(.55);
    grid.position.set(0, -.32, -42 + (reduced ? 0 : (time / beat % 1) * 1.5));
    bars.forEach((pair, i) => {
      const level = .056 + (reduced ? 0 : 1.2 * (spectrum[i] / 255) ** 2 + pulse * .42);
      for (const bar of pair) {
        bar.scale.y = level;
        bar.position.y = level / 2;
      }
    });
    pads.forEach(({ floor, wash }, lane) => {
      const glow = flare?.[lane] ?? 0;
      wash.material.uniforms.flash.value = glow;
      floor.emissiveIntensity = .02 + glow * .3 + (pressed.has(lane) ? .08 : 0);
    });
    for (let i = Math.max(0, Math.ceil((time - .18) / beat)); i * beat <= time + scrollTime; i++) {
      place(cube, divider, 0, .016, z(i * beat - time), 6, .01, i % 4 ? .014 : .038);
    }
    if (holdChart !== notes) {
      holdChart = notes;
      holds = notes.filter(note => Number.isFinite(note.duration) && note.duration > 0);
    }
    for (const note of holds) {
      if (note.time > time + scrollTime) break;
      const end = note.time + note.duration - time;
      if (end <= 0 || note.state === "missed" || note.state === "skipped") continue;
      const front = z(Math.max(0, note.time - time));
      const back = z(Math.min(scrollTime, end));
      place(cube, rims[note.lane], center(note.lane), .07, (front + back) / 2, .18, .04, front - back);
    }
    for (let i = nextPending; i < notes.length; i++) {
      const note = notes[i];
      const delta = note.time - time;
      if (delta > scrollTime) break;
      if (note.state === "pending") {
        const entry = reduced ? 1 : Math.min(1, (scrollTime - delta) / .23);
        const size = 1 - (1 - entry) ** 3;
        if (size > 0) gem(note.lane, z(delta), size, 0, (1 - entry) * .78);
      }
    }
    for (const effect of effects) burst(effect, now, reduced);
    for (let i = used; i < pool.length; i++) pool[i].visible = false;
    composer.render(0);
  }

  function dispose() {
    for (const resource of resources) resource.dispose();
    bloom.dispose();
    output.dispose();
    composer.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }
  return { render, dispose };
}
