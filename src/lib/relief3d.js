// Interactive 3D relief of a real corridor (three.js). Loaded only when the section is near the screen,
// and rendered only while it is visible.
import {
  Scene, PerspectiveCamera, WebGLRenderer, Group, Mesh, BufferGeometry, BufferAttribute, MeshStandardMaterial, MeshBasicMaterial,
  DirectionalLight, HemisphereLight, CatmullRomCurve3, Vector3, TubeGeometry, Color, BoxGeometry, CylinderGeometry, LineSegments,
  ShaderMaterial, PlaneGeometry, CanvasTexture, BackSide, DoubleSide, PCFShadowMap, MathUtils,
} from 'three';

const SIZE = 10;       // longest side of the block, in scene units
const HEIGHT_X = 2;    // vertical exaggeration
const PALETTE = {
  day: { ramp: [[0, '#e2ead9'], [500, '#c6d8bb'], [1400, '#a3c2a0'], [2400, '#83aa88'], [3200, '#a9b49f'], [3900, '#d6d9cf'], [4400, '#ffffff']], wall: '#1e3a2c', wall2: '#2b5340', contour: '#1e3a2c', casing: '#ffffff', sky: '#ffffff', ground: '#9fb3a2', sun: '#fff1da', sunI: 3.1, hemi: 1.75, rain: '#3f6f96', shadow: 0.3 },
  night: { ramp: [[0, '#3a5145'], [500, '#3f5f4d'], [1400, '#477059'], [2400, '#558268'], [3200, '#788e82'], [3900, '#a9b8af'], [4400, '#eef4f0']], wall: '#0a100d', wall2: '#16241d', contour: '#0b130f', casing: '#0a100d', sky: '#a9c6d8', ground: '#16241d', sun: '#cfe0ff', sunI: 2.6, hemi: 1.2, rain: '#9cc3e0', shadow: 0.55 },
};
const RISK = [[0, '#3d8b57'], [0.22, '#7aa14a'], [0.35, '#e0a02c'], [0.5, '#e05d3c'], [0.72, '#9b1c1c']].map(([s, c]) => [s, new Color(c)]);
const ramp = (stops, v, out) => {
  if (v <= stops[0][0]) return out.copy(stops[0][1]);
  for (let i = 1; i < stops.length; i++) if (v <= stops[i][0]) return out.lerpColors(stops[i - 1][1], stops[i][1], (v - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  return out.copy(stops.at(-1)[1]);
};

export function createRelief(host, { theme = 'day', reduced = false, onFrame } = {}) {
  const P = PALETTE[theme];
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  let dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 860 ? 1.75 : 2);
  renderer.setPixelRatio(dpr);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  host.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(28, 1, 0.1, 100);
  scene.add(new HemisphereLight(P.sky, P.ground, P.hemi));
  const sun = new DirectionalLight(P.sun, P.sunI);
  sun.position.set(-7, 7.5, -5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -7.5, right: 7.5, top: 7.5, bottom: -7.5, near: 1, far: 24 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);

  // soft contact shadow under the block
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const cx = cv.getContext('2d'), gr = cx.createRadialGradient(128, 128, 30, 128, 128, 128);
  gr.addColorStop(0, `rgba(10,22,15,${P.shadow})`); gr.addColorStop(0.55, `rgba(10,22,15,${P.shadow * 0.45})`); gr.addColorStop(1, 'rgba(10,22,15,0)');
  cx.fillStyle = gr; cx.fillRect(0, 0, 256, 256);
  const floor = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: new CanvasTexture(cv), transparent: true, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const uniforms = { uWet: { value: 0 }, uLine: { value: new Color(P.contour) } };
  const terrainMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  terrainMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aElev; varying float vElev;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvElev = aElev;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying float vElev; uniform float uWet; uniform vec3 uLine;
      float contour(float every) { float v = vElev / every; float w = fwidth(v); return (1.0 - smoothstep(0.0, 1.3, abs(fract(v - 0.5) - 0.5) / max(w, 1e-5))) * (1.0 - smoothstep(0.35, 0.8, w)); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, uLine, contour(250.0) * 0.2 + contour(1000.0) * 0.3);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.74, 0.82, 0.88), uWet);`);
  };
  const wallMat = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide });
  const roadMat = new MeshBasicMaterial({ vertexColors: true });
  const casingMat = new MeshBasicMaterial({ color: P.casing, side: BackSide });
  const ghostMat = new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.2, depthTest: false, depthWrite: false });

  // the truck: a small toy, deliberately not to scale
  const truck = new Group();
  const box = (w, h, d, x, y, color) => { const m = new Mesh(new BoxGeometry(w, h, d), new MeshStandardMaterial({ color, roughness: 0.55 })); m.position.set(x, y, 0); truck.add(m); };
  box(0.3, 0.17, 0.15, -0.055, 0.15, '#e05d3c');
  box(0.11, 0.13, 0.14, 0.165, 0.13, '#f5f4ee');
  box(0.012, 0.055, 0.115, 0.222, 0.155, '#16241d');
  box(0.44, 0.025, 0.12, 0, 0.058, '#16241d');
  const wheelG = new CylinderGeometry(0.036, 0.036, 0.165, 14), wheelM = new MeshStandardMaterial({ color: '#111d17', roughness: 0.8 });
  for (const x of [-0.15, -0.07, 0.15]) { const w = new Mesh(wheelG, wheelM); w.rotation.x = Math.PI / 2; w.position.set(x, 0.036, 0); truck.add(w); }

  truck.scale.setScalar(1.55);

  // rain
  const DROPS = 2200;
  const rp = new Float32Array(DROPS * 6), rs = new Float32Array(DROPS * 2), rt = new Float32Array(DROPS * 2);
  for (let i = 0; i < DROPS; i++) {
    const x = Math.random() - 0.5, z = Math.random() - 0.5, s = Math.random();
    rp.set([x, 0, z, x, 0, z], i * 6); rs.set([s, s], i * 2); rt.set([0, 1], i * 2);
  }
  const rainG = new BufferGeometry();
  rainG.setAttribute('position', new BufferAttribute(rp, 3));
  rainG.setAttribute('aSeed', new BufferAttribute(rs, 1));
  rainG.setAttribute('aTip', new BufferAttribute(rt, 1));
  const rainU = { uT: { value: 0 }, uH: { value: 4 }, uW: { value: 10 }, uD: { value: 7 }, uA: { value: 0 }, uC: { value: new Color(P.rain) } };
  const rain = new LineSegments(rainG, new ShaderMaterial({
    uniforms: rainU, transparent: true, depthWrite: false,
    vertexShader: `attribute float aSeed; attribute float aTip; uniform float uT, uH, uW, uD; varying float vA;
      void main() { float y = mod(aSeed * 57.0 - uT * (3.2 + fract(aSeed * 91.0) * 1.6), uH); vA = smoothstep(0.0, 0.5, y) * (1.0 - smoothstep(uH - 0.8, uH, y)) * (0.35 + 0.65 * aTip);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x * uW + aTip * 0.02, y + aTip * 0.2, position.z * uD, 1.0); }`,
    fragmentShader: 'uniform vec3 uC; uniform float uA; varying float vA; void main() { gl_FragColor = vec4(uC, vA * uA); }',
  }));
  rain.frustumCulled = false;
  scene.add(rain);

  let block = null, C = null; // current corridor
  const cam = { az: 0.6, pol: 1.04, vaz: 0, dist: 20, cy: 0, idleAt: 0 };
  const now = { rain: 0, target: 0, rise: reduced ? 1 : 0 };
  let playing = !reduced, visible = false, raf = 0, last = 0, dragging = false, alive = true;

  function setCorridor(link, grid, az) {
    if (block) { scene.remove(block); block.traverse((o) => { if (o !== truck && !truck.children.includes(o)) o.geometry?.dispose(); }); block.remove(truck); }
    const { nx, ny, wKm, hKm, d } = grid;
    const e = new Float32Array(nx * ny);
    for (let k = 0; k < d.length; k++) e[k] = d[k] + (k % nx ? e[k - 1] : k >= nx ? e[k - nx] : 0);
    let lo = Infinity, hi = -Infinity;
    for (const v of e) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const kmU = SIZE / Math.max(wKm, hKm), W = wKm * kmU, D = hKm * kmU, BASE = 0.42;
    const Y = (m) => BASE + ((m - lo) / 1000) * kmU * HEIGHT_X;
    block = new Group();

    // terrain
    const stops = P.ramp.map(([s, c]) => [s, new Color(c)]);
    const pos = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3), idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    const c = new Color();
    for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
      pos.set([(i / (nx - 1) - 0.5) * W, Y(e[k]), (j / (ny - 1) - 0.5) * D], k * 3);
      ramp(stops, e[k], c).toArray(col, k * 3);
    }
    for (let j = 0, q = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, f = a + nx, g = f + 1; idx.set([a, f, b, b, f, g], q); q += 6; }
    const tg = new BufferGeometry();
    tg.setAttribute('position', new BufferAttribute(pos, 3));
    tg.setAttribute('color', new BufferAttribute(col, 3));
    tg.setAttribute('aElev', new BufferAttribute(e, 1));
    tg.setIndex(new BufferAttribute(idx, 1));
    tg.computeVertexNormals();
    const terrain = new Mesh(tg, terrainMat);
    terrain.castShadow = terrain.receiveShadow = true;
    block.add(terrain);

    // cut sides, like a museum relief block
    const wp = [], wc = [], c1 = new Color(P.wall), c2 = new Color(P.wall2);
    const edge = (list) => { for (let i = 1; i < list.length; i++) { const a = list[i - 1] * 3, b = list[i] * 3; const A = [pos[a], pos[a + 1], pos[a + 2]], Bp = [pos[b], pos[b + 1], pos[b + 2]];
      wp.push(...A, A[0], 0, A[2], ...Bp, ...Bp, A[0], 0, A[2], Bp[0], 0, Bp[2]);
      for (const t of [1, 0, 1, 1, 0, 0]) wc.push(...(t ? c2 : c1).toArray()); } };
    const R = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    edge(R(nx, (i) => i)); edge(R(nx, (i) => (ny - 1) * nx + i)); edge(R(ny, (j) => j * nx)); edge(R(ny, (j) => j * nx + nx - 1));
    const wg = new BufferGeometry();
    wg.setAttribute('position', new BufferAttribute(new Float32Array(wp), 3));
    wg.setAttribute('color', new BufferAttribute(new Float32Array(wc), 3));
    block.add(new Mesh(wg, wallMat));

    // the road, draped on the terrain
    const heightAt = (gx, gy) => { const i = MathUtils.clamp(Math.floor(gx), 0, nx - 2), j = MathUtils.clamp(Math.floor(gy), 0, ny - 2), fx = gx - i, fy = gy - j, k = j * nx + i;
      return e[k] * (1 - fx) * (1 - fy) + e[k + 1] * fx * (1 - fy) + e[k + nx] * (1 - fx) * fy + e[k + nx + 1] * fx * fy; };
    const flat = link.geom.map(([lon, lat]) => [(lon - grid.west) / grid.dLon, (grid.north - lat) / grid.dLat]);
    const cum = [0]; for (let i = 1; i < flat.length; i++) cum.push(cum[i - 1] + Math.hypot(flat[i][0] - flat[i - 1][0], flat[i][1] - flat[i - 1][1]));
    const N = 1100, pts = [];
    for (let s = 0, k = 0; s <= N; s++) { const t = (cum.at(-1) * s) / N; while (k < flat.length - 2 && cum[k + 1] < t) k++; const f = (t - cum[k]) / (cum[k + 1] - cum[k] || 1);
      const gx = flat[k][0] + (flat[k + 1][0] - flat[k][0]) * f, gy = flat[k][1] + (flat[k + 1][1] - flat[k][1]) * f;
      pts.push(new Vector3((gx / (nx - 1) - 0.5) * W, Y(heightAt(gx, gy)) + 0.035, (gy / (ny - 1) - 0.5) * D)); }
    // even out small bumps so the ribbon reads as a road
    for (let r = 0; r < 3; r++) for (let i = 1; i < N; i++) pts[i].y = Math.max(pts[i].y, (pts[i - 1].y + pts[i + 1].y) / 2);
    const curve = new CatmullRomCurve3(pts);
    curve.arcLengthDivisions = 2200;
    const road = new TubeGeometry(curve, N, 0.032, 6), casing = new TubeGeometry(curve, N, 0.054, 6);
    road.setAttribute('color', new BufferAttribute(new Float32Array(road.attributes.position.count * 3), 3));
    block.add(new Mesh(casing, casingMat), new Mesh(road, roadMat));
    const ghost = new Mesh(road, ghostMat); ghost.renderOrder = 2; block.add(ghost);
    block.add(truck);
    scene.add(block);

    const top = Y(hi);
    let peak = 0; pts.forEach((p, i) => { if (p.y > pts[peak].y) peak = i; });
    C = { link, pts, N, road, W, D, top, marks: [pts[0], pts[peak], pts[N]], colors: null, model: null, km: 0, dir: 1 };
    floor.scale.set(W * 1.75, D * 1.75, 1);
    Object.assign(rainU.uH, { value: top + 1.6 }); rainU.uW.value = W; rainU.uD.value = D;
    cam.az = az; cam.vaz = 0;
    now.rise = reduced ? 1 : 0;
    resize();
    kick();
  }

  /** Per-km risks (0–1) and speeds; the road fades to the new colours. */
  function setModel(model, mm) {
    if (!C) return;
    C.model = model;
    now.target = MathUtils.clamp(mm / 200, 0, 1);
    if (reduced) now.rain = now.target;
    kick();
  }
  const tmp = new Color();
  function paintRoad(k) {
    const a = C.road.attributes.color, seg = C.model.segs, ring = 7;
    for (let s = 0; s <= C.N; s++) {
      ramp(RISK, seg[Math.min(seg.length - 1, Math.floor((s / C.N) * seg.length))].risk, tmp);
      for (let q = 0; q < ring; q++) { const i = (s * ring + q) * 3; for (let ch = 0; ch < 3; ch++) { const t = ch === 0 ? tmp.r : ch === 1 ? tmp.g : tmp.b; a.array[i + ch] += (t - a.array[i + ch]) * k; } }
    }
    a.needsUpdate = true;
  }

  const v1 = new Vector3(), v2 = new Vector3();
  let heading = 0, settled = 0, frames = 0, slow = 0;
  function frame(t) {
    raf = 0;
    if (!alive || !visible || !C) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    // drop resolution once if this device struggles
    if (++frames > 20 && dt > 0.034 && dpr > 1 && ++slow > 25) { dpr = 1; slow = 0; renderer.setPixelRatio(1); resize(); }

    if (now.rise < 1) { now.rise = Math.min(1, now.rise + dt / 1.5); block.scale.y = Math.max(0.02, 1 - (1 - now.rise) ** 4); renderer.shadowMap.needsUpdate = true; }
    now.rain += (now.target - now.rain) * Math.min(1, dt * 2.5);
    uniforms.uWet.value = now.rain * 0.8;
    rainU.uT.value += dt;
    rainU.uA.value = Math.min(0.75, now.rain * 1.5);
    rainG.setDrawRange(0, Math.floor(DROPS * (0.15 + 0.85 * now.rain)) * 2);
    rain.visible = now.rain > 0.02;
    sun.intensity = P.sunI * (1 - now.rain * 0.3);
    if (C.model) paintRoad(reduced ? 1 : Math.min(1, dt * 5));

    if (C.model && playing) {
      const seg = C.model.segs, i = Math.min(seg.length - 1, Math.floor((C.km / C.link.km) * seg.length));
      C.km += C.dir * dt * seg[i].kmh * (C.link.km / 1400); // speed follows the model, scaled to ~45 s a run
      if (C.km >= C.link.km || C.km <= 0) { C.km = MathUtils.clamp(C.km, 0, C.link.km); C.dir *= -1; }
    }
    const s = (C.km / C.link.km) * C.N, k = Math.min(C.N - 1, Math.floor(s));
    truck.position.lerpVectors(C.pts[k], C.pts[k + 1], s - k);
    v1.copy(C.pts[Math.max(0, k - 5)]); v2.copy(C.pts[Math.min(C.N, k + 6)]).sub(v1).multiplyScalar(C.dir);
    const want = Math.atan2(-v2.z, v2.x);
    heading += Math.atan2(Math.sin(want - heading), Math.cos(want - heading)) * Math.min(1, dt * 7);
    truck.rotation.set(0, heading, 0);
    truck.rotateZ(Math.atan2(v2.y, Math.hypot(v2.x, v2.z)) * 0.7);

    if (!dragging) {
      cam.az += cam.vaz * dt; cam.vaz *= Math.exp(-dt * 3);
      if (playing && t - cam.idleAt > 2500) cam.az += dt * 0.07;
    }
    const cy = cam.cy;
    camera.position.set(Math.sin(cam.az) * Math.sin(cam.pol) * cam.dist, cy + Math.cos(cam.pol) * cam.dist, Math.cos(cam.az) * Math.sin(cam.pol) * cam.dist);
    camera.lookAt(0, cy, 0);
    renderer.render(scene, camera);

    const w = host.clientWidth, h = host.clientHeight;
    const project = (p) => { v1.copy(p); v1.y *= block.scale.y; v1.project(camera); return [((v1.x + 1) / 2) * w, ((1 - v1.y) / 2) * h]; };
    const km = Math.min(C.link.spd.length - 1, Math.floor((C.km / C.link.km) * C.link.spd.length));
    v2.copy(truck.position); v2.y += 0.46;
    onFrame?.({ marks: C.marks.map(project), truck: project(v2), km: C.km, elev: C.link.elev[km + 1], risk: C.model?.segs[km].risk ?? 0 });

    // paused or reduced motion: keep going only until everything has settled
    settled = playing || dragging || Math.abs(cam.vaz) > 0.01 || Math.abs(now.target - now.rain) > 0.004 || now.rise < 1 || now.rain > 0.02 && !reduced ? 0 : settled + 1;
    if (settled < 40) raf = requestAnimationFrame(frame);
  }
  function kick() { settled = 0; if (!raf && alive && visible) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    if (C) {
      // nearest distance at which the block fits from every angle; its turning circle is what has to fit
      const half = Math.tan(MathUtils.degToRad(camera.fov / 2)), r = Math.hypot(C.W, C.D) / 2, sp = Math.sin(1.04), cp = Math.cos(1.04);
      for (cam.dist = 8; cam.dist < 60; cam.dist += 0.4) {
        let x = 0, lo = Infinity, hi = -Infinity;
        for (let a = 0; a < 6.28; a += 0.39) for (const y of [0, C.top]) {
          const f = r * Math.cos(a), depth = cam.dist - f * sp - y * cp, v = (y * sp - f * cp) / (depth * half);
          x = Math.max(x, Math.abs(r * Math.sin(a)) / (depth * half * camera.aspect)); lo = Math.min(lo, v); hi = Math.max(hi, v);
        }
        if (x < 1.02 && hi - lo < 1.86) { cam.cy = ((hi + lo) / 2) * cam.dist * half / sp; break; }
      }
    }
    camera.updateProjectionMatrix();
    kick();
  }
  const ro = new ResizeObserver(resize); ro.observe(host);
  const io = new IntersectionObserver(([x]) => { visible = x.isIntersecting; if (visible) kick(); }, { threshold: 0.05 }); io.observe(host);

  // drag to look around. On touch, vertical swipes still scroll the page.
  const el = renderer.domElement;
  let px = 0, py = 0, pt = 0;
  el.style.touchAction = 'pan-y';
  el.addEventListener('pointerdown', (e) => { dragging = true; cam.vaz = 0; px = e.clientX; py = e.clientY; pt = e.timeStamp; el.setPointerCapture(e.pointerId); kick(); });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - px, dy = e.clientY - py, ms = Math.max(8, e.timeStamp - pt);
    cam.az -= dx * 0.0065; cam.vaz = MathUtils.clamp((-dx * 0.0065 / ms) * 1000, -4, 4);
    if (e.pointerType === 'mouse') cam.pol = MathUtils.clamp(cam.pol - dy * 0.005, 0.35, 1.38);
    px = e.clientX; py = e.clientY; pt = e.timeStamp;
  });
  const up = (e) => { if (!dragging) return; dragging = false; if (e.timeStamp - pt > 80) cam.vaz = 0; cam.idleAt = performance.now(); kick(); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  const nudge = { ArrowLeft: [0.25, 0], ArrowRight: [-0.25, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] };
  host.addEventListener('keydown', (e) => { const n = nudge[e.key]; if (!n) return; e.preventDefault(); cam.az += n[0]; cam.pol = MathUtils.clamp(cam.pol + n[1], 0.35, 1.38); cam.idleAt = performance.now(); kick(); });

  return {
    setCorridor, setModel,
    setPlaying(p) { playing = p; kick(); },
    dispose() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); renderer.dispose(); renderer.forceContextLoss(); el.remove(); },
  };
}
