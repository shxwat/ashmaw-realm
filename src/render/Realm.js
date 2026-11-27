/**
 * Realm — the world renderer.
 *
 * The landscape is not geometry. Terrain, lava, ocean and sky are one fragment
 * shader marching a ray per pixel against the baked height field, and the ash
 * column, haze and fire are a second shader marching participating media. The
 * meshes include structures, vegetation, water, particles and creatures.
 *
 *   sky lookup ──┐
 *                ▼
 *   surface pass (reduced res) ─► blit colour + depth ─► meshes drawn over it
 *                                                              │
 *                              volumetric pass (half res) ◄── depth
 *                                        │
 *                 composite: aerial perspective + media ─► HDR target
 *
 * Writing real depth from the marched distance is what lets rasterised meshes
 * and the raymarched world occlude each other correctly, and reading it back
 * in the volumetric pass is what lets the dragon fly *into* the smoke.
 */
import * as THREE from 'three';
import { bakeField, buildNoise3D, FIELD } from './HeightBake.js';
import { COMMON, FULLSCREEN_VERT, RAY_SETUP } from './glsl/common.glsl.js';
import { SKY_LUT_FRAG } from './glsl/sky.glsl.js';
import { WORLD_FRAG } from './glsl/world.glsl.js';
import { VOLUME_FRAG } from './glsl/volume.glsl.js';
import { WORLD, height } from '../world/Heightfield.js';

const tri = () => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
};

/* ── atmosphere on the CPU: what colour is direct sunlight right now? ──── */

const RE = 6360e3, RA = 6420e3;
const BR = [5.8e-6, 13.5e-6, 33.1e-6], BO = [1.6e-6, 4.6e-6, 0.2e-6], BM = 21e-6;

function sunTransmittance(sunDir, altitude) {
  const oy = RE + altitude;
  const dy = sunDir.y;
  // ray–sphere against the ground: a set sun lights nothing at this height
  const b = oy * dy, c = oy * oy - RE * RE;
  const disc = b * b - c;
  if (disc > 0 && -b - Math.sqrt(disc) > 0) return [0, 0, 0];
  const ca = oy * oy - RA * RA;
  const t1 = -b + Math.sqrt(b * b - ca);
  const N = 40, ds = t1 / N;
  let odR = 0, odM = 0;
  const h1 = Math.hypot(sunDir.x, sunDir.z);
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) * ds;
    const h = Math.hypot(h1 * t, oy + dy * t) - RE;
    odR += Math.exp(-h / 7994) * ds;
    odM += Math.exp(-h / 1200) * ds;
  }
  return [0, 1, 2].map((k) => Math.exp(-((BR[k] + BO[k]) * odR + BM * 1.1 * odM)));
}

const COMPOSITE_FRAG = /* glsl */`
${COMMON}
${RAY_SETUP}
in vec2 vUv;
uniform sampler2D tScene;
uniform highp sampler2D tDepth;
uniform sampler2D tVol;
uniform mat4 uProj;
uniform vec3 uCamFwd;

float viewDepth(float d) {
  return uProj[3][2] / (d * 2.0 - 1.0 + uProj[2][2]);
}

// Gather the same four samples as a bilinear upscale, weighting each by the
// scene depth it was integrated to. A plume behind a roof stays behind it.
vec4 mediaAtDepth(float zv) {
  ivec2 size = textureSize(tVol, 0);
  vec2 st = vUv * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(st));
  vec2 f = fract(st);
  float weights = 0.0;
  vec4 sum = vec4(0.0);
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    ivec2 point = clamp(base + ivec2(i,j), ivec2(0), size - 1);
    vec2 uv = (vec2(point) + 0.5) / vec2(size);
    float z = viewDepth(textureLod(tDepth, uv, 0.0).r);
    float rel = abs(z - zv) / (1.5 + 0.085 * min(z, zv));
    vec2 w = mix(1.0 - f, f, vec2(i,j));
    float wv = w.x * w.y / (1.0 + rel * rel * rel * rel);
    sum += texelFetch(tVol, point, 0) * wv;
    weights += wv;
  }
  // An isolated sub-pixel foreground detail may have no matching media ray.
  return mix(vec4(0,0,0,1), sum / max(weights, 1e-8), smoothstep(0.0001, 0.022, weights));
}

void main() {
  vec3 col = texture(tScene, vUv).rgb;
  float d = texture(tDepth, vUv).r;
  float zv = viewDepth(d);
  vec3 rd = rayDir(vUv);
  if (d < 0.99999) {
    float t = zv / max(dot(rd, uCamFwd), 1e-3);
    col = applyFog(col, uCamPos, rd, t);
  }
  vec4 v = mediaAtDepth(zv);
  col = col * v.a + v.rgb;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

const BLIT_FRAG = /* glsl */`
precision highp float;
in vec2 vUv;
uniform highp sampler2D tWorld;
uniform highp sampler2D tWorldDepth;
uniform bool uWorldNative;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec3 uCamFwd;
void main() {
  ivec2 size = textureSize(tWorld, 0);
  ivec2 pixel = clamp(ivec2(vUv * vec2(size)), ivec2(0), size - 1);
  vec4 nearest = texelFetch(tWorld, pixel, 0);
  vec4 w = nearest;
  if (!uWorldNative) {
    vec2 st = vUv * vec2(size) - 0.5, f = fract(st);
    ivec2 base = ivec2(floor(st));
    vec4 sum = vec4(0);
    float weight = 0.0;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      vec4 v = texelFetch(tWorld, clamp(base + ivec2(i,j), ivec2(0), size - 1), 0);
      float delta = abs(v.a - nearest.a) / max(1.0, min(v.a, nearest.a));
      vec2 wxy = mix(1.0 - f, f, vec2(i,j));
      float k = wxy.x * wxy.y * (1.0 - smoothstep(0.025, 0.12, delta));
      sum += vec4(v.rgb, 1.0 / max(v.a, 0.01)) * k;
      weight += k;
    }
    w = vec4(sum.rgb / weight, weight / sum.a);
  }
  if (uWorldNative) {
    gl_FragDepth = texelFetch(tWorldDepth, pixel, 0).r;
    gl_FragColor = vec4(w.rgb, 1.0);
    return;
  }
  float t = w.a;
  vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
  float zv = t * dot(rd, uCamFwd);
  float ndc = uProj[3][2] / zv - uProj[2][2];
  gl_FragDepth = t >= 59000.0 ? 1.0 : clamp(ndc * 0.5 + 0.5, 0.0, 0.999999);
  gl_FragColor = vec4(w.rgb, 1.0);
}
`;

const ENV_FRAG = /* glsl */`
precision highp float;
uniform sampler2D tSky;
uniform vec3 uGround;
uniform vec3 uGlow;
in vec3 vDir;
const float PI = 3.14159265;
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, sqrt(clamp(d.y, 0.0, 1.0)));
  vec3 sky = textureLod(tSky, uv, 1.0).rgb;
  // Below the horizon: dark ground, warmed by whatever is burning down there.
  vec3 ground = sky * uGround + uGlow * smoothstep(0.0, -0.9, d.y);
  gl_FragColor = vec4(mix(sky, ground, smoothstep(0.02, -0.08, d.y)), 1.0);
}
`;

export class Realm {
  constructor(renderer, { worldScale = 1, volScale = 0.5, quality = 1 } = {}) {
    this.renderer = renderer;
    this.worldScale = worldScale;
    this.volScale = volScale;

    const V = WORLD.volcano;
    this.vent = new THREE.Vector3(V.x, height(V.x, V.z) + 5, V.z);

    this.sunDir = new THREE.Vector3(0.6, 0.05, 0.4).normalize();
    this._lutSun = new THREE.Vector3();

    /** Uniform *objects* shared by every pass: write once, read everywhere. */
    this.U = {
      tBounds: { value: null }, tField: { value: null }, tMask: { value: null }, tSky: { value: null }, tNoise3: { value: null },
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uCamWorld: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
      uViewProj: { value: new THREE.Matrix4() },
      uProj: { value: new THREE.Matrix4() },
      uCamFwd: { value: new THREE.Vector3() },
      uSunDir: { value: this.sunDir },
      uSunCol: { value: new THREE.Vector3(1, 1, 1) },
      uSunColHigh: { value: new THREE.Vector3(1, 1, 1) },
      uNight: { value: 0 },
      uMaxH: { value: 400 },
      uVent: { value: this.vent },
      uLavaPower: { value: 1 },
      uErupt: { value: 0 },
      uLavaTravel: { value: 0 },
      uPlumeTravel: { value: 0 },
      uLavaFront: { value: -1 },
      uFlash: { value: new THREE.Vector4(0, 0, 0, 0) },
      uFire: { value: new THREE.Vector4(0, -999, 0, 0) },
      uFireDir: { value: new THREE.Vector3(0, -1, 0) },
      uFireLen: { value: 160 },
      uWind: { value: new THREE.Vector3(0.82, 9, 0.57) },
      uFog: { value: new THREE.Vector3(0.00010, 0.0040, 0.35) },
      uHazeTint: { value: new THREE.Vector3(1, 1, 1) },
      uQuality: { value: quality },
      uShadowBlob: { value: new THREE.Vector4(0, 0, 0, 0) },
      // volumetrics
      uPlume: { value: new THREE.Vector4(0.55, 1500, 0.0, 0.0) },  // density, height, shock radius, shock strength
      uHaze: { value: 0.5 },
      uVolSteps: { value: 80 },
    };

    this._cam = new THREE.Camera();
    this._tri = tri();
    this._quad = new THREE.Mesh(this._tri, null);
    this._quad.frustumCulled = false;
    this._fsScene = new THREE.Scene();
    this._fsScene.add(this._quad);

    const mat = (frag, extra = {}, opts = {}) => new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT, fragmentShader: frag,
      uniforms: { ...this.U, ...extra },
      depthTest: false, depthWrite: false, ...opts,
    });

    // ── sky lookup ─────────────────────────────────────────────────────
    this.skyRT = new THREE.WebGLRenderTarget(256, 96, {
      type: THREE.HalfFloatType, depthBuffer: false,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      generateMipmaps: true, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    this.nightTint = new THREE.Vector3(0.0016, 0.0030, 0.0075);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT, fragmentShader: SKY_LUT_FRAG,
      uniforms: { uSunDir: this.U.uSunDir, uNight: this.U.uNight, uNightTint: { value: this.nightTint } },
      depthTest: false, depthWrite: false,
    });
    this.U.tSky.value = this.skyRT.texture;

    // ── passes ─────────────────────────────────────────────────────────
    this.worldMat = mat(WORLD_FRAG, {
      tRock: { value: null }, tRockNormal: { value: null },
      uScannedSurface: { value: false }, uPixelAngle: { value: 0.0015 },
      tSunShadow: { value: null }, uSunShadowMatrix: { value: new THREE.Matrix4() },
      uSunShadowTexel: { value: new THREE.Vector2() }, uHasSunShadow: { value: false },
    }, { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth });
    this.volMat = mat(VOLUME_FRAG, { tDepth: { value: null } });
    this.blitMat = mat(BLIT_FRAG, { tWorld: { value: null }, tWorldDepth: { value: null }, uWorldNative: { value: true } },
      { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth });
    this.compMat = mat(COMPOSITE_FRAG, { tScene: { value: null }, tDepth: { value: null }, tVol: { value: null } });

    // ── environment map for the meshes ─────────────────────────────────
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    this.envMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: {
        tSky: this.U.tSky,
        uGround: { value: new THREE.Vector3(0.10, 0.09, 0.09) },
        uGlow: { value: new THREE.Vector3(0.0, 0.0, 0.0) },
      },
      vertexShader: 'out vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: ENV_FRAG,
    });
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), this.envMat));
    this.envRT = null;
    this._envAge = 99;
    this._envSun = new THREE.Vector3();
    this._envGlow = -1;

    this.setSize(1, 1);
  }

  async build({ onProgress, yieldFn } = {}) {
    const { field, mask, bounds, maxHeight } = await bakeField({ onProgress, yieldFn });
    this.U.tField.value = field;
    this.U.tBounds.value = bounds;
    this.U.tMask.value = mask;
    this.U.uMaxH.value = maxHeight;
    this.U.tNoise3.value = buildNoise3D(64);
    return this;
  }

  setSize(w, h) {
    w = Math.max(2, Math.floor(w)); h = Math.max(2, Math.floor(h));
    this.w = w; this.h = h;
    const ww = Math.max(2, Math.round(w * this.worldScale)), wh = Math.max(2, Math.round(h * this.worldScale));
    const vw = Math.max(2, Math.round(w * this.volScale)), vh = Math.max(2, Math.round(h * this.volScale));

    this.blitMat.uniforms.uWorldNative.value = ww === w && wh === h;
    this.worldRT?.dispose(); this.sceneRT?.dispose();
    this.worldRT = new THREE.WebGLRenderTarget(ww, wh, {
      type: THREE.HalfFloatType, depthBuffer: true,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.worldRT.depthTexture = new THREE.DepthTexture(ww, wh, THREE.UnsignedIntType);
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: true,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.sceneRT.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    this._setVolumeSize(vw, vh);
  }

  _setVolumeSize(w, h) {
    this.volRT?.dispose();
    this.volRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
  }

  setVolumeScale(scale) {
    if (scale === this.volScale) return;
    this.volScale = scale;
    this._setVolumeSize(Math.max(2, Math.round(this.w * scale)), Math.max(2, Math.round(this.h * scale)));
  }

  /** Point the sun somewhere. Everything downstream follows on the next frame. */
  setSurfaceTextures({ map, normalMap }) {
    const uniforms = this.worldMat.uniforms;
    uniforms.tRock.value = map;
    uniforms.tRockNormal.value = normalMap;
    uniforms.uScannedSurface.value = true;
  }

  setSun(dir) { this.sunDir.copy(dir).normalize(); }

  _pass(material, target) {
    this._quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this._fsScene, this._cam);
  }

  _updateSky() {
    if (this._lutSun.distanceToSquared(this.sunDir) < 1e-8 && !this._skyDirty) return false;
    this._skyDirty = false;
    this._lutSun.copy(this.sunDir);

    const el = this.sunDir.y;
    this.U.uNight.value = THREE.MathUtils.smoothstep(-el, -0.02, 0.2);
    const s0 = sunTransmittance(this.sunDir, 30);
    const s1 = sunTransmittance(this.sunDir, 2500);
    // Irradiance / π, with the disc softly cut as it crosses the horizon.
    const k = 22 / Math.PI;
    const cut0 = THREE.MathUtils.smoothstep(el, -0.012, 0.03);
    const cut1 = THREE.MathUtils.smoothstep(el, -0.07, -0.02);
    this.U.uSunCol.value.set(s0[0] * k * cut0, s0[1] * k * cut0, s0[2] * k * cut0);
    this.U.uSunColHigh.value.set(s1[0] * k * cut1, s1[1] * k * cut1, s1[2] * k * cut1);

    this._pass(this.skyMat, this.skyRT);
    return true;
  }

  /** Environment map for PBR meshes; refreshed when the sky or the glow moves on. */
  updateEnvironment(dt, force = false) {
    this._envAge += dt;
    if (!force && this._envAge < 1.5) return this.envRT?.texture ?? null;
    const glow = this.U.uLavaPower.value * (0.05 + 0.5 * this.U.uErupt.value);
    if (!force && this.envRT && this._envSun.distanceToSquared(this.sunDir) < 0.00002 &&
        Math.abs(glow - this._envGlow) < 0.018) return this.envRT.texture;
    this._envAge = 0;
    this._envSun.copy(this.sunDir);
    this._envGlow = glow;
    const previousTarget = this.renderer.getRenderTarget();
    this._updateSky();
    this.renderer.setRenderTarget(previousTarget);
    this.envMat.uniforms.uGlow.value.set(1.0 * glow, 0.30 * glow, 0.06 * glow);
    const prev = this.envRT;
    this.envRT = this.pmrem.fromScene(this.envScene, 0, 1, 200);
    prev?.dispose();
    return this.envRT.texture;
  }

  /**
   * Render a frame.
   * @param camera  perspective camera
   * @param scene   meshes to draw over the world (may be null)
   * @param target  HDR render target to receive the composite (null = screen)
   */
  render(camera, scene, target = null, dt = 0.016) {
    const r = this.renderer, U = this.U;
    camera.updateMatrixWorld();
    U.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    U.uCamWorld.value.copy(camera.matrixWorld);
    U.uInvProj.value.copy(camera.projectionMatrixInverse);
    U.uProj.value.copy(camera.projectionMatrix);
    U.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    camera.getWorldDirection(U.uCamFwd.value);

    const prevAuto = r.autoClear;
    r.autoClear = false;

    this._updateSky();

    // Surface sampling follows the actual FOV and adaptive render resolution.
    this.worldMat.uniforms.uPixelAngle.value = 2 / (camera.projectionMatrix.elements[5] * this.worldRT.height);
    this._pass(this.worldMat, this.worldRT);

    // colour + depth into the scene target, then meshes
    this.blitMat.uniforms.tWorld.value = this.worldRT.texture;
    this.blitMat.uniforms.tWorldDepth.value = this.worldRT.depthTexture;
    r.setRenderTarget(this.sceneRT);
    r.clear(true, true, false);
    this._pass(this.blitMat, this.sceneRT);
    if (scene) {
      r.setRenderTarget(this.sceneRT);
      r.render(scene, camera);
    }

    // Three renders the scene's shadow map during the mesh pass. Preserve
    // that texture and its matching transform together for the next surface
    // pass, avoiding a second shadow traversal.
    const shadow = this.sunLight?.shadow;
    const world = this.worldMat.uniforms;
    world.uHasSunShadow.value = !!(scene && shadow?.map && r.shadowMap.enabled && this.sunLight.castShadow);
    if (world.uHasSunShadow.value) {
      world.tSunShadow.value = shadow.map.texture;
      world.uSunShadowMatrix.value.copy(shadow.matrix);
      world.uSunShadowTexel.value.set(1 / shadow.map.width, 1 / shadow.map.height);
    }

    // media
    this.volMat.uniforms.tDepth.value = this.sceneRT.depthTexture;
    this._pass(this.volMat, this.volRT);

    // composite
    this.compMat.uniforms.tScene.value = this.sceneRT.texture;
    this.compMat.uniforms.tDepth.value = this.sceneRT.depthTexture;
    this.compMat.uniforms.tVol.value = this.volRT.texture;
    this._pass(this.compMat, target);

    r.setRenderTarget(null);
    r.autoClear = prevAuto;
  }

  dispose() {
    for (const t of [this.skyRT, this.worldRT, this.sceneRT, this.volRT, this.envRT]) t?.dispose();
    for (const m of [this.skyMat, this.worldMat, this.volMat, this.blitMat, this.compMat, this.envMat]) m.dispose();
    this.pmrem.dispose();
    this.U.tBounds.value?.dispose(); this.U.tField.value?.dispose(); this.U.tMask.value?.dispose(); this.U.tNoise3.value?.dispose();
  }
}

export { FIELD };
