// Main program: rendering, sky and lighting, camera, input, timing, and wiring up the modules.
// Coordinates: s = -z, forward is -Z, +X is right; heading is measured from -Z, positive to the right (radians); Object3D yaw = -heading.
import * as THREE from 'three';
import assets from 'game-assets';
import { LENGTH } from './route.js';
import { createTerrain, heightAt } from './terrain.js';
import { createLandmarks } from './landmarks.js';
import { createVehicle } from './vehicle.js';
import { createDrive } from './drive.js';
import { createGamepad } from './gamepad.js';
import { createUI } from './ui.js';

const SIM_DT = 1 / 60;
const FINISH_S = LENGTH - 2;
const SUN_DIR = new THREE.Vector3(-0.8, 0.53, 0.38).normalize();
const SHADOW_SPAN = 50, SHADOW_MAP = 2048, SUN_DISTANCE = 80;
const ENV_INTENSITY = 0.28;

const CAR_HEIGHT = 2.5, CAR_HALF_LENGTH = 2.35, PIVOT_HEIGHT = CAR_HEIGHT / 2;
const COCKPIT_FOV = 64, COCKPIT_NEAR = 0.035, COCKPIT_PITCH = THREE.MathUtils.degToRad(-3);
const CHASE_NEAR = 0.3, FAR = 6000;
const PAD_LOOK_YAW = 2.4, PAD_LOOK_PITCH = 1.2; // look-around speed at full right stick (radians/second)

const KEYS = {
  KeyW: 'gas', ArrowUp: 'gas',
  KeyS: 'back', ArrowDown: 'back',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'hand',
};
const ACTION_KEYS = {
  KeyC: 'camera', KeyM: 'sound', KeyR: 'reset', KeyH: 'hud', KeyP: 'pause', Escape: 'pause', KeyF: 'fullscreen',
};
// Stopping command after the finish: throttle and brake together, so drive only brakes and never reverses.
const STOP_INPUT = Object.freeze({ gas: true, back: true, left: false, right: false, hand: true });

const clamp = THREE.MathUtils.clamp;
const approach = (from, to, rate, dt) => from + (to - from) * (1 - Math.exp(-rate * dt));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const testMode = new URLSearchParams(location.search).has('test');
const canvas = document.querySelector('#view');
const input = { gas: false, back: false, left: false, right: false, hand: false };
const state = {
  ready: false, cockpit: false, muted: false, paused: false, finished: false, hidden: false,
  started: false, seconds: 0,
};

let renderer, scene, camera, sky, sun, vehicle, drive, land, props;
let audioUnlocked = false, audioOn = false, failed = false;

const ui = createUI(action, input);

// ---------------------------------------------------------------- Input
const held = new Set();
const drag = { id: null, x: 0, y: 0 };
const view = { yaw: 0, pitch: 0, zoom: 1, idle: 10, heading: 0, pivotY: 0, lag: 0 };
const gamepad = createGamepad();
let pad = { connected: false, type: 'generic' };

function refreshKey(field) {
  input[field] = [...held].some((code) => KEYS[code] === field);
}

function clearInput() {
  held.clear();
  for (const field of Object.keys(input)) input[field] = false;
  drag.id = null;
}

function syncSound(gesture = false) {
  if (!drive) return;
  const wanted = audioUnlocked && !state.muted && !state.paused && !state.finished;
  // Call again inside the gesture even if nothing changed: some browsers only allow resume on pointerup / keydown.
  if (wanted !== audioOn || (gesture && wanted)) {
    audioOn = wanted;
    drive.sound(wanted);
  }
}

function unlockAudio() {
  audioUnlocked = true;
  syncSound(true);
}

window.addEventListener('pointerdown', unlockAudio, true);
window.addEventListener('pointerup', unlockAudio, true);

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (!e.repeat) unlockAudio();
  const field = KEYS[e.code];
  if (field) {
    // keep Space activating buttons while a dialog is open
    if (e.code !== 'Space' || (!state.paused && !state.finished)) e.preventDefault();
    held.add(e.code);
    refreshKey(field);
  } else if (ACTION_KEYS[e.code]) {
    e.preventDefault();
    if (!e.repeat) action(ACTION_KEYS[e.code]);
  }
});

window.addEventListener('keyup', (e) => {
  if (e.key === 'Meta') { clearInput(); return; } // macOS drops keyup while Command is held
  const field = KEYS[e.code];
  if (!field) return;
  if (e.code === 'Space' && !state.paused && !state.finished) e.preventDefault();
  held.delete(e.code);
  refreshKey(field);
});

window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  clearInput();
  if (state.ready && !state.finished) state.paused = true;
  syncSound();
  updateUI();
});

// Look-around deltas: smaller yaw looks right, larger pitch looks up; mouse drag and right stick share the limits.
function lookBy(yaw, pitch) {
  view.yaw = wrapAngle(view.yaw + yaw);
  view.pitch += pitch;
  if (state.cockpit) {
    view.yaw = clamp(view.yaw, -2.2, 2.2);
    view.pitch = clamp(view.pitch, -0.5, 0.4);
  } else {
    view.pitch = clamp(view.pitch, -0.75, 0.1);
  }
}

canvas.addEventListener('pointerdown', (e) => {
  if (drag.id !== null || e.button > 0) return;
  drag.id = e.pointerId;
  drag.x = e.clientX;
  drag.y = e.clientY;
  view.idle = 0;
  canvas.setPointerCapture?.(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== drag.id) return;
  lookBy(-(e.clientX - drag.x) * 0.005, -(e.clientY - drag.y) * 0.004);
  drag.x = e.clientX;
  drag.y = e.clientY;
});
const endDrag = (e) => {
  if (e.pointerId !== drag.id) return;
  drag.id = null;
  view.idle = 0;
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('lostpointercapture', endDrag);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.cockpit) return;
  const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
  view.zoom = clamp(view.zoom * Math.exp(pixels * 0.001), 0.65, 1.9);
}, { passive: false });

// ---------------------------------------------------------------- Gamepad
// Called once per rendered frame; returns driving values merged with keyboard / touch, without changing input.
function readGamepad(dt) {
  pad = gamepad.poll();
  if (pad.lost && !state.finished) {
    state.paused = true;
    syncSound();
  }
  if (Object.values(input).some(Boolean) && !(pad.gas || pad.brake || pad.steer || pad.hand)) gamepad.disengage();

  const hit = pad.pressed; // button indices in the standard mapping
  if (hit.size) unlockAudio();
  if (state.finished) {
    if (hit.has(0)) { gamepad.consumeA(); action('restart'); }
  } else if (hit.has(9) || (state.paused && hit.has(0))) { // Menu / Options
    if (hit.has(0)) gamepad.consumeA();
    action('pause');
  }
  if (hit.has(2)) action('reset');   // X / □
  if (hit.has(3)) action('camera');  // Y / △
  if (hit.has(8)) action('hud');     // View / Create

  if (pad.lookX || pad.lookY) {
    lookBy(-pad.lookX * PAD_LOOK_YAW * dt, -pad.lookY * PAD_LOOK_PITCH * dt);
    view.idle = 0; // auto-centre as usual after the stick is released
  }
  return { ...input, hand: input.hand || pad.hand, throttle: pad.gas, brake: pad.brake, steer: pad.steer };
}

// ---------------------------------------------------------------- Actions
function action(name) {
  if (name === 'fullscreen') { toggleFullscreen(); return; }
  if (!state.ready) return;
  switch (name) {
    case 'camera':
      state.cockpit = !state.cockpit;
      view.yaw = view.pitch = 0;
      applyLens();
      vehicle.update(0, drive.speed, drive.steer, drive.brake, state.cockpit);
      updateCamera(0);
      land.update(0, camera);
      break;
    case 'sound':
      state.muted = !state.muted;
      syncSound(true);
      break;
    case 'pause':
      if (state.finished) return;
      state.paused = !state.paused;
      syncSound(true);
      break;
    case 'reset':
      if (state.finished) return;
      drive.reset(clamp(drive.s, 0, LENGTH));
      settle();
      break;
    case 'restart':
      view.zoom = 1;
      restart(0);
      break;
    case 'hud':
      state.hidden = !state.hidden;
      break;
    default:
      return;
  }
  updateUI();
}

function toggleFullscreen() {
  const root = document.documentElement;
  const active = document.fullscreenElement || document.webkitFullscreenElement;
  const call = active
    ? (document.exitFullscreen || document.webkitExitFullscreen)?.bind(document)
    : (root.requestFullscreen || root.webkitRequestFullscreen)?.bind(root);
  Promise.resolve(call?.()).catch(() => {}); // leave things as they are if the browser refuses
}

/** Return to the middle of the road and reset the timer; s is used by restart (0) and test teleports. */
function restart(s) {
  Object.assign(state, { paused: false, finished: false, started: false, seconds: 0 });
  drive.finished = false;
  drive.reset(s);
  syncSound();
  settle();
}

/** After a teleport, place the model, camera, terrain and shadows at once, with no damping lag. */
function settle() {
  view.yaw = view.pitch = view.lag = 0;
  view.idle = 10;
  view.heading = carHeading();
  view.pivotY = vehicle.root.position.y + PIVOT_HEIGHT;
  vehicle.update(0, drive.speed, drive.steer, drive.brake, state.cockpit);
  vehicle.invalidateMirrors();
  updateCamera(0);
  land.update(0, camera);
  followSun();
}

// ---------------------------------------------------------------- Camera
const forward = new THREE.Vector3();
const offset = new THREE.Vector3();
const lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const lookQuat = new THREE.Quaternion();
const framing = { fov: 46, pitch: 0, height: 4.4, back: 12.8 };

function carHeading() {
  forward.set(0, 0, -1).applyQuaternion(vehicle.root.quaternion);
  return Math.atan2(forward.x, -forward.z);
}

// Solve the chase camera from the screen layout (screen y 0..1, top to bottom): horizon, car bottom and roof centre each land at a set height.
function computeFraming(aspect) {
  const narrow = clamp((1.3 - aspect) / 0.8, 0, 1);
  const mix = THREE.MathUtils.lerp;
  const fov = mix(46, 58, narrow);
  const horizonY = mix(0.375, 0.37, narrow);
  const bottomY = mix(0.85, 0.76, narrow); // lift the car in portrait to leave room for touch buttons
  const roofY = mix(0.55, 0.54, narrow);
  const half = Math.tan(THREE.MathUtils.degToRad(fov / 2));
  const pitch = Math.atan((0.5 - horizonY) * 2 * half);
  const slope = (y) => Math.tan(pitch + Math.atan((y - 0.5) * 2 * half));
  const bottom = slope(bottomY), roof = slope(roofY);
  const roofOffset = 2; // the roof centre is about 2 m from the tail
  const rear = (CAR_HEIGHT + roof * roofOffset) / (bottom - roof);
  Object.assign(framing, { fov, pitch, height: bottom * rear, back: rear + CAR_HALF_LENGTH });
}

function applyLens() {
  camera.fov = state.cockpit ? COCKPIT_FOV : framing.fov;
  camera.near = state.cockpit ? COCKPIT_NEAR : CHASE_NEAR;
  camera.updateProjectionMatrix();
}

function updateCamera(dt) {
  const car = vehicle.root;
  if (drag.id === null && !state.paused) {
    view.idle += dt;
    if (view.idle > 1.2) {
      view.yaw = approach(view.yaw, 0, 2.4, dt);
      view.pitch = approach(view.pitch, 0, 2.4, dt);
    }
  }
  view.heading = wrapAngle(view.heading + wrapAngle(carHeading() - view.heading) * (1 - Math.exp(-5 * dt)));
  view.pivotY = approach(view.pivotY, car.position.y + PIVOT_HEIGHT, 9, dt);
  view.lag = approach(view.lag, clamp(drive.speed * 0.03, -0.3, 0.9), 2.5, dt);

  if (state.cockpit) {
    car.updateWorldMatrix(true, false);
    camera.position.copy(vehicle.eye).applyMatrix4(car.matrixWorld);
    lookEuler.set(COCKPIT_PITCH + view.pitch, view.yaw, 0);
    camera.quaternion.copy(car.quaternion).multiply(lookQuat.setFromEuler(lookEuler));
  } else {
    const yaw = view.yaw - view.heading;
    offset.set(0, framing.height - PIVOT_HEIGHT, framing.back + view.lag).multiplyScalar(view.zoom);
    offset.applyEuler(lookEuler.set(view.pitch, yaw, 0));
    camera.position.set(car.position.x, view.pivotY, car.position.z).add(offset);
    let tilt = view.pitch - framing.pitch;
    const floor = heightAt(camera.position.x, camera.position.z) + 0.9;
    if (camera.position.y < floor) {
      tilt -= Math.atan2(floor - camera.position.y, Math.max(1, Math.hypot(offset.x, offset.z)));
      camera.position.y = floor;
    }
    camera.rotation.set(tilt, yaw, 0, 'YXZ');
  }
  camera.updateMatrixWorld();
  sky.position.copy(camera.position);
}

// ---------------------------------------------------------------- Sky and lighting
function createSky(panorama) {
  const material = new THREE.ShaderMaterial({
    uniforms: { panorama: { value: panorama } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D panorama;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        vec2 uv = vec2(
          fract(0.5 + atan(dir.x, -dir.z) / 6.2831853),
          0.5 + asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265
        );
        // fix the derivative where u wraps, or mipmaps draw a line at the seam
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        dx.x -= floor(dx.x + 0.5);
        dy.x -= floor(dy.x + 0.5);
        gl_FragColor = textureGrad(panorama, uv, dx, dy);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), material);
  mesh.name = 'sky';
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;
  // other cameras (mirrors) also centre the sky dome on themselves
  mesh.onBeforeRender = (_renderer, _scene, activeCamera) => {
    mesh.position.setFromMatrixPosition(activeCamera.matrixWorld);
    mesh.updateMatrixWorld();
  };
  return mesh;
}

// three samples equirectangular maps at u = 0.5 + atan(z, x) / 2π, 0.25 less than the sky's convention,
// so the downscaled environment map is shifted left by a quarter to make reflections match the sky.
function createEnvironment(panorama) {
  const width = 1024, height = 512;
  const small = document.createElement('canvas');
  small.width = width;
  small.height = height;
  const g = small.getContext('2d');
  g.drawImage(panorama.image, -width / 4, 0, width, height);
  g.drawImage(panorama.image, (width * 3) / 4, 0, width, height);
  const texture = new THREE.CanvasTexture(small);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}

function createLights() {
  scene.add(new THREE.HemisphereLight(0xdce8ff, 0x94795c, 1.45));
  sun = new THREE.DirectionalLight(0xffefd8, 2.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
  Object.assign(sun.shadow.camera, {
    left: -SHADOW_SPAN / 2, right: SHADOW_SPAN / 2, top: SHADOW_SPAN / 2, bottom: -SHADOW_SPAN / 2,
    near: 1, far: SUN_DISTANCE * 2,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.035;
  scene.add(sun, sun.target);
}

const lightRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize();
const lightUp = new THREE.Vector3().crossVectors(SUN_DIR, lightRight);

// The shadow box follows the car, snapped to shadow-map texels so shadow edges do not shimmer while driving.
function followSun() {
  const texel = SHADOW_SPAN / SHADOW_MAP;
  const target = sun.target.position.copy(vehicle.root.position);
  const r = target.dot(lightRight), u = target.dot(lightUp);
  target.addScaledVector(lightRight, Math.round(r / texel) * texel - r);
  target.addScaledVector(lightUp, Math.round(u / texel) * texel - u);
  sun.position.copy(target).addScaledVector(SUN_DIR, SUN_DISTANCE);
}

// ---------------------------------------------------------------- Loop
function simulate(dt, controls) {
  const running = !state.paused;
  if (running) {
    drive.step(dt, state.finished ? STOP_INPUT : controls);
    if (!state.finished) {
      if (Math.abs(drive.speed) > 0.2) state.started = true;
      if (state.started) state.seconds += dt;
      if (drive.s >= FINISH_S) {
        state.finished = true;
        drive.finished = true;
        syncSound();
      }
    }
    vehicle.update(dt, drive.speed, drive.steer, drive.brake, state.cockpit);
    props.update(dt);
  }
  updateCamera(dt);
  land.update(running ? dt : 0, camera);
  followSun();
}

function step(dt) {
  if (!state.ready || !(dt > 0)) return;
  const controls = readGamepad(dt);
  const count = Math.max(1, Math.ceil(dt / SIM_DT - 1e-6));
  for (let i = 0; i < count; i++) simulate(dt / count, controls);
  updateUI();
}

function updateUI() {
  if (!state.ready) return;
  ui.update({
    s: drive.s,
    speed: drive.speed,
    offroad: drive.offroad,
    seconds: state.seconds,
    cockpit: state.cockpit,
    muted: state.muted,
    paused: state.paused,
    finished: state.finished,
    hidden: state.hidden,
    heading: carHeading(),
    gamepad: pad.connected,
    padType: pad.type,
  });
}

function render() {
  renderer.render(scene, camera);
  // Mirrors refresh only in the cockpit (rate-limited in vehicle), after the main view to reuse this frame's shadows.
  if (!state.cockpit) return;
  const firstMirrorFrame = vehicle.renderMirrors(renderer, scene, performance.now(), state.paused);
  sky.position.copy(camera.position); // the sky dome followed the rear camera; move it back to the main camera
  sky.updateMatrixWorld();
  if (firstMirrorFrame) renderer.render(scene, camera); // just entered the cockpit: show the mirrors this frame
}

function resize() {
  const width = window.innerWidth || 1, height = window.innerHeight || 1;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(width, height);
  camera.aspect = width / height;
  computeFraming(camera.aspect);
  applyLens();
}

function fail(error) {
  failed = true;
  console.error(error);
  ui.error(error?.message || String(error));
}

// ---------------------------------------------------------------- Startup
async function boot() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xb5b5b2, 0.0011);
  camera = new THREE.PerspectiveCamera(46, 1, CHASE_NEAR, FAR);

  const panorama = await new THREE.TextureLoader().loadAsync(assets['sky.webp']);
  panorama.colorSpace = THREE.SRGBColorSpace;
  panorama.wrapS = THREE.RepeatWrapping;
  sky = createSky(panorama);
  scene.add(sky);
  scene.environment = createEnvironment(panorama);
  scene.environmentIntensity = ENV_INTENSITY;
  createLights();

  land = await createTerrain(scene, assets, panorama);
  props = createLandmarks(scene);
  vehicle = createVehicle();
  scene.add(vehicle.root);
  drive = createDrive(scene, vehicle.root, [...(land.obstacles ?? []), ...(props.obstacles ?? [])]);

  resize();
  window.addEventListener('resize', () => {
    resize();
    updateCamera(0);
    if (testMode) render();
  });
  canvas.addEventListener('webglcontextlost', () => fail(new Error('Graphics context lost. Please reload the page.')));

  restart(0);
  state.ready = true;
  updateUI();
  render();
  vehicle.prewarmMirrors(renderer, scene);
  ui.ready();

  if (testMode) {
    window.game = {
      drive, car: vehicle.root, camera, scene, renderer, input, action, step, render,
      reset(s = 0) {
        restart(s);
        updateUI();
      },
    };
    return;
  }

  let last = performance.now();
  const frame = (now) => {
    if (failed) return;
    const dt = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    try {
      step(dt);
      render();
    } catch (error) {
      fail(error);
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch(fail);
