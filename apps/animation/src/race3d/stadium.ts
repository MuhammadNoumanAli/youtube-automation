import * as THREE from 'three';
import { createSpineSampler, curvatureAt, surfaceAt, yawOf, type SpineSampler } from './spine';
import { RACE_COUNTRIES } from '../race/countries';
import type { Race3DData } from './scene';
import type { ShotPlan } from './shots';

/**
 * The arena around the track.
 *
 * A ribbon floating in an empty box reads as a physics test no matter how good the lighting is. This module turns
 * the recorded centreline into a stadium: raked grandstands with a crowd, floodlight masts with visible beams,
 * scrolling LED band boards, painted kerbs, start and finish gantries and a row of national flags.
 *
 * Everything is instanced and shares as few materials as possible, because this runs on an integrated GPU inside
 * a headless browser: the whole kit is ~21k triangles in about a dozen draw calls, and nothing in it casts shadows
 * (the key light's shadow frustum only covers the pack anyway).
 *
 * All randomness comes from a seeded PRNG and all animation is a function of the frame number, so two render
 * passes produce identical pixels.
 */

export interface Arena {
  group: THREE.Group;
  update: (frame: number, fps: number) => void;
  dispose: () => void;
  stats: { instances: number; meshes: number; triangles: number };
}

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Placement {
  position: THREE.Vector3;
  scale: THREE.Vector3;
  quaternion: THREE.Quaternion;
  color?: THREE.Color;
}

function orient(x: number, y: number, z = 0, order: THREE.EulerOrder = 'YXZ'): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order));
}

function fillInstanced(mesh: THREE.InstancedMesh, items: Placement[]) {
  const m = new THREE.Matrix4();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    m.compose(it.position, it.quaternion, it.scale);
    mesh.setMatrixAt(i, m);
    if (it.color) mesh.setColorAt(i, it.color);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
}

function panelTexture(text: string, fg = '#a9f4ff', bg = '#03080f', width = 512, height = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = fg;
    ctx.font = `bold ${Math.round(height * 0.6)}px system-ui, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text.toUpperCase(), width / 2, height / 2 + 4);
    ctx.strokeStyle = 'rgba(120,220,255,0.5)';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, width - 6, height - 6);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * LED ribbon texture: a ticker strip of the race title and the competing nations, tiled along the track and
 * scrolled by the animation update.
 */
function ledTexture(title: string, countries: string[]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // an unlit panel has to be brighter than the lit geometry around it or it reads as a shadow cut into the stand
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, '#1a74a8');
    grad.addColorStop(0.5, '#2fb2e2');
    grad.addColorStop(1, '#166896');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // a faint vertical seam every 256 px keeps the tile edge from disappearing without breaking the panel into dashes
    ctx.fillStyle = 'rgba(4,34,56,0.22)';
    for (let x = 0; x < canvas.width; x += 256) ctx.fillRect(x, 0, 2, canvas.height);
    const names = countries.map((id) => (RACE_COUNTRIES[id]?.name ?? id).toUpperCase());
    const words = [title.toUpperCase(), ...names, 'WORLD MARBLE RACE'];
    ctx.font = 'bold 58px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    let x = 12;
    for (const word of words) {
      const label = `${word}   ◆   `;
      const w = ctx.measureText(label).width;
      if (x + w > canvas.width) break;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, x, canvas.height / 2 + 3);
      x += w;
    }
    // light scanlines plus dark bezels: the board reads as one continuous lit panel with a frame
    ctx.fillStyle = 'rgba(0,20,36,0.14)';
    for (let y = 0; y < canvas.height; y += 8) ctx.fillRect(0, y, canvas.width, 2);
    ctx.fillStyle = 'rgba(2,16,28,0.7)';
    ctx.fillRect(0, 0, canvas.width, 6);
    ctx.fillRect(0, canvas.height - 6, canvas.width, 6);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** A ribbon that follows the track at a fixed lateral offset and height, with arc-length based UVs. */
function trackRibbon(
  sampler: SpineSampler,
  opts: { from: number; to: number; step: number; offset: number; yBase: number; ySize: number; uPerMetre?: number },
): { positions: number[]; uvs: number[]; indices: number[] } {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const p = new THREE.Vector3();
  const uPerMetre = opts.uPerMetre ?? 0.06;
  let count = 0;
  for (let s = opts.from; s <= opts.to; s += opts.step) {
    surfaceAt(sampler, s, opts.offset, p);
    positions.push(p.x, p.y + opts.yBase, p.z, p.x, p.y + opts.yBase + opts.ySize, p.z);
    uvs.push(s * uPerMetre, 0, s * uPerMetre, 1);
    if (count > 0) {
      const a = (count - 1) * 2;
      const b = count * 2;
      indices.push(a, a + 1, b + 1, a, b + 1, b);
    }
    count++;
  }
  return { positions, uvs, indices };
}

/** Painted kerb cells along both wall bases, alternating red and white every half metre. */
function kerbGeometry(sampler: SpineSampler, halfW: number, from: number, to: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const cell = 0.5;
  const inner = halfW - 0.16;
  const outer = halfW - 0.005;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const d = new THREE.Vector3();
  const red = new THREE.Color('#a81c33');
  const white = new THREE.Color('#b9c8dd');
  let base = 0;
  let i = 0;
  for (let s = from; s < to - cell; s += cell) {
    for (const side of [1, -1]) {
      surfaceAt(sampler, s, side * inner, a);
      surfaceAt(sampler, s, side * outer, b);
      surfaceAt(sampler, s + cell, side * outer, c);
      surfaceAt(sampler, s + cell, side * inner, d);
      positions.push(a.x, a.y + 0.012, a.z, b.x, b.y + 0.012, b.z, c.x, c.y + 0.012, c.z, d.x, d.y + 0.012, d.z);
      const col = i % 2 === 0 ? red : white;
      for (let k = 0; k < 4; k++) colors.push(col.r, col.g, col.b);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      base += 4;
    }
    i++;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * The lowest world height any shot reaches while it is out to one side of the track.
 *
 * Grandstands are solid, so a bank built where a camera swings wide slides straight across the lens. Rather than
 * punch holes in the stands, each section stops growing below the lowest shot that flies over it: the bank is
 * shorter exactly where a camera needs the room and continuous everywhere else. The lateral band matters just as
 * much — a rail cam two metres off the centreline has no business deciding how tall the stands are.
 */
function cameraClearance(plan: ShotPlan, sampler: SpineSampler, total: number) {
  const pose = sampler(0);
  const probe = new THREE.Vector3();
  const samples: { s: number; lat: number; y: number }[] = [];
  for (let f = 0; f < plan.frames; f += 2) {
    const x = plan.poseOf[f * 6];
    const y = plan.poseOf[f * 6 + 1];
    const z = plan.poseOf[f * 6 + 2];
    let bestS = 0;
    let bd = Infinity;
    for (let q = 0; q <= total; q += 0.5) {
      const p = sampler(q, pose);
      const dx = x - p.p.x;
      const dz = z - p.p.z;
      const d = dx * dx + dz * dz;
      if (d < bd) {
        bd = d;
        bestS = q;
      }
    }
    sampler(bestS, pose);
    probe.set(x - pose.p.x, 0, z - pose.p.z);
    samples.push({ s: bestS, lat: probe.x * pose.side.x + probe.z * pose.side.z, y });
  }
  return (s: number, side: number, latFrom: number, latTo: number) => {
    let out = Infinity;
    for (const c of samples) {
      if (Math.abs(c.s - s) > 3.4) continue;
      if (Math.sign(c.lat) !== side) continue;
      const a = Math.abs(c.lat);
      if (a < latFrom || a > latTo) continue;
      if (c.y < out) out = c.y;
    }
    return out;
  };
}

export function buildArena(data: Race3DData, flags: Map<string, HTMLCanvasElement>, plan: ShotPlan, seed = 20260411): Arena {
  const rand = prng(seed);
  const group = new THREE.Group();
  const sampler = createSpineSampler(data.track.spine);
  const halfW = data.track.width / 2;
  const total = data.track.totalS;
  const finishS = data.track.finishS;
  const gateS = data.track.gateS ?? 2.05;

  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures: THREE.Texture[] = [];
  let instances = 0;
  let triangles = 0;
  let meshes = 0;

  const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    geometries.add(geo);
    materials.add(mat);
    return new THREE.Mesh(geo, mat);
  };

  const addInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material, items: Placement[]) => {
    if (!items.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    fillInstanced(mesh, items);
    geometries.add(geo);
    materials.add(mat);
    instances += items.length;
    triangles += (geo.index ? geo.index.count / 3 : 0) * items.length;
    meshes++;
    group.add(mesh);
    return mesh;
  };

  const box = new THREE.BoxGeometry(1, 1, 1);
  const tmp = new THREE.Vector3();
  const pose = sampler(0);

  // ---- grandstands: two facing banks of raked seating, only where the track runs straight.
  // Each row is a column that runs all the way down to the arena floor: the track itself sits 8-17 m above it, and
  // a bank of seats floating at track level with empty air underneath is what makes a scene read as a test scene.
  const tiers: Placement[] = [];
  const crowd: Placement[] = [];
  const roofs: Placement[] = [];
  const crowdPalette = ['#e8eef8', '#d8203a', '#1f7bff', '#ffd166', '#38e8ff', '#f4f4f5', '#8b5cf6', '#22c55e']
    // spectators must never out-shine the track: pushed down in brightness and pulled toward the arena's grey-blue
    .map((c) => new THREE.Color(c).multiplyScalar(0.5).lerp(new THREE.Color('#43566f'), 0.42));
  const standStep = 1.7;
  const standLength = 1.9; // slightly more than the step so consecutive sections fuse into one bank
  const clearY = cameraClearance(plan, sampler, total);
  const standDepth = 0.76; // a tier column is this wide, and a camera anywhere over it has to clear the whole row
  for (let s = 7.5; s < total - 6.5; s += standStep) {
    if (curvatureAt(sampler, s) > 0.03) continue;
    for (const side of [1, -1]) {
      const yaw = yawOf(sampler(s, pose));
      const q = orient(0, yaw);
      let topRow = 0;
      let rows = 0;
      for (let k = 0; k < 4; k++) {
        const offset = side * (halfW + 2.6 + k * 0.76);
        surfaceAt(sampler, s, offset, tmp);
        const seatY = Math.max(0.6, tmp.y + 0.05 + k * 0.62); // raked: every row sits higher than the one before
        const room = clearY(s, side, Math.abs(offset) - standDepth, Math.abs(offset) + standDepth);
        if (seatY > room - 0.35) break; // a camera flies over this row: keep the bank below it
        tiers.push({
          position: new THREE.Vector3(tmp.x, seatY / 2, tmp.z),
          scale: new THREE.Vector3(0.76, seatY, standLength),
          quaternion: q,
        });
        topRow = Math.max(topRow, seatY);
        rows++;
        for (let j = 0; j < 3; j++) {
          for (let r = 0; r < 2; r++) {
            if (rand() > 0.82) continue; // not every seat is taken
            const seatOffset = offset + side * (r * 0.3 - 0.15);
            surfaceAt(sampler, s + (j - 1) * 0.55, seatOffset, tmp);
            crowd.push({
              position: new THREE.Vector3(tmp.x, seatY + 0.16, tmp.z),
              scale: new THREE.Vector3(0.19, 0.32, 0.17),
              quaternion: q,
              color: crowdPalette[Math.floor(rand() * crowdPalette.length)],
            });
          }
        }
      }
      surfaceAt(sampler, s, side * (halfW + 4.9), tmp);
      // a cantilevered canopy sits just above the top row, and only where the shots overhead leave headroom
      const roofY = topRow + 1.1;
      const roofRoom = clearY(s, side, halfW + 4.9 - 3.2, halfW + 4.9 + 3.2);
      if (rows === 4 && roofY + 0.25 < roofRoom - 0.9) roofs.push({
        position: new THREE.Vector3(tmp.x, roofY, tmp.z),
        scale: new THREE.Vector3(5.4, 0.22, standLength + 1.6),
        quaternion: q,
      });
    }
  }
  const standConcrete = new THREE.MeshLambertMaterial({ color: 0x2a4364 });
  addInstanced(box, standConcrete, tiers);
  addInstanced(box, new THREE.MeshLambertMaterial({ color: 0xffffff }), crowd);
  addInstanced(box, new THREE.MeshLambertMaterial({ color: 0x16273e }), roofs);

  // ---- floodlights: mast, lamp head and a visible beam, so the arena has a reason to be bright
  const masts: Placement[] = [];
  const heads: Placement[] = [];
  const beams: Placement[] = [];
  let tower = 0;
  for (let s = 9; s < total - 8; s += 12.5) {
    const side = tower % 2 === 0 ? 1 : -1;
    tower++;
    const yaw = yawOf(sampler(s, pose));
    const offset = side * (halfW + 7.6);
    surfaceAt(sampler, s, offset, tmp);
    const baseY = tmp.y;
    const at = (dy: number) => new THREE.Vector3(tmp.x, baseY + dy, tmp.z);
    // the mast is grounded: it stands on the arena floor and rises above the track, instead of floating beside the ribbon
    const mastH = baseY + 15.2;
    masts.push({ position: new THREE.Vector3(tmp.x, mastH / 2, tmp.z), scale: new THREE.Vector3(0.34, mastH, 0.34), quaternion: orient(0, yaw) });
    heads.push({ position: at(15.2), scale: new THREE.Vector3(2.4, 0.62, 0.45), quaternion: orient(side * 0.5, yaw) });
    // cone apex (uv v = 1) sits at the lamp, the wide end on the arena floor
    beams.push({ position: at(7.6), scale: new THREE.Vector3(1, 1, 1), quaternion: orient(-side * 0.34, yaw) });
  }
  addInstanced(box, new THREE.MeshLambertMaterial({ color: 0x14202f }), masts);
  addInstanced(box, new THREE.MeshBasicMaterial({ color: 0xdceeff }), heads);

  const beamGeo = new THREE.ConeGeometry(4.8, 15.2, 16, 1, true);
  const beamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { tint: { value: new THREE.Color('#9fd8ff') }, strength: { value: 0.3 } },
    vertexShader: 'varying float vH; void main() { vH = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader:
      'uniform vec3 tint; uniform float strength; varying float vH; void main() { float a = pow(clamp(vH, 0.0, 1.0), 2.2) * strength; gl_FragColor = vec4(tint * a, a); }',
  });
  addInstanced(beamGeo, beamMat, beams);

  // ---- trackside pylons: cheap parallax markers that make the speed read
  // ---- the structure the ribbon sits on: a spine beam and piers down to the arena floor.
  // Without it the track reads as a decal floating in the dark, which is the single biggest giveaway of a test scene.
  const spineBeams: Placement[] = [];
  const piers: Placement[] = [];
  for (let s = 0.5; s < total - 0.5; s += 1.6) {
    const yaw = yawOf(sampler(s, pose));
    surfaceAt(sampler, s, 0, tmp);
    spineBeams.push({
      position: new THREE.Vector3(tmp.x, tmp.y - 0.24, tmp.z),
      scale: new THREE.Vector3(data.track.width + 0.55, 0.34, 1.7),
      quaternion: orient(0, yaw),
    });
  }
  for (let s = 2.5; s < total - 2.5; s += 4.4) {
    const yaw = yawOf(sampler(s, pose));
    surfaceAt(sampler, s, 0, tmp);
    const h = tmp.y - 0.2; // the arena floor is at y = 0
    if (h < 1.2) continue;
    piers.push({
      position: new THREE.Vector3(tmp.x, h / 2, tmp.z),
      scale: new THREE.Vector3(data.track.width + 0.2, h, 1.1),
      quaternion: orient(0, yaw),
    });
  }
  const concrete = new THREE.MeshLambertMaterial({ color: 0x27405e });
  addInstanced(box, concrete, spineBeams);
  addInstanced(box, concrete, piers);

  // ---- LED ad boards: a barrier ring hugging the outside of the glass walls. It has to overlap the wall tops — a
  // chase camera looks down the track, so a board set below the ribbon's own surface disappears behind the floor.
  const led = ledTexture(data.title || 'Marble Race 3D', data.countries);
  textures.push(led);
  const ledMat = new THREE.MeshBasicMaterial({ map: led, side: THREE.DoubleSide });
  for (const side of [1, -1]) {
    // tile at the canvas aspect (8:1) so the ticker text keeps its proportions instead of smearing across the stand
    const rib = trackRibbon(sampler, {
      from: 0.5,
      to: total - 0.5,
      step: 0.6,
      offset: side * (halfW + 1.25),
      yBase: 0.15,
      ySize: 0.7,
      uPerMetre: 1 / (0.7 * 8),
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rib.positions), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(rib.uvs), 2));
    geo.setIndex(rib.indices);
    const mesh = addMesh(geo, ledMat);
    mesh.frustumCulled = false;
    group.add(mesh);
    meshes++;
    triangles += rib.indices.length / 3;
  }

  // ---- painted kerbs
  const kerbGeo = kerbGeometry(sampler, halfW, 0.5, total - 0.5);
  const kerb = addMesh(kerbGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  kerb.renderOrder = 1;
  group.add(kerb);
  meshes++;
  triangles += (kerbGeo.index?.count ?? 0) / 3;

  // ---- start and finish gantries
  const steel = new THREE.MeshLambertMaterial({ color: 0x101a2c });
  const gantry = (s: number, label: string, span: number, height: number, color: string) => {
    const yaw = yawOf(sampler(s, pose));
    const q = orient(0, yaw);
    const items: Placement[] = [];
    for (const side of [1, -1]) {
      surfaceAt(sampler, s, side * (halfW + 0.55), tmp);
      items.push({ position: new THREE.Vector3(tmp.x, tmp.y + height / 2, tmp.z), scale: new THREE.Vector3(0.34, height, 0.34), quaternion: q });
    }
    surfaceAt(sampler, s, 0, tmp);
    items.push({ position: new THREE.Vector3(tmp.x, tmp.y + height, tmp.z), scale: new THREE.Vector3(span, 0.42, 0.3), quaternion: q });
    addInstanced(box, steel, items);

    const tex = panelTexture(label, color);
    textures.push(tex);
    const panel = addMesh(new THREE.PlaneGeometry(span * 0.7, 0.6), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
    surfaceAt(sampler, s, 0, panel.position);
    panel.position.y += height - 0.14;
    panel.rotation.y = yaw;
    group.add(panel);
    meshes++;
    triangles += 2;
  };
  gantry(gateS, 'START', data.track.width + 1.6, 2.9, '#a9f4ff');
  gantry(finishS, 'FINISH', data.track.width + 2.2, 3.7, '#ffe6a8');

  // ---- flags of the competing countries beside the finish
  const poleGeo = new THREE.CylinderGeometry(0.035, 0.035, 2.7, 6);
  const poles: Placement[] = [];
  const flagMeshes: { mesh: THREE.Mesh; base: number; phase: number }[] = [];
  const ids = data.countries.slice(0, 12);
  ids.forEach((id, i) => {
    const side = i % 2 === 0 ? 1 : -1;
    const s = finishS - 7.5 + Math.floor(i / 2) * 1.7;
    const p = sampler(s, pose);
    surfaceAt(sampler, s, side * (halfW + 1.5), tmp);
    poles.push({ position: new THREE.Vector3(tmp.x, tmp.y + 1.35, tmp.z), scale: new THREE.Vector3(1, 1, 1), quaternion: orient(0, 0) });
    const canvas = flags.get(id);
    if (!canvas) return;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    textures.push(tex);
    const flag = addMesh(new THREE.PlaneGeometry(1.05, 0.66), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
    flag.position.set(
      tmp.x + p.side.x * side * 0.55,
      tmp.y + 2.3,
      tmp.z + p.side.z * side * 0.55,
    );
    flag.rotation.y = side * 0.4;
    group.add(flag);
    meshes++;
    triangles += 2;
    flagMeshes.push({ mesh: flag, base: side * 0.4, phase: i * 0.7 });
  });
  addInstanced(poleGeo, new THREE.MeshLambertMaterial({ color: 0x9fb6d4 }), poles);

  let disposed = false;
  return {
    group,
    stats: { instances, meshes, triangles: Math.round(triangles) },
    update: (frame: number, fps: number) => {
      const t = frame / Math.max(1, fps);
      led.offset.x = -t * 0.22;
      for (const f of flagMeshes) {
        f.mesh.rotation.y = f.base + Math.sin(t * 2.4 + f.phase) * 0.22;
        f.mesh.scale.x = 0.94 + Math.sin(t * 3.1 + f.phase) * 0.06;
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const tx of textures) tx.dispose();
      group.clear();
    },
  };
}
