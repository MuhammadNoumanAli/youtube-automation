import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createLook, type LookRig } from './grade';
import { buildArena, type Arena } from './stadium';
import { buildPack, type Pack } from './pack';

/**
 * three.js side of the 3D marble race. Pure scene code: it never touches physics or React.
 *
 * The scene is a pure function of the race3d.json written by race3d/simulate3d.mjs: the track mesh is built from
 * the same vertices the Rapier colliders used, and every marble transform and camera position is already recorded
 * per frame. Rendering a frame only copies that data into three.js objects, which keeps Remotion's out-of-order
 * frame rendering consistent (and makes resuming safe).
 */

export interface MarbleFrame {
  id: string;
  finishFrame: number | null;
  frames: number[][]; // x, y, z, qx, qy, qz, qw
  progress?: number[]; // arc length along the spine, same index as frames
}

export interface Race3DData {
  version: number;
  id: string;
  title: string;
  subtitle: string;
  fps: number;
  frames: number;
  width: number;
  height: number;
  countries: string[];
  winner: string;
  finishOrder: string[];
  camera: number[][]; // px, py, pz, lookX, lookY, lookZ
  marbles: MarbleFrame[];
  track: {
    totalS: number;
    finishS: number;
    gateS?: number;
    width: number;
    wallHeight: number;
    floor: { positions: number[]; indices: number[] };
    walls: { positions: number[]; indices: number[] };
    rails: { positions: number[] };
    railStrip: { positions: number[]; indices: number[] };
    spine: { positions: number[]; tangents: number[]; sides: number[]; banks: number[]; s: number[] };
    stripe: { positions: number[]; indices: number[]; colors: number[] };
    props: { pos: number[]; size: number[]; yaw: number; color: string }[];
  };
}

export interface Rig {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  look: LookRig;
  arena: Arena;
  pack: Pack;
  keyLight: THREE.DirectionalLight;
  packLight: THREE.PointLight;
  marbles: { data: MarbleFrame; mesh: THREE.Mesh }[];
  data: Race3DData;
  disposed: boolean;
}

function meshGeometry(positions: number[], indices: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
  g.computeVertexNormals();
  return g;
}

function skyDome(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(260, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color('#1b4a8c') },
      bottom: { value: new THREE.Color('#0e2038') },
    },
    vertexShader: 'varying float vH; void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vH = normalize(wp.xyz).y; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying float vH; void main() { float h = clamp(vH * 0.5 + 0.5, 0.0, 1.0); gl_FragColor = vec4(mix(bottom, top, pow(h, 0.8)), 1.0); }',
  });
  return new THREE.Mesh(geo, mat);
}

/** Sparse star field so the dark space above the track is not a flat colour. */
function stars(): THREE.Points {
  const count = 700;
  const pos = new Float32Array(count * 3);
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const el = Math.asin(rand() * 0.9 + 0.05);
    const r = 200;
    pos[i * 3] = Math.cos(a) * Math.cos(el) * r;
    pos[i * 3 + 1] = Math.sin(el) * r;
    pos[i * 3 + 2] = Math.sin(a) * Math.cos(el) * r;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return new THREE.Points(
    g,
    new THREE.PointsMaterial({ color: 0xb9ccff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.9, fog: false }),
  );
}

export function createRig(
  canvas: HTMLCanvasElement,
  data: Race3DData,
  width: number,
  height: number,
  flagCanvases: Map<string, HTMLCanvasElement>,
): Rig {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0e2038');
  scene.fog = new THREE.Fog('#0e2038', 45, 175);
  scene.add(skyDome());
  scene.add(stars());

  // ---- environment reflections (one bake, cheap per frame) for glassy walls and marbles.
  // RoomEnvironment is a bright white studio: enough to give the stands and the floor a readable shape, so the arena
  // reads as a floodlit stadium at dusk rather than a few neon lines in a void.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  const env = pmrem.fromScene(envScene, 0.05);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.45;
  envScene.dispose();
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 400);

  // ---- lights: a key light that follows the action so shadows stay sharp on a 100 m track
  const hemi = new THREE.HemisphereLight(0x8fb4ee, 0x24374f, 0.9);
  scene.add(hemi);
  const keyLight = new THREE.DirectionalLight(0xf2f7ff, 3.2);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 90;
  keyLight.shadow.camera.left = -16;
  keyLight.shadow.camera.right = 16;
  keyLight.shadow.camera.top = 16;
  keyLight.shadow.camera.bottom = -16;
  keyLight.shadow.bias = -0.0008;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);
  scene.add(keyLight.target);
  // small spotlight riding with the pack so the glass marbles always catch a specular highlight.
  // Keep it modest: bloom is on now, and an over-lit pack glows into pastel blobs.
  const packLight = new THREE.PointLight(0xd8ecff, 55, 18, 2);
  scene.add(packLight);
  const fill = new THREE.DirectionalLight(0x4a86ff, 0.85);
  fill.position.set(-20, 14, -30);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0x2b7fff, 0.6);
  rim.position.set(8, 4, 24);
  scene.add(rim);

  // ---- arena floor far below the elevated track: dark, but lit enough that the stadium has a ground to stand on
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(220, 48),
    new THREE.MeshStandardMaterial({ color: 0x0d1c30, roughness: 0.92, metalness: 0.05, envMapIntensity: 0.35 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.GridHelper(220, 110, 0x2a5f96, 0x12283f);
  grid.position.y = 0.02;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.5;
  scene.add(grid);

  // ---- track floor (glossy)
  const floor = new THREE.Mesh(
    meshGeometry(data.track.floor.positions, data.track.floor.indices),
    new THREE.MeshPhysicalMaterial({
      color: 0x0f1b30,
      roughness: 0.32,
      metalness: 0.45,
      clearcoat: 0.55,
      clearcoatRoughness: 0.28,
      envMapIntensity: 0.65,
      emissive: 0x0a2038,
      emissiveIntensity: 0.7,
    }),
  );
  floor.receiveShadow = true;
  scene.add(floor);

  // ---- glass walls
  const walls = new THREE.Mesh(
    meshGeometry(data.track.walls.positions, data.track.walls.indices),
    new THREE.MeshPhysicalMaterial({
      color: 0x2fc9ff,
      roughness: 0.05,
      metalness: 0.0,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
      envMapIntensity: 0.85,
    }),
  );
  walls.renderOrder = 2;
  scene.add(walls);

  // ---- neon rails along the wall tops
  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.track.rails.positions), 3));
  const rails = new THREE.LineSegments(railGeo, new THREE.LineBasicMaterial({ color: 0xdffbff, transparent: true, opacity: 1 }));
  scene.add(rails);

  // WebGL lines are one pixel wide at any distance, so the rail's glow has to be real geometry: the same wall-top
  // path emitted as a 10 cm ribbon that bloom can catch.
  const railStrip = new THREE.Mesh(
    meshGeometry(data.track.railStrip.positions, data.track.railStrip.indices),
    new THREE.MeshBasicMaterial({
      color: 0x63dcff,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  railStrip.renderOrder = 3;
  scene.add(railStrip);

  // ---- checkered finish strip
  const stripeGeo = new THREE.BufferGeometry();
  stripeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.track.stripe.positions), 3));
  stripeGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(data.track.stripe.indices), 1));
  stripeGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(data.track.stripe.colors), 3));
  const stripe = new THREE.Mesh(
    stripeGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }),
  );
  scene.add(stripe);

  // ---- gate / finish arch
  const box = new THREE.BoxGeometry(1, 1, 1);
  for (const p of data.track.props) {
    const m = new THREE.Mesh(
      box,
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(p.color),
        emissive: new THREE.Color(p.color).multiplyScalar(0.55),
        emissiveIntensity: 0.9,
        roughness: 0.32,
        metalness: 0.45,
      }),
    );
    m.position.set(p.pos[0], p.pos[1], p.pos[2]);
    m.scale.set(p.size[0], p.size[1], p.size[2]);
    m.rotation.y = p.yaw;
    m.castShadow = true;
    scene.add(m);
  }

  // ---- marbles with the project's own flag artwork stretched over the sphere
  const ballGeo = new THREE.SphereGeometry(0.22, 32, 24);
  const marbles = data.marbles.map((marble) => {
    const flagCanvas = flagCanvases.get(marble.id);
    let map: THREE.Texture | null = null;
    if (flagCanvas) {
      map = new THREE.CanvasTexture(flagCanvas);
      (map as THREE.CanvasTexture).colorSpace = THREE.SRGBColorSpace;
      (map as THREE.CanvasTexture).anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    }
    const mesh = new THREE.Mesh(
      ballGeo,
      new THREE.MeshPhysicalMaterial({
        map,
        roughness: 0.18,
        metalness: 0.15,
        clearcoat: 1.0,
        clearcoatRoughness: 0.16,
        envMapIntensity: 1.7,
      }),
    );
    mesh.castShadow = true;
    scene.add(mesh);
    return { data: marble, mesh };
  });

  // ---- arena: stands, crowd, floodlights, LED boards, kerbs, gantries and flags along the spine
  const arena = buildArena(data, flagCanvases);
  scene.add(arena.group);
  console.log(`[race3d] arena: ${arena.stats.meshes} meshes, ${arena.stats.instances} instances, ${arena.stats.triangles} tris`);

  // ---- pack: streaks behind the marbles and name plates for the runners the camera can actually read
  const pack = buildPack(data);
  scene.add(pack.group);

  // ---- post-processing: bloom + grade + FXAA. Built last so every material/light is already in the scene.
  const look = createLook(renderer, scene, camera, width, height);

  return { renderer, scene, camera, look, arena, pack, keyLight, packLight, marbles, data, disposed: false };
}

/** Aim the key light at the pack so a 100 m track still gets crisp 1024 px shadows. */
function aimLight(rig: Rig) {
  const { keyLight, packLight, marbles } = rig;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const m of marbles) {
    x += m.mesh.position.x;
    y += m.mesh.position.y;
    z += m.mesh.position.z;
  }
  const n = Math.max(1, marbles.length);
  x /= n;
  y /= n;
  z /= n;
  keyLight.position.set(x + 11, y + 17, z + 9);
  keyLight.target.position.set(x, y, z);
  keyLight.target.updateMatrixWorld();
  packLight.position.set(x + 2.4, y + 4.2, z + 3.2);
}

export function renderFrame(rig: Rig, frame: number) {
  if (rig.disposed) return;
  const f = Math.max(0, Math.min(rig.data.frames - 1, frame));
  for (const m of rig.marbles) {
    const arr = m.data.frames;
    const fr = arr[Math.min(f, arr.length - 1)];
    m.mesh.position.set(fr[0], fr[1], fr[2]);
    m.mesh.quaternion.set(fr[3], fr[4], fr[5], fr[6]);
  }
  const cam = rig.data.camera[f];
  rig.camera.position.set(cam[0], cam[1], cam[2]);
  rig.camera.lookAt(cam[3], cam[4], cam[5]);
  aimLight(rig);
  rig.arena.update(f, rig.data.fps);
  rig.pack.update(f, rig.camera);
  rig.look.setFrame(f);
  rig.look.composer.render();
}

export function disposeRig(rig: Rig) {
  if (rig.disposed) return;
  rig.disposed = true;
  rig.scene.traverse((obj) => {
    const anyObj = obj as THREE.Mesh;
    anyObj.geometry?.dispose?.();
    const mat = anyObj.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else (mat as THREE.Material | undefined)?.dispose?.();
  });
  (rig.scene.environment as THREE.Texture | null)?.dispose();
  rig.arena.dispose();
  rig.pack.dispose();
  rig.look.dispose();
  rig.renderer.dispose();
  rig.renderer.forceContextLoss();
}
