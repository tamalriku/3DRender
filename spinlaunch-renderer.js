// scene.js - recreation of the "SpinLaunch is a giant slingshot" short (48.5 s, 24 fps, 9:16).
// Deterministic: setFrame(n) fully defines frame n. 24 shots on one timeline (see SHOTS below).
// Look: stylised-realistic 3D, bold white/glass shapes, desert + hangar + foggy flat + space environments.
// THREE is supplied by Frameforge when createScene is called.
let THREE;

// ================================================================== CONFIG
export const CONFIG = {
  fps: 24,
  width: 1080,
  height: 1920,
  duration: 48.5,            // seconds
  watermark: '@YourChannel', // top-right tag, change me
};
const FPS = CONFIG.fps;
export const LAST_FRAME = Math.round(CONFIG.duration * FPS) - 1;

// launcher geometry (world units ~ metres)
const R = 14, W = 4, HUB = 15.2, RR = 12.4;       // drum radius/width, hub height, arm radius of rocket
const X_T = -RR, Z_T = -3.2;                       // launch tube (tower) position: tangent to the drum at 9 o'clock
const TOWER_H = 29;

// key moments (seconds)
const T_SPIN0 = 12.0, T_RAMP_END = 22.0, T_REL = 29.8;
const SPIN_REVS = 14;                              // whole revolutions before release -> release at 9 o'clock

// ================================================================== helpers
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const M = (color, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
const HAS_DOM = typeof document !== 'undefined';

function canvasTex(w, h, draw, repeat) {
  if (!HAS_DOM) return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  return t;
}
const sandTex = () => canvasTex(512, 512, (g, w, h) => {
  const r = rng(7); g.fillStyle = '#bf9a70'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) { const v = 100 + r() * 90; g.fillStyle = `rgba(${v + 70},${v + 35},${v - 5},${0.06 + r() * 0.12})`; g.fillRect(r() * w, r() * h, 2 + r() * 10, 1 + r() * 4); }
}, [90, 90]);
const fogGroundTex = () => canvasTex(512, 512, (g, w, h) => {
  const r = rng(11); g.fillStyle = '#c9baa6'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 700; i++) { const rad = 8 + r() * 60; const x = r() * w, y = r() * h; const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    const c = r() > 0.5 ? '236,226,212' : '176,160,140'; gr.addColorStop(0, `rgba(${c},0.22)`); gr.addColorStop(1, `rgba(${c},0)`); g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
}, [14, 14]);
const planetTex = () => canvasTex(1024, 512, (g, w, h) => {
  const r = rng(5); g.fillStyle = '#b9a68d'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 900; i++) { const rad = 10 + r() * 90; const x = r() * w, y = r() * h; const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    const c = r() > 0.45 ? '240,236,228' : '150,128,104'; gr.addColorStop(0, `rgba(${c},0.25)`); gr.addColorStop(1, `rgba(${c},0)`); g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
}, [6, 3]);
const scaleTex = () => canvasTex(256, 128, (g, w, h) => {
  g.fillStyle = '#0b1114'; g.fillRect(0, 0, w, h); g.fillStyle = '#9fe9ff'; g.font = 'bold 54px monospace'; g.textAlign = 'center'; g.fillText('1,980', w / 2, 80); g.font = 'bold 24px monospace'; g.fillText('kg', w - 34, 110);
});

const at = (m, x, y, z) => { m.position.set(x, y, z); return m; };
function box(w, h, d, mat, pos, parent) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(...pos); m.castShadow = m.receiveShadow = true; parent.add(m); return m; }
function cyl(rt, rb, h, seg, mat, pos, parent, rot) { const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat); m.position.set(...pos); if (rot) m.rotation.set(...rot); m.castShadow = m.receiveShadow = true; parent.add(m); return m; }

// ================================================================== rocket (white, 2 black bands, swept fins)
function buildRocket(L = 5.4, r = 0.34) {
  const white = M(0xf3f3f5, 0.3, 0.05), dark = M(0x1a1c21, 0.45, 0.4);
  const g = new THREE.Group(); const mats = [white, dark];
  const top = L / 2, bot = -L / 2;
  const prof = [[0, bot], [r, bot], [r, top - 1.5], [r * 0.97, top - 1.2], [r * 0.86, top - 0.8], [r * 0.62, top - 0.42], [r * 0.3, top - 0.13], [0, top]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const body = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), white); body.castShadow = true; g.add(body);
  for (const y of [0.35, 0.75]) g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(r + 0.004, r + 0.004, 0.1, 40), dark), 0, y, 0));
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.3, 24), dark); nozzle.position.y = bot - 0.12; g.add(nozzle);
  const sh = new THREE.Shape(); sh.moveTo(r, bot + 1.15); sh.lineTo(r + 0.62, bot + 0.28); sh.lineTo(r + 0.62, bot - 0.02); sh.lineTo(r, bot);
  const finGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.05, bevelEnabled: false }); finGeo.translate(0, 0, -0.025);
  for (let i = 0; i < 4; i++) { const f = new THREE.Mesh(finGeo, dark); f.rotation.y = (i * Math.PI) / 2; f.castShadow = true; g.add(f); }
  g.userData.mats = mats; g.userData.L = L; g.userData.r = r;
  return g;
}
function setOpacity(group, o) { for (const m of group.userData.mats) { m.transparent = o < 1; m.opacity = o; } group.traverse((c) => { if (c.isMesh) c.visible = o > 0.01; }); }

// cutaway rocket for the hangar shot: glass shell, orange fuel, small rocket, satellite
function buildCutaway(L = 5.4, r = 0.34) {
  const g = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xdff1ff, transparent: true, opacity: 0.28, roughness: 0.05, clearcoat: 1, depthWrite: false });
  const top = L / 2, bot = -L / 2;
  const prof = [[0, bot], [r, bot], [r, top - 1.5], [r * 0.97, top - 1.2], [r * 0.86, top - 0.8], [r * 0.62, top - 0.42], [r * 0.3, top - 0.13], [0, top]].map(([x, y]) => new THREE.Vector2(x, y));
  g.add(new THREE.Mesh(new THREE.LatheGeometry(prof, 40), glass));
  const fuelMat = new THREE.MeshStandardMaterial({ color: 0xe6a24a, roughness: 0.4, transparent: true, opacity: 0.92, emissive: 0x7a4310, emissiveIntensity: 0.5 });
  const fuel = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.84, r * 0.84, L * 0.47, 32), fuelMat); fuel.position.y = bot + L * 0.47 / 2 + 0.25; g.add(fuel);
  const small = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.24, r * 0.24, L * 0.22, 20), M(0xf2f2f2, 0.3)); small.position.y = bot + L * 0.47 + 0.25 + L * 0.11 + 0.05; g.add(small);
  const smallTip = new THREE.Mesh(new THREE.ConeGeometry(r * 0.24, 0.4, 20), M(0xf2f2f2, 0.3)); smallTip.position.y = small.position.y + L * 0.11 + 0.2; g.add(smallTip);
  const sat = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), M(0x6db6ff, 0.3, 0.5)); sat.position.y = top - 0.95; g.add(sat);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.02, 0.2), M(0x2c5fa8, 0.3, 0.6)); panel.position.y = top - 0.95; g.add(panel);
  g.add(at(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.3, 20), M(0x2a2d33, 0.4, 0.5)), 0, bot - 0.1, 0));
  g.userData = { fuelMat, glass, anchors: { satellite: V(0, top - 0.95, 0), small: V(0, small.position.y, 0), fuel: V(0, fuel.position.y + 0.4, 0) } };
  return g;
}

// long thin glass tube full of fuel with an engine flame (conventional-rocket "fuel" shot)
function buildFlameRocket() {
  const g = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0.3, roughness: 0.05, depthWrite: false });
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 30, 32, 1, true), glass); tube.position.y = 15; g.add(tube);
  const fuelMat = new THREE.MeshStandardMaterial({ color: 0xe6a24a, roughness: 0.4, transparent: true, opacity: 0.9, emissive: 0x7a4310, emissiveIntensity: 0.5 });
  const fuel = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 15, 32), fuelMat); fuel.position.y = 8.6; g.add(fuel);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.5, 0.9, 24), M(0x2a2d33, 0.4, 0.6)); nozzle.position.y = 0.45; g.add(nozzle);
  const fl1 = new THREE.MeshBasicMaterial({ color: 0xffa347, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
  const fl2 = new THREE.MeshBasicMaterial({ color: 0xfff3da, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.62, 7, 24, 1, true), fl1); flame.rotation.x = Math.PI; flame.position.y = -3.0; g.add(flame);
  const core = new THREE.Mesh(new THREE.ConeGeometry(0.32, 3.2, 24, 1, true), fl2); core.rotation.x = Math.PI; core.position.y = -1.4; g.add(core);
  g.userData = { flame, core, anchor: V(0, 9, 0) };
  return g;
}

// ================================================================== environments
function skyDome() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color() }, bot: { value: new THREE.Color() } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top;\nuniform vec3 bot;\nvarying vec3 vDir;\nvoid main(){\n float t = smoothstep(-0.02, 0.62, vDir.y);\n gl_FragColor = vec4(mix(bot, top, t), 1.0);\n#include <colorspace_fragment>\n}',
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(2500, 32, 16), mat); m.renderOrder = -10; m.frustumCulled = false; return m;
}

function terrainH(x, z) {
  const d = Math.hypot(x, z);
  const ramp = smooth((d - 110) / 170);
  const n = 0.5 + 0.5 * (Math.sin(x * 0.017 + 1.3) * Math.sin(z * 0.019 + 0.4) * 0.6 + Math.sin(x * 0.041 + z * 0.037) * 0.3 + Math.sin(x * 0.09 - z * 0.07 + 2) * 0.1);
  const bump = Math.sin(x * 0.21) * Math.sin(z * 0.17) * 0.25 * smooth((d - 45) / 40);
  return ramp * (18 + 62 * n) + bump;
}

function buildDesert() {
  const g = new THREE.Group(); const P = {};
  // terrain with strata colouring
  const geo = new THREE.PlaneGeometry(1800, 1800, 180, 180); geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position; const col = new Float32Array(pos.count * 3); const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), h = terrainH(x, z); pos.setY(i, h);
    const band = 0.5 + 0.5 * Math.sin(h * 0.85); const k = smooth(h / 60);
    c.setRGB(lerp(0.98, 0.52 + band * 0.1, k), lerp(0.92, 0.38 + band * 0.07, k), lerp(0.84, 0.27 + band * 0.04, k)); col.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
  const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: sandTex(), vertexColors: true, roughness: 1 })); ground.receiveShadow = true; g.add(ground);

  // shrubs (instanced)
  const r = rng(99), dummy = new THREE.Object3D();
  for (const [colr, n] of [[0x4d5a2e, 90], [0x8f7b4a, 70]]) {
    const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), M(colr, 1), n);
    for (let i = 0; i < n; i++) {
      let x, z; do { const a = r() * Math.PI * 2, d = 18 + r() * 110; x = Math.cos(a) * d; z = Math.sin(a) * d; } while (Math.abs(x) < 30 && Math.abs(z) < 16);
      const s = 0.5 + r() * 1.1; dummy.position.set(x, terrainH(x, z) + s * 0.35, z); dummy.scale.set(s * 1.3, s * 0.7, s * 1.1); dummy.rotation.y = r() * 3; dummy.updateMatrix(); im.setMatrixAt(i, dummy.matrix);
    }
    g.add(im);
  }

  // plinth, stairs, pipe, pumps
  const concrete = M(0xc4c4c0, 0.9), grey = M(0x9a9da1, 0.5, 0.4), blue = M(0x1f4fa8, 0.4, 0.3), dark = M(0x2d3036, 0.5, 0.4);
  box(28, 1.2, 11, concrete, [0, 0.6, 0.5], g);
  for (let i = 0; i < 8; i++) box(1.7, 0.3 + i * 0.12, 6, concrete, [25 - i * 1.5, (0.3 + i * 0.12) / 2, 3], g);
  P.pumpsAnchor = V(21, 1.8, 6.5);
  box(9, 0.5, 4.2, concrete, [20, 0.25, 6.5], g);
  cyl(0.55, 0.55, 20, 20, grey, [10, 1.6, 5.2], g, [0, 0, Math.PI / 2]);
  for (let i = 0; i < 4; i++) { cyl(0.85, 0.85, 1.5, 20, blue, [17 + i * 2.2, 1.25, 6.5], g); box(1.1, 0.9, 1.1, dark, [17 + i * 2.2, 0.95, 7.7], g); }
  // misc props
  box(6, 2.4, 2.4, M(0xa23a2f, 0.7), [-34, 1.2, 12], g);
  for (const [x, z] of [[-18, 20], [30, 18], [-30, -8]]) { cyl(0.12, 0.12, 7, 8, dark, [x, 3.5, z], g); box(0.9, 0.3, 0.5, dark, [x, 7, z], g); }
  for (let i = 0; i < 6; i++) cyl(0.25, 0.25, 0.9, 12, M(0xeeeeee, 0.7), [-12 + i * 1.6, 0.45, 20], g);
  // small second drum (visible in the wide shot)
  const small = cyl(4, 4, 1.8, 48, M(0xeeeeef, 0.5), [-28, 4.6, 30], g, [Math.PI / 2, 0, 0]); box(6, 1.2, 3, concrete, [-28, 0.6, 30], g);

  // main drum
  const drumMat = new THREE.MeshPhysicalMaterial({ color: 0xf1f1f3, roughness: 0.5, transparent: true, opacity: 1, clearcoat: 0.6, side: THREE.DoubleSide });
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(R, R, W, 96), drumMat); drum.rotation.x = Math.PI / 2; drum.position.y = HUB; drum.castShadow = true; g.add(drum);
  const white = M(0xeeeef0, 0.5);
  for (const z of [-W / 2, W / 2]) { const rim = new THREE.Mesh(new THREE.TorusGeometry(R + 0.05, 0.32, 12, 128), white); rim.position.set(0, HUB, z); rim.castShadow = true; g.add(rim); }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(5.5, 0.1, 8, 64), white); ring.position.set(0, HUB, W / 2 + 0.02); g.add(ring);
  cyl(2.0, 2.0, 0.7, 40, white, [0, HUB, W / 2 + 0.3], g, [Math.PI / 2, 0, 0]); cyl(1.0, 1.0, 0.9, 32, M(0xc9ccd1, 0.4, 0.3), [0, HUB, W / 2 + 0.5], g, [Math.PI / 2, 0, 0]);
  cyl(1.3, 1.3, W + 1, 28, grey, [0, HUB, 0], g, [Math.PI / 2, 0, 0]);
  P.drumMat = drumMat; P.drum = drum;

  // rotor: arm + gripper + motion-blur ghosts
  const rotor = new THREE.Group(); rotor.position.set(0, HUB, 0); g.add(rotor);
  const armMat = M(0xe9edf2, 0.35, 0.2);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(RR, 0.5, 0.6), armMat); arm.position.x = RR / 2; arm.castShadow = true; rotor.add(arm);
  box(0.9, 1.3, 1.0, M(0x2b2420, 0.5, 0.3), [RR, 0, 0], rotor);
  P.ghosts = [];
  for (let k = 1; k <= 8; k++) {
    const piv = new THREE.Group(); const gm = new THREE.Mesh(new THREE.BoxGeometry(RR, 0.5, 0.6), new THREE.MeshBasicMaterial({ color: 0xe4eeff, transparent: true, opacity: 0, depthWrite: false }));
    gm.position.x = RR / 2; piv.add(gm); rotor.add(piv); P.ghosts.push(piv);
  }
  P.rotor = rotor;

  // tower / launch tube
  const tower = new THREE.Group(); tower.position.set(X_T, 0, Z_T); g.add(tower);
  const towerMat = new THREE.MeshPhysicalMaterial({ color: 0xf1f1f3, roughness: 0.45, transparent: true, opacity: 1, side: THREE.DoubleSide });
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.9, TOWER_H, 40, 1, true), towerMat); shell.position.y = TOWER_H / 2; shell.castShadow = true; tower.add(shell);
  const inner = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, TOWER_H - 1, 32, 1, true), new THREE.MeshPhysicalMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0.14, roughness: 0.05, side: THREE.DoubleSide, depthWrite: false })); inner.position.y = TOWER_H / 2; tower.add(inner);
  const collarMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, emissive: 0xffffff, emissiveIntensity: 0.35, transparent: true, opacity: 0.0 });
  P.collars = [];
  for (const y of [2.5, 8.5, 14.5, 20.5, 26.5]) { const t = new THREE.Mesh(new THREE.TorusGeometry(1.78, 0.2, 10, 40), collarMat); t.rotation.x = Math.PI / 2; t.position.y = y; tower.add(t); P.collars.push(t); }
  box(3.6, 2.2, 3.6, concrete, [0, 1.1, 0], tower);
  const gold = M(0xe0a526, 0.3, 0.8);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1.95, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), M(0xf1f1f3, 0.45)); dome.position.y = TOWER_H; dome.castShadow = true; tower.add(dome);
  const goldRing = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.28, 12, 40), gold); goldRing.rotation.x = Math.PI / 2; goldRing.position.y = TOWER_H - 0.6; tower.add(goldRing);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff5a5a })); beacon.position.y = TOWER_H + 2.0; tower.add(beacon);
  P.towerMat = towerMat; P.innerTube = inner; P.tower = tower;
  g.userData = P; return g;
}

function buildFlat() {
  const g = new THREE.Group();
  const gnd = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ map: fogGroundTex(), color: 0xffffff, roughness: 1 }));
  gnd.rotation.x = -Math.PI / 2; gnd.receiveShadow = false; g.add(gnd); return g;
}

function buildSpace() {
  const g = new THREE.Group(); const PR = 8000;
  const planet = new THREE.Mesh(new THREE.SphereGeometry(PR, 128, 64), new THREE.MeshStandardMaterial({ map: planetTex(), color: 0x8c7d69, roughness: 1 })); planet.position.y = -PR; g.add(planet);
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(PR + 110, 128, 64), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2); vec3 c = mix(vec3(0.25,0.55,1.0), vec3(0.85,0.95,1.0), f); gl_FragColor = vec4(c, clamp(f*1.1,0.0,1.0)); }',
  })); atmo.position.y = -PR; g.add(atmo); return g;
}

function buildHangar() {
  const g = new THREE.Group(); const P = {};
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(220, 220), new THREE.MeshStandardMaterial({ color: 0xe4e7eb, roughness: 0.3, metalness: 0.1 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; g.add(floor);
  const wallMat = M(0x9aa8bd, 0.8);
  box(220, 26, 0.5, wallMat, [0, 13, -45], g); box(0.5, 26, 220, wallMat, [-45, 13, 0], g); box(0.5, 26, 220, wallMat, [45, 13, 0], g);
  const yellow = M(0xf0b429, 0.5);
  for (let x = -42; x <= 42; x += 14) box(0.7, 25, 0.7, yellow, [x, 12.5, -44.4], g);
  for (let z = -30; z <= 30; z += 15) box(0.7, 25, 0.7, yellow, [-44.4, 12.5, z], g);
  box(14, 14, 0.3, M(0x9aa3ad, 0.6, 0.3), [-24, 7, -44.6], g); for (let i = 0; i < 14; i++) box(14, 0.08, 0.1, M(0x5b636d, 0.6), [-24, 0.5 + i, -44.4], g);
  box(220, 0.5, 220, M(0x2a2e36, 0.9), [0, 26, 0], g);
  for (let x = -40; x <= 40; x += 10) box(0.5, 0.8, 220, M(0x20232a, 0.8), [x, 25.4, 0], g);
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (let x = -30; x <= 30; x += 20) for (let z = -30; z <= 20; z += 25) { const l = new THREE.Mesh(new THREE.CircleGeometry(0.8, 16), lightMat); l.rotation.x = Math.PI / 2; l.position.set(x, 21, z); g.add(l); cyl(0.05, 0.05, 4, 6, M(0x222222), [x, 23, z], g); }
  const line = (x1, z1, x2, z2, w, color) => { const len = Math.hypot(x2 - x1, z2 - z1); const m = new THREE.Mesh(new THREE.PlaneGeometry(w, len), new THREE.MeshBasicMaterial({ color })); m.rotation.x = -Math.PI / 2; m.rotation.z = Math.atan2(x2 - x1, z2 - z1) * -1; m.position.set((x1 + x2) / 2, 0.02, (z1 + z2) / 2); g.add(m); };
  line(-30, -40, -30, 40, 0.25, 0xe8b04a); line(30, -40, 30, 40, 0.25, 0xe8b04a); line(-40, 20, 40, 20, 0.2, 0xffffff); line(-40, -20, 40, -20, 0.2, 0xe8b04a); line(-30, 40, 30, -40, 0.15, 0xffffff);
  // tripod
  const tri = new THREE.Group(); const legMat = M(0x34405a, 0.5, 0.5);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4; const p0 = V(Math.cos(a) * 1.9, 0.05, Math.sin(a) * 1.9), p1 = V(Math.cos(a) * 0.35, 1.9, Math.sin(a) * 0.35);
    const dir = p1.clone().sub(p0); const leg = cyl(0.07, 0.07, dir.length(), 8, legMat, [0, 0, 0], tri); leg.position.copy(p0).add(p1).multiplyScalar(0.5);
    leg.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize()); box(0.5, 0.08, 0.5, legMat, [p0.x, 0.04, p0.z], tri);
  }
  cyl(0.5, 0.5, 0.3, 16, legMat, [0, 1.95, 0], tri); g.add(tri); P.tripod = tri;
  // scale + car
  const sc = new THREE.Group(); const platform = cyl(5.5, 5.5, 0.25, 48, M(0x1b1e24, 0.4, 0.5), [0, 0.12, 0], sc);
  box(7.2, 0.5, 4.8, M(0xe9eaec, 0.5), [0, 0.5, 4.5], sc);
  const disp = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.8), new THREE.MeshBasicMaterial({ map: scaleTex(), color: HAS_DOM ? 0xffffff : 0x3a6f80 })); disp.rotation.x = -Math.PI / 2 + 0.5; disp.position.set(0, 0.82, 5.6); sc.add(disp);
  box(6.4, 0.3, 4.0, M(0x14171c, 0.25, 0.6), [0, 0.28, 0], sc);
  const carMat = M(0x5a615a, 0.45, 0.05); box(4.4, 0.9, 1.9, carMat, [0, 1.0, 0], sc); box(2.3, 0.75, 1.7, M(0x4a504a, 0.35, 0.05), [-0.2, 1.8, 0], sc);
  for (const [x, z] of [[-1.4, 0.95], [1.4, 0.95], [-1.4, -0.95], [1.4, -0.95]]) cyl(0.4, 0.4, 0.3, 16, M(0x0b0b0b, 0.8), [x, 0.55, z], sc, [Math.PI / 2, 0, 0]);
  g.add(sc); P.scale = sc; P.carAnchor = V(0, 2.6, 0);
  g.userData = P; return g;
}

function buildInside() {
  const g = new THREE.Group(); const P = {};
  const wall = new THREE.Group(); wall.position.set(RR, 0, 0); g.add(wall);
  const wm = new THREE.MeshStandardMaterial({ color: 0x73767c, roughness: 0.6, metalness: 0.4, side: THREE.BackSide });
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(R, R, W, 96, 1, true), wm); shell.rotation.x = Math.PI / 2; wall.add(shell);
  for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2; const rib = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.3, W), M(0x4c4f55, 0.6, 0.4)); rib.position.set(Math.cos(a) * (R - 0.12), Math.sin(a) * (R - 0.12), 0); rib.rotation.z = a; wall.add(rib); }
  const lip = new THREE.Mesh(new THREE.TorusGeometry(R - 0.15, 0.22, 8, 96), new THREE.MeshBasicMaterial({ color: 0x9fd0ff })); lip.position.z = W / 2; wall.add(lip);
  const back = new THREE.Mesh(new THREE.CircleGeometry(R, 64), new THREE.MeshStandardMaterial({ color: 0x5d6066, roughness: 0.7, side: THREE.DoubleSide })); back.position.z = -W / 2; wall.add(back);
  P.wall = wall;
  box(RR, 0.5, 0.7, M(0xd6dae0, 0.4, 0.3), [RR / 2, 0, 0], g);
  const jawMat = M(0x3a2d25, 0.5, 0.4);
  P.jawL = box(0.35, 1.4, 0.9, jawMat, [-0.45, 0.1, 0], g); P.jawR = box(0.35, 1.4, 0.9, jawMat, [0.45, 0.1, 0], g); box(1.6, 0.6, 1.0, jawMat, [0.9, -0.5, 0], g);
  const key = new THREE.PointLight(0xdbe8ff, 160, 40, 1.6); key.position.set(2.5, 3, 4); g.add(key);
  g.userData = P; return g;
}

// ================================================================== main factory
export function createScene({ THREE: threeModule, scene, camera, renderer }) {
  THREE = threeModule;
  camera.fov = 38;
  camera.aspect = renderer.domElement.width / renderer.domElement.height;
  camera.near = 0.1;
  camera.far = 6000;
  camera.updateProjectionMatrix();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const look = new THREE.Vector3();

  const dome = skyDome(); scene.add(dome);
  const sun = new THREE.DirectionalLight(0xffffff, 3); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 400 }); sun.shadow.bias = -0.0004; scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x886644, 1); scene.add(hemi);

  const desert = buildDesert(), flat = buildFlat(), space = buildSpace(), hangar = buildHangar(), inside = buildInside();
  const envs = { desert, flat, space, hangar, inside }; Object.values(envs).forEach((e) => scene.add(e));
  const D = desert.userData, H = hangar.userData, I = inside.userData;

  const rocket = buildRocket(); scene.add(rocket);
  const cutaway = buildCutaway(); scene.add(cutaway);
  const flameRocket = buildFlameRocket(); scene.add(flameRocket);

  // vapour puff + ember
  const puffMat = () => new THREE.MeshBasicMaterial({ color: 0xece8e1, transparent: true, opacity: 0, depthWrite: false });
  const puffs = []; const pr = rng(3); const puffDirs = [];
  for (let i = 0; i < 22; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), puffMat()); m.visible = false; scene.add(m); puffs.push(m); puffDirs.push([V(pr() - 0.5, pr() * 0.7 - 0.1, pr() - 0.5).normalize(), 0.5 + pr() * 0.5]); }
  const ember = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff6a6a, transparent: true, opacity: 0 })); ember.visible = false; scene.add(ember);
  function showPuff(p, age, size) {
    if (age < 0 || age > 1.05) { puffs.forEach((m) => (m.visible = false)); ember.visible = false; return; }
    puffs.forEach((m, i) => { const [d, k] = puffDirs[i]; const rad = size * (0.25 + age * 1.1) * k; m.visible = true; m.position.copy(p).addScaledVector(d, rad * 0.8).add(V(0, age * size * 0.5, 0)); m.scale.setScalar(rad * 0.7); m.material.opacity = 0.8 * Math.pow(1 - clamp01(age), 0.8); });
    ember.visible = age < 0.45; ember.position.copy(p).add(V(0.4, 0.2, 0.3)); ember.material.opacity = 1 - age / 0.45;
  }

  // ---- spin table: arm angle phi(f) accumulated so the release happens at 9 o'clock after SPIN_REVS revolutions
  const shape = (t) => (t < T_SPIN0 ? 0 : t < T_RAMP_END ? Math.pow((t - T_SPIN0) / (T_RAMP_END - T_SPIN0), 1.5) : 1);
  const nF = LAST_FRAME + 2; const raw = new Float64Array(nF); for (let f = 1; f < nF; f++) raw[f] = raw[f - 1] + shape(f / FPS) / FPS;
  const fRel = Math.round(T_REL * FPS); const K = (2 * Math.PI * SPIN_REVS) / raw[fRel];
  const phiAt = (t) => { const f = Math.min(Math.max(t * FPS, 0), nF - 1); const i = Math.floor(f); return K * (raw[i] + (raw[Math.min(i + 1, nF - 1)] - raw[i]) * (f - i)); };
  const omegaAt = (t) => K * shape(t);
  const OMEGA_MAX = K;

  // ---- per-frame state helpers
  const S = { exposure: 0.7, frame: 0, t: 0 };
  function setEnv(name) {
    Object.entries(envs).forEach(([k, e]) => (e.visible = k === name));
    const cfg = {
      desert: { dome: ['#1b53a3', '#a9c8ec'], fog: [0xd9c4a6, 260, 950], sun: [4.2, [-70, 70, 55], 0xfff0dc], hemi: [1.1, 0xb7d2ff, 0x8a7560], exp: 1.0 },
      hangar: { dome: null, bg: 0x20242b, fog: null, sun: [1.6, [10, 30, 20], 0xffffff], hemi: [2.4, 0xeef3ff, 0xaab0ba], exp: 1.0 },
      flat: { dome: ['#94b5e0', '#f3f1ec'], fog: [0xf0ece4, 90, 520], sun: [2.8, [30, 150, 60], 0xfff4e6], hemi: [1.5, 0xdfeaff, 0xcfc2ae], exp: 0.9 },
      space: { dome: null, bg: 0x000000, fog: null, sun: [3.0, [-40, 45, 70], 0xffffff], hemi: [0.6, 0x8fb0e8, 0x333333], exp: 0.7 },
      inside: { dome: null, bg: 0x30333a, fog: null, sun: [0.0, [0, 10, 5], 0xffffff], hemi: [1.4, 0xdde6f5, 0x6a6e76], exp: 0.85 },
    }[name];
    if (cfg.dome) { dome.visible = true; dome.material.uniforms.top.value.set(cfg.dome[0]); dome.material.uniforms.bot.value.set(cfg.dome[1]); scene.background = null; }
    else { dome.visible = false; scene.background = new THREE.Color(cfg.bg); }
    scene.fog = cfg.fog ? new THREE.Fog(cfg.fog[0], cfg.fog[1], cfg.fog[2]) : null;
    sun.intensity = cfg.sun[0]; sun.position.set(...cfg.sun[1]); sun.color.set(cfg.sun[2]); hemi.intensity = cfg.hemi[0]; hemi.color.set(cfg.hemi[1]); hemi.groundColor.set(cfg.hemi[2]);
    S.exposure = cfg.exp;
  }
  function setCam(keys, s, fov = 38, shake = 0, zoom = 1) {
    if (keys.length === 1) keys = [keys[0], keys[0]];
    const n = keys.length - 1; const u = ease(clamp01(s)) * n; const i = Math.min(Math.floor(u), n - 1); const t = u - i; const a = keys[i], b = keys[i + 1];
    camera.position.set(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)); look.set(lerp(a[3], b[3], t), lerp(a[4], b[4], t), lerp(a[5], b[5], t));
    if (zoom !== 1) camera.position.sub(look).multiplyScalar(zoom).add(look);
    if (shake) { const f = S.frame; camera.position.add(V(Math.sin(f * 2.7) * shake, Math.cos(f * 3.9) * shake, Math.sin(f * 1.3) * shake * 0.5)); }
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.lookAt(look);
  }
  function putRocket(p, rotZ = 0, scale = 1, opacity = 1) { rocket.visible = true; rocket.position.set(...p); rocket.rotation.set(0, 0, rotZ); rocket.scale.setScalar(scale); setOpacity(rocket, opacity); }
  function drumMode(op, t) { // op 1 = solid white, 0.22 = glass
    const m = D.drumMat; m.opacity = lerp(1, 0.34, 1 - op); m.depthWrite = op > 0.9; m.color.set(0xf1f1f3).lerp(new THREE.Color(0xbfdcff), 1 - op);
    D.towerMat.opacity = lerp(1, 0.2, 1 - op); D.towerMat.depthWrite = op > 0.9; D.towerMat.color.copy(m.color); D.innerTube.visible = op < 0.95;
    D.collars.forEach((c) => (c.material.opacity = (1 - op) * 0.9)); D.drum.castShadow = op > 0.9;
  }
  function spinArm(t) {
    const phi = phiAt(t); const th = Math.PI - phi; D.rotor.rotation.z = th;
    const w = omegaAt(t) / OMEGA_MAX; D.ghosts.forEach((p, i) => { const k = (i + 1) / D.ghosts.length; p.rotation.z = k * (omegaAt(t) / FPS) * 0.9; p.children[0].material.opacity = 0.28 * (1 - k) * w; });
    return th;
  }
  const rocketOnArm = (th, scale = 0.9) => putRocket([RR * Math.cos(th), HUB + RR * Math.sin(th), 0], th + Math.PI, scale);
  // rocket after release: slides into the tube, then climbs with constant acceleration (slow-mo)
  function releasePath(t) { const s = t - T_REL; return V(lerp(-RR, X_T, smooth(s / 0.5)), HUB + 1.6 * s * s, Z_T * smooth(s / 0.5)); }

  // ================================================================== SHOTS
  const SHOTS = [
    { t0: 0.0, t1: 2.0, env: 'desert', fn: (s, t) => { // tower top pass, puff, tiny rocket above
        drumMode(1); setCam([[X_T - 6, 27, Z_T + 16, X_T, 33, Z_T], [X_T - 5, 28, Z_T + 16, X_T, 34, Z_T]], s, 38, 0.08);
        putRocket([X_T, 36 + 4 * s, Z_T - 6], 0, 0.3); showPuff(V(X_T - 2.5, 30.5, Z_T + 1), 0.15 + s * 0.6, 1.5); } },
    { t0: 2.0, t1: 4.0, env: 'desert', fn: (s) => { // rocket hero shot in blue sky
        drumMode(1); const cy = 89 + 6 * s; setCam([[X_T + 2, cy, Z_T + 17, X_T, cy + 3.9, Z_T]], 0);
        putRocket([X_T, cy + 3.9, Z_T], 0, 1.0); } },
    { t0: 4.0, t1: 6.5, env: 'desert', fn: (s) => { // A-33 establishing, solid drum
        drumMode(1); spinArm(0); setCam([[30, 27, 64, -2, 13, 0], [19, 24, 58, -3, 14, 0]], s, 38, 0, 1.3); } },
    { t0: 6.5, t1: 8.5, env: 'hangar', fn: (s) => { // hangar, rocket on tripod
        setCam([[1.5, 2.4, 13, 0, 5.2, 0], [0.5, 3.0, 12, 0, 5.4, 0]], s, 38, 0, 1.6); putRocket([0, 5.95, 0], 0, 1.5); } },
    { t0: 8.5, t1: 10.0, env: 'hangar', fn: (s) => { // cutaway: satellite / small rocket / fuel
        setCam([[0.5, 3.0, 12, 0, 5.4, 0], [-1.2, 3.6, 10.5, 0, 6, 0]], s, 38, 0, 1.6); const a = smooth(s / 0.35);
        putRocket([0, 5.95, 0], 0, 1.5, 1 - a); cutaway.visible = true; cutaway.position.set(0, 5.95, 0); cutaway.scale.setScalar(1.5); cutaway.userData.glass.opacity = 0.28 * a; cutaway.userData.fuelMat.opacity = 0.92 * a; } },
    { t0: 10.0, t1: 12.0, env: 'flat', fn: (s, t, f) => { // conventional rocket: fuel + flame
        flameRocket.visible = true; flameRocket.position.set(0, 9 + s * 3, 0); const fl = 1 + 0.08 * Math.sin(f * 1.9) + 0.05 * Math.sin(f * 4.1); flameRocket.userData.flame.scale.set(1, fl, 1); flameRocket.userData.core.scale.set(1, fl * 1.05, 1);
        setCam([[0, 13, 32, 0, 20, 0], [0, 14, 34, 0, 23, 0]], s); } },
    { t0: 12.0, t1: 14.5, env: 'desert', fn: (s, t) => { drumMode(1); spinArm(t); setCam([[-14, 6, 50, -3, 14, 0], [-6, 7.5, 46, -2, 14, 0]], s, 38, 0, 1.8); } },
    { t0: 14.5, t1: 16.5, env: 'desert', fn: (s, t) => { drumMode(1 - smooth(s / 0.5)); rocketOnArm(spinArm(t)); setCam([[-24, 9, 46, -2, 15, 0], [-14, 10, 44, -1, 15, 0]], s, 38, 0, 1.8); } },
    { t0: 16.5, t1: 18.5, env: 'desert', fn: (s, t) => { drumMode(0); rocketOnArm(spinArm(t)); setCam([[14, 15, 46, 0, 15, 0], [4, 16, 44, 0, 15, 0]], s, 38, 0, 1.8); } },
    { t0: 18.5, t1: 20.5, env: 'desert', fn: (s, t) => { drumMode(0); rocketOnArm(spinArm(t)); setCam([[-20, 8, 42, -1, 15, 0], [-10, 9, 40, -1, 15, 0]], s, 38, 0, 1.8); } },
    { t0: 20.5, t1: 22.5, env: 'desert', fn: (s, t) => { drumMode(0); rocketOnArm(spinArm(t)); setCam([[34, 6, 40, 19, 5, 5], [28, 7, 34, 19, 5, 5]], s, 38, 0, 1.2); } },
    { t0: 22.5, t1: 24.5, env: 'desert', fn: (s, t) => { drumMode(0); rocketOnArm(spinArm(t)); setCam([[40, 13, 52, 8, 10, 3], [34, 13, 56, 6, 11, 3]], s, 38, 0, 1.6); } },
    { t0: 24.5, t1: 26.5, env: 'inside', fn: (s, t) => { // inside the drum, riding with the rocket
        I.wall.rotation.z = phiAt(t); I.jawL.position.x = -0.45; I.jawR.position.x = 0.45; putRocket([0, 1.6, 0], 0, 0.9); setCam([[3.3, 1.6, 6.2, 0.4, 1.8, 0], [3.0, 1.8, 5.6, 0.3, 1.9, 0]], s, 38, 0.03, 2.0); } },
    { t0: 26.5, t1: 28.5, env: 'hangar', fn: (s) => { H.scale.visible = true; H.tripod.visible = false; setCam([[7, 6, 10, 0, 1.4, 0], [5.5, 5, 8.5, 0, 1.5, 0]], s, 38, 0, 2.0); } },
    { t0: 28.5, t1: 30.5, env: 'inside', fn: (s, t) => { // the arm lets go
        I.wall.rotation.z = phiAt(t); const r = Math.max(0, t - T_REL); const open = smooth(r / 0.12); I.jawL.position.x = -0.45 - 0.5 * open; I.jawR.position.x = 0.45 + 0.5 * open;
        putRocket([0, 1.6 + 14 * r * r + 30 * r, 0], 0, 0.9); setCam([[3.3, 1.6, 6.2, 0.4, 1.8, 0], [3.1, 1.7, 6.0, 0.3, 2.0, 0]], s, 38, 0.05, 2.0); } },
    { t0: 30.5, t1: 32.5, env: 'desert', fn: (s, t) => { // rocket rising inside the glass tube
        drumMode(0); spinArm(t); const p = releasePath(t); putRocket([p.x, p.y, p.z], 0, 0.5); setCam([[X_T, p.y + 0.8, Z_T + 12.5, X_T, p.y + 1.5, Z_T]], 0, 38, 0.02); } },
    { t0: 32.5, t1: 34.5, env: 'desert', fn: (s, t) => { // bursts out of the tower top
        drumMode(0); spinArm(t); const p = releasePath(t); putRocket([p.x, p.y, p.z], 0, 0.6); showPuff(V(X_T, TOWER_H + 1.5, Z_T), (t - 32.85) / 1.5, 3.2);
        setCam([[X_T + 7, 33.5, Z_T + 12, X_T, 32, Z_T], [X_T + 6, 36, Z_T + 11, X_T, 34, Z_T]], s, 38, 0, 1.8); } },
    { t0: 34.5, t1: 36.5, env: 'flat', fn: (s) => { setCam([[0, 150, 18, 0, 145.6, 0]], 0); putRocket([0, 145.6 + s * 1.5, 0], 0, 1.0); } },
    { t0: 36.5, t1: 38.5, env: 'flat', fn: (s) => { setCam([[0, 150, 18, 0, 145.6, 0]], 0); putRocket([0, 147.1 + s, 0], -THREE.MathUtils.degToRad(6 + 8 * s), 1.0); } },
    { t0: 38.5, t1: 40.5, env: 'flat', fn: (s) => { setCam([[0, 150, 18, 0, 145.6, 0]], 0); putRocket([0, 148, 0], -THREE.MathUtils.degToRad(14 + 70 * smooth(s)), 1.0); } },
    { t0: 40.5, t1: 42.5, env: 'desert', fn: (s) => { drumMode(1); spinArm(0); setCam([[-5, 10, 80, 8, 13, 0], [-1, 11, 74, 8, 13, 0]], s, 38, 0, 1.5); } },
    { t0: 42.5, t1: 46.0, env: 'space', fn: (s) => { // up to the edge of space
        setCam([[0, 300, 0, 0, 286, -100], [0, 300, 0, 0, 288, -100]], s); putRocket([-2 + 5 * s, 298.2 + 3 * s, -26 - 20 * s], -THREE.MathUtils.degToRad(28), 1.25 - 0.4 * s); } },
    { t0: 46.0, t1: 48.6, env: 'desert', fn: (s) => { drumMode(1); spinArm(0); setCam([[26, 13, 58, 0, 14, 0], [20, 13, 52, 0, 14.5, 0]], s, 38, 0, 1.3); } },
  ];

  function setFrame(f) {
    f = Math.min(Math.max(Math.round(f), 0), LAST_FRAME); const t = f / FPS; S.frame = f; S.t = t;
    const shot = SHOTS.find((x) => t >= x.t0 && t < x.t1) || SHOTS[SHOTS.length - 1];
    setEnv(shot.env);
    rocket.visible = cutaway.visible = flameRocket.visible = false; showPuff(V(0, 0, 0), -1, 1);
    H.scale.visible = false; H.tripod.visible = true; setOpacity(rocket, 1);
    shot.fn(clamp01((t - shot.t0) / (shot.t1 - shot.t0)), t, f);
    if (shot.env === 'hangar' || shot.env === 'inside') { /* tripod only for rocket shots */ }
    dome.position.copy(camera.position); camera.updateMatrixWorld(true);
  }

  // ================================================================== OVERLAYS (drawn on a 2D canvas on top of the WebGL frame)
  const CYAN = '#3cc8ff', ORANGE = '#ffb347', RED = '#ff5b6b';
  const HUDS = [
    { t0: 4.0, t1: 6.5, title: 'SpinLaunch A-33', sub: ['suborbital test launcher', 'illustration'], size: 66, bar: false },
    { t0: 18.9, t1: 20.5, title: 'up to 1 hour', sub: ['spinning up'], size: 76 },
    { t0: 24.6, t1: 26.5, title: '10,000 g', sub: ['10,000 times its weight'], size: 88 },
    { t0: 28.6, t1: 32.4, title: '0.001 s', sub: ['300x faster than a blink'], size: 88 },
    { t0: 34.6, t1: 36.4, title: '27 Sep 2022 test', sub: [], size: 34, bar: false },
    { t0: 36.6, t1: 40.4, title: '25,000 ft', sub: ['nearly as high as Everest'], size: 88 },
    { t0: 40.6, t1: 42.5, title: '60 km', sub: ['6x higher than airliners fly'], size: 88 },
  ];
  const LABELS = [
    { t0: 8.8, t1: 10.0, text: 'satellite', color: CYAN, dx: 130, dy: -60, anchor: () => cutaway.localToWorld(cutaway.userData.anchors.satellite.clone()) },
    { t0: 8.8, t1: 10.0, text: 'small rocket', color: ORANGE, dx: -330, dy: 70, anchor: () => cutaway.localToWorld(cutaway.userData.anchors.small.clone()) },
    { t0: 10.3, t1: 11.9, text: 'fuel', color: ORANGE, dx: 120, dy: -40, anchor: () => flameRocket.localToWorld(flameRocket.userData.anchor.clone()) },
    { t0: 16.7, t1: 18.4, text: 'arm', color: CYAN, dx: 140, dy: -60, anchor: () => { const th = D.rotor.rotation.z; return V(7 * Math.cos(th), HUB + 7 * Math.sin(th), 0.5); } },
    { t0: 20.6, t1: 24.4, text: 'vacuum pumps', color: ORANGE, dx: -90, dy: -140, anchor: () => D.pumpsAnchor.clone() },
    { t0: 26.8, t1: 28.4, text: '2,000 kg', color: RED, dx: -20, dy: -150, big: true, noLine: true, anchor: () => H.scale.localToWorld(H.carAnchor.clone()) },
  ];

  function drawOverlay(ctx, f, scale = 1) {
    const t = f / FPS, Wd = CONFIG.width, Ht = CONFIG.height; ctx.save(); ctx.scale(scale, scale);
    const font = (px) => `800 ${px}px Inter, "Helvetica Neue", Arial, sans-serif`;
    const fade = (a, b) => clamp01(Math.min((t - a) / 0.18, (b - t) / 0.18));
    const text = (str, x, y, px, color = '#fff', align = 'left') => { ctx.font = font(px); ctx.textAlign = align; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(5, px * 0.12); ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.strokeText(str, x, y); ctx.fillStyle = color; ctx.fillText(str, x, y); };

    for (const h of HUDS) {
      if (t < h.t0 || t > h.t1) continue; ctx.globalAlpha = fade(h.t0, h.t1); const x = 114, y = 392;
      text(h.title, x, y, h.size); ctx.font = font(h.size); const w = ctx.measureText(h.title).width;
      if (h.bar !== false) { ctx.fillStyle = CYAN; ctx.fillRect(x, y + 16, w, 6); }
      h.sub.forEach((s, i) => text(s, x, y + 64 + i * 50, 40));
    }
    for (const l of LABELS) {
      if (t < l.t0 || t > l.t1) continue; ctx.globalAlpha = fade(l.t0, l.t1);
      const p = l.anchor().project(camera); if (p.z > 1) continue; const ax = (p.x * 0.5 + 0.5) * Wd, ay = (-p.y * 0.5 + 0.5) * Ht; const tx = ax + l.dx, ty = ay + l.dy;
      if (!l.noLine) { ctx.strokeStyle = l.color; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(tx, ty + 8); ctx.stroke(); ctx.fillStyle = l.color; ctx.beginPath(); ctx.arc(ax, ay, 7, 0, 7); ctx.fill(); }
      text(l.text, tx, ty, l.big ? 64 : 32, l.color, 'center');
    }
    ctx.globalAlpha = 0.55; text(CONFIG.watermark, Wd - 70, 262, 28, '#fff', 'right');
    ctx.restore();
  }

  // Composite the original 2D title cards and callouts into the 3D canvas.
  const overlayCanvas = document.createElement('canvas');
  overlayCanvas.width = CONFIG.width;
  overlayCanvas.height = CONFIG.height;
  const overlayContext = overlayCanvas.getContext('2d');
  const overlayTexture = new THREE.CanvasTexture(overlayCanvas);
  overlayTexture.colorSpace = THREE.SRGBColorSpace;
  overlayTexture.minFilter = THREE.LinearFilter;
  overlayTexture.magFilter = THREE.LinearFilter;
  const viewHeight = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const overlay = new THREE.Mesh(
    new THREE.PlaneGeometry(viewHeight * camera.aspect, viewHeight),
    new THREE.MeshBasicMaterial({ map: overlayTexture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
  );
  overlay.position.set(0, 0, -1);
  overlay.renderOrder = 10000;
  camera.add(overlay);

  function update(timeSeconds) {
    const frame = Math.floor(Math.max(0, Number(timeSeconds) || 0) * FPS + 1e-6);
    setFrame(frame);
    renderer.toneMappingExposure = S.exposure;
    overlayContext.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    drawOverlay(overlayContext, frame);
    overlayTexture.needsUpdate = true;
  }

  update(0);
  return { update };
}
