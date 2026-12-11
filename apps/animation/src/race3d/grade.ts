import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';

/**
 * The post-processing look for the 3D race.
 *
 * A raw three.js beauty pass looks like a render, not like a broadcast: hard polygon edges, no glow, clean black
 * shadows and flat colour. Real marble-race footage gets its weight from bloom on the neon, a cool grade with
 * lifted blacks, a vignette and a touch of grain. Those are exactly the four things this module adds.
 *
 * Pass order matters and follows three's own rules: the scene renders to a linear HDR buffer, bloom works on that
 * HDR data, OutputPass then applies the renderer's tone mapping and sRGB conversion, and the grade + FXAA run last
 * on display-referred values (FXAA needs sRGB input to measure edges correctly, so it must come after OutputPass).
 *
 * The grain is hashed from the pixel coordinate and the frame number instead of Math.random, so two render passes
 * over the same race3d.json produce identical pixels.
 */

export interface Look {
  /** renderer.toneMappingExposure, applied by OutputPass. */
  exposure: number;
  bloom: { strength: number; radius: number; threshold: number };
  /** Multiplicative white balance, applied after tone mapping. */
  tint: [number, number, number];
  /** Floor for the blacks, biased blue so shadowed arena never reads as dead black. */
  lift: [number, number, number];
  contrast: number;
  saturation: number;
  /** 0 = no vignette, 1 = full strength. */
  vignette: number;
  /** Grain amplitude in 0..1 of display space. Keeps dark gradients from banding. */
  grain: number;
  fxaa: boolean;
}

/**
 * One place to grade the whole film. See race3d/README.md for what each knob does.
 *
 * Grain is deliberately small: it is added in display space and the video is encoded 4:2:0, so the chroma of a
 * strong noise field is thrown away and what survives reads as 8x8 blocks instead of film texture.
 */
export const LOOK: Look = {
  exposure: 1.08,
  // The bloom pass reads the pre-tonemap linear buffer, where a white surface under the key light already sits near
  // 1.0. A threshold of 0.78 therefore made the finish stripe and the champion's marble glow into white fog. 0.95 still
  // catches the additive rail strip and the specular coin on the glass, but leaves painted white alone.
  bloom: { strength: 0.45, radius: 0.5, threshold: 0.95 },
  tint: [0.985, 1.0, 1.055],
  lift: [0.012, 0.017, 0.03],
  contrast: 1.07,
  saturation: 1.15,
  vignette: 0.45,
  grain: 0.012,
  fxaa: true,
};

const GradeShader = {
  name: 'ArenaGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tint: { value: new THREE.Vector3(1, 1, 1) },
    lift: { value: new THREE.Vector3(0, 0, 0) },
    contrast: { value: 1 },
    saturation: { value: 1 },
    vignette: { value: 0 },
    grain: { value: 0 },
    aspect: { value: 16 / 9 },
    seed: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 tint;
    uniform vec3 lift;
    uniform float contrast;
    uniform float saturation;
    uniform float vignette;
    uniform float grain;
    uniform float aspect;
    uniform float seed;
    varying vec2 vUv;

    // Dave Hoskins' hash12. The usual fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5) form bands into visible
    // columns at 720p once it is compressed, which is worse than having no grain at all.
    float hash21(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec3 col = texture2D(tDiffuse, vUv).rgb * tint;
      col = (col - 0.5) * contrast + 0.5;
      col = max(col, lift);

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, saturation);

      vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
      col *= mix(1.0, smoothstep(0.95, 0.18, length(p)), vignette);

      float n = hash21(gl_FragCoord.xy + vec2(seed * 7.13, seed * 3.71));
      col += (n - 0.5) * grain;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

export interface LookRig {
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  grade: ShaderPass;
  /** Called once per rendered frame: reseeds the grain so it moves, and keeps frames reproducible. */
  setFrame: (frame: number) => void;
  setSize: (width: number, height: number) => void;
  dispose: () => void;
  /** 'half-float' when bloom works on HDR data, 'byte' when the GPU refused float buffers. */
  buffer: 'half-float' | 'byte';
}

/** Half-float buffers keep the neon above 1.0 until bloom sees it; without them bright rails clip first. */
function supportsFloatTargets(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  if (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) {
    return gl.getExtension('EXT_color_buffer_float') !== null;
  }
  return gl.getExtension('OES_texture_float') !== null && gl.getExtension('WEBGL_color_buffer_float') !== null;
}

export function createLook(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  look: Look = LOOK,
): LookRig {
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = look.exposure;

  const hdr = supportsFloatTargets(renderer);
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: 0,
  });
  const composer = new EffectComposer(renderer, target);
  composer.setSize(width, height);

  composer.addPass(new RenderPass(scene, camera));

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    look.bloom.strength,
    look.bloom.radius,
    look.bloom.threshold,
  );
  composer.addPass(bloom);

  // OutputPass takes tone mapping and colour space from the renderer, so it must sit between the HDR and LDR work.
  composer.addPass(new OutputPass());

  const grade = new ShaderPass(GradeShader);
  const u = grade.uniforms;
  (u.tint.value as THREE.Vector3).fromArray(look.tint);
  (u.lift.value as THREE.Vector3).fromArray(look.lift);
  u.contrast.value = look.contrast;
  u.saturation.value = look.saturation;
  u.vignette.value = look.vignette;
  u.grain.value = look.grain;
  u.aspect.value = width / height;
  composer.addPass(grade);

  if (look.fxaa) composer.addPass(new FXAAPass());

  let disposed = false;
  return {
    composer,
    bloom,
    grade,
    buffer: hdr ? 'half-float' : 'byte',
    setFrame: (frame: number) => {
      // prime multiplier keeps consecutive frames decorrelated; stays in 0..1 so the hash input keeps precision
      u.seed.value = ((frame * 7919) % 997) / 997;
    },
    setSize: (w: number, h: number) => {
      composer.setSize(w, h);
      bloom.setSize(w, h);
      u.aspect.value = w / h;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const pass of composer.passes) pass.dispose?.();
      composer.dispose();
      target.dispose();
    },
  };
}
