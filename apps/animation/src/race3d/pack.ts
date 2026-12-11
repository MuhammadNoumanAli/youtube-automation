import * as THREE from 'three';
import { RACE_COUNTRIES } from '../race/countries';
import type { Race3DData } from './scene';

/**
 * The pack: motion trails and broadcast name plates.
 *
 * Both are drawn from the recorded per-frame transforms, so they stay a pure function of race3d.json and cost
 * nothing to reproduce. Everything here is instanced-free but tiny: eight marbles at sixteen trail samples is a
 * couple of hundred triangles, which matters because the whole look pass still has to render on an Intel HD 520.
 */

const TRAIL_SAMPLES = 16;
const TRAIL_STEP = 2; // frames between trail samples: ~1 s of streak at 30 fps
const TRAIL_WIDTH = 0.11;
const PLATE_LIMIT = 3;
const PLATE_RANGE = 17; // metres: a plate for a marble this far away is unreadable at 720p anyway
const PLATE_SHARE = 0.2; // fraction of the frame width a plate occupies, whatever the distance
const PLATE_ASPECT = 0.258; // 320x84 canvas

export interface Pack {
  group: THREE.Group;
  /** @param show bitmask from the shot plan: 1 = name plates, 2 = motion trails */
  update: (frame: number, camera: THREE.PerspectiveCamera, show?: number) => void;
  dispose: () => void;
}

function plateTexture(name: string, accent: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 84;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const r = 14;
    ctx.beginPath();
    ctx.moveTo(r, 1);
    ctx.lineTo(canvas.width - r, 1);
    ctx.quadraticCurveTo(canvas.width - 1, 1, canvas.width - 1, r);
    ctx.lineTo(canvas.width - 1, canvas.height - r);
    ctx.quadraticCurveTo(canvas.width - 1, canvas.height - 1, canvas.width - r, canvas.height - 1);
    ctx.lineTo(r, canvas.height - 1);
    ctx.quadraticCurveTo(1, canvas.height - 1, 1, canvas.height - r);
    ctx.lineTo(1, r);
    ctx.quadraticCurveTo(1, 1, r, 1);
    ctx.closePath();
    ctx.fillStyle = 'rgba(4,13,26,0.88)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = accent;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fillRect(9, 9, 8, canvas.height - 18);
    const label = name.toUpperCase();
    ctx.font = 'bold 42px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f4fbff';
    // shrink to fit rather than clip: a truncated country name is worse than a small one
    let size = 42;
    while (ctx.measureText(label).width > canvas.width - 40 && size > 20) {
      size -= 2;
      ctx.font = `bold ${size}px system-ui, "Segoe UI", sans-serif`;
    }
    ctx.fillText(label, 26, canvas.height / 2 + 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildPack(data: Race3DData): Pack {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const perp = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();

  interface MarblePack {
    marble: Race3DData['marbles'][number];
    trail: THREE.Mesh;
    positions: Float32Array;
    colors: Float32Array;
    plate: THREE.Sprite;
    accent: THREE.Color;
  }

  const items: MarblePack[] = data.marbles.map((marble) => {
    const accent = new THREE.Color(RACE_COUNTRIES[marble.id]?.accent ?? '#63dcff');

    const positions = new Float32Array(TRAIL_SAMPLES * 2 * 3);
    const colors = new Float32Array(TRAIL_SAMPLES * 2 * 3);
    const indices: number[] = [];
    for (let k = 0; k < TRAIL_SAMPLES - 1; k++) {
      const i0 = k * 2;
      const i1 = (k + 1) * 2;
      indices.push(i0, i0 + 1, i1 + 1, i0, i1 + 1, i1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(indices);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const trail = new THREE.Mesh(geo, mat);
    trail.frustumCulled = false;
    trail.renderOrder = 4;
    geometries.push(geo);
    materials.push(mat);
    group.add(trail);

    const name = RACE_COUNTRIES[marble.id]?.name ?? marble.id;
    const tex = plateTexture(name, `#${accent.getHexString()}`);
    textures.push(tex);
    const plateMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, toneMapped: false });
    materials.push(plateMat);
    const plate = new THREE.Sprite(plateMat);
    plate.scale.set(1.24, 0.32, 1);
    plate.renderOrder = 12;
    plate.visible = false;
    group.add(plate);

    return { marble, trail, positions, colors, plate, accent };
  });

  const sample = (marble: Race3DData['marbles'][number], frame: number, back: number, out: THREE.Vector3) => {
    const arr = marble.frames;
    const idx = Math.max(0, Math.min(arr.length - 1, frame - back));
    const p = arr[idx];
    return out.set(p[0], p[1], p[2]);
  };

  const update = (frame: number, camera: THREE.PerspectiveCamera, show = 3) => {
    const trails = (show & 2) !== 0;
    for (const it of items) {
      it.plate.visible = false;
      it.trail.visible = trails;
      if (!trails) continue;
      const { positions, colors, accent } = it;
      for (let k = 0; k < TRAIL_SAMPLES; k++) {
        sample(it.marble, frame, k * TRAIL_STEP, a);
        sample(it.marble, frame, (k + 1) * TRAIL_STEP, b);
        dir.subVectors(a, b);
        if (dir.lengthSq() < 1e-8) dir.copy(a).sub(camera.position).negate();
        dir.normalize();
        perp.crossVectors(up, dir);
        if (perp.lengthSq() < 1e-8) perp.set(1, 0, 0);
        perp.normalize().multiplyScalar(TRAIL_WIDTH * (1 - k / TRAIL_SAMPLES) * 0.5 + 0.015);
        const o = k * 6;
        positions[o] = a.x - perp.x;
        positions[o + 1] = a.y - perp.y;
        positions[o + 2] = a.z - perp.z;
        positions[o + 3] = a.x + perp.x;
        positions[o + 4] = a.y + perp.y;
        positions[o + 5] = a.z + perp.z;
        // additive blending: black is transparent, so fading to zero is all the alpha ramp needs. Kept under
        // unity because a camera looking back down the track stacks sixteen of these ribbons on the same pixels
        const fade = (1 - k / TRAIL_SAMPLES) ** 1.7 * 0.7;
        colors[o] = accent.r * fade;
        colors[o + 1] = accent.g * fade;
        colors[o + 2] = accent.b * fade;
        colors[o + 3] = colors[o];
        colors[o + 4] = colors[o + 1];
        colors[o + 5] = colors[o + 2];
      }
      (it.trail.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (it.trail.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      it.plate.visible = false;
    }

    // plates for the runners that are near enough to read, highest arc length first
    if ((show & 1) === 0) return;
    const cp = camera.position;
    const ranked = items.map((it) => {
      const arr = it.marble.frames;
      const p = arr[Math.min(frame, arr.length - 1)];
      const last = Math.max(0, (it.marble.progress?.length ?? 1) - 1);
      return {
        it,
        p,
        s: it.marble.progress?.[Math.min(frame, last)] ?? 0,
        d: Math.hypot(p[0] - cp.x, p[1] - cp.y, p[2] - cp.z),
      };
    });
    // a fixed world size means a plate 3 m from a rail cam swamps the frame and one 15 m away is unreadable, so
    // the width is a share of what the frame actually covers at that distance
    const halfHeight = Math.tan(((camera.fov * Math.PI) / 180) / 2);
    ranked
      .filter((r) => r.d < PLATE_RANGE)
      .sort((x, y) => y.s - x.s)
      .slice(0, PLATE_LIMIT)
      .forEach((r, i) => {
        const width = Math.min(2.1, Math.max(0.8, r.d * halfHeight * 2 * camera.aspect * PLATE_SHARE));
        r.it.plate.scale.set(width, width * PLATE_ASPECT, 1);
        // stagger by running order: a bunched pack would otherwise stack its plates into one unreadable smear,
        // and the gap is measured in plate heights because runners at different depths project apart
        r.it.plate.position.set(r.p[0], r.p[1] + width * 0.45 + i * width * PLATE_ASPECT * 1.65, r.p[2]);
        r.it.plate.visible = true;
      });
  };

  return {
    group,
    update,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
