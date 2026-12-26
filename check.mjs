// Acceptance script: npm test (full) / npm test -- quick (opening screenshot only)
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const htmlFile = path.join(root, 'ladakh-drive.html');
const quick = process.argv.slice(2).includes('quick');
const DT = 1 / 60;

if (!existsSync(htmlFile)) {
  console.error('ladakh-drive.html not found; run npm run build first');
  process.exit(1);
}
const url = pathToFileURL(htmlFile).href;

const failures = [];
const errors = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

async function check(name, fn) {
  try {
    const note = await fn();
    console.log(`✓ ${name}${note ? ` (${note})` : ''}`);
  } catch (error) {
    failures.push(name);
    console.log(`✗ ${name}: ${error.message.split('\n')[0]}`);
  }
}

function watch(page, label) {
  page.on('pageerror', (e) => errors.push(`[${label}] pageerror: ${e.message}`));
  page.on('console', (m) => {
    const text = m.text();
    const shader = /shader|WebGLProgram|GL_INVALID|INVALID_(OPERATION|VALUE|ENUM)|context lost/i.test(text);
    // SwiftShader performance warnings during readback are not errors
    if (/GPU stall|performance warning|Automatic fallback to software/i.test(text)) return;
    // Windows (D3D) shader compiler notice X4000 is harmless; real shader errors are still reported
    if (m.type() === 'warning' && /warning X4000/.test(text) && !/error/i.test(text)) return;
    if (m.type() === 'error' || (m.type() === 'warning' && shader)) errors.push(`[${label}] ${m.type()}: ${text.slice(0, 600)}`);
  });
  page.on('request', (r) => {
    if (!/^(file|data|blob):/.test(r.url())) errors.push(`[${label}] single-file build must not use the network: ${r.url().slice(0, 200)}`);
  });
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, 'test');

  await page.goto(`${url}?test`, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => {
    const g = window.game;
    return g && g.drive && g.car && g.camera && g.scene && g.renderer && g.input && g.action && g.step && g.render && g.reset;
  }, null, { timeout: 120000 });

  const step = (frames = 1) => page.evaluate(([n, dt]) => { for (let i = 0; i < n; i++) window.game.step(dt); }, [frames, DT]);
  const reset = async (s, frames = 2) => { await page.evaluate((v) => window.game.reset(v), s); await step(frames); };
  const action = (name) => page.evaluate((n) => window.game.action(n), name);

  const state = (target = page) => target.evaluate(() => {
    const { drive, car, camera, input } = window.game;
    car.updateWorldMatrix(true, true);
    camera.updateWorldMatrix(true, false);
    const V = car.position.constructor;
    const average = (name) => {
      const sum = new V();
      let count = 0;
      car.traverse((o) => { if (o.name === name) { sum.add(o.getWorldPosition(new V())); count++; } });
      return count ? sum.divideScalar(count) : null;
    };
    const head = average('headLamp');
    const tail = average('tailLamp');
    const flat = (v) => { v.y = 0; return v.normalize().toArray(); };
    const e = camera.matrixWorld.elements;
    return {
      s: drive.s,
      speed: drive.speed,
      pos: car.getWorldPosition(new V()).toArray(),
      cam: camera.getWorldPosition(new V()).toArray(),
      camRight: flat(new V(e[0], e[1], e[2])),
      camForward: flat(new V(-e[8], -e[9], -e[10])),
      carForward: head && tail ? flat(head.sub(tail)) : null,
      input: Object.fromEntries(['gas', 'back', 'left', 'right', 'hand'].map((k) => [k, !!input[k]])),
    };
  });

  // preserveDrawingBuffer is off: render inside rAF and screenshot after the frame is composited
  async function shot(file) {
    const range = await page.evaluate(() => new Promise((resolve, reject) => {
      requestAnimationFrame(() => {
        try {
          window.game.render();
          // the canvas must be read in the same task as render
          const probe = document.createElement('canvas');
          probe.width = 64;
          probe.height = 36;
          const ctx = probe.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(window.game.renderer.domElement, 0, 0, 64, 36);
          const data = ctx.getImageData(0, 0, 64, 36).data;
          let min = 255;
          let max = 0;
          for (let i = 0; i < data.length; i += 4) {
            const light = (data[i] + data[i + 1] + data[i + 2]) / 3;
            min = Math.min(min, light);
            max = Math.max(max, light);
          }
          requestAnimationFrame(() => resolve(max - min));
        } catch (error) {
          reject(error);
        }
      });
    }));
    await page.screenshot({ path: path.join(root, file), type: 'jpeg', quality: 92, timeout: 120000 });
    assert(range > 8, `${file} is almost a flat colour (brightness range ${range.toFixed(1)})`);
    return file;
  }

  await step(2);
  await page.locator('#loader').waitFor({ state: 'hidden' });
  const start = await state();
  await check('opening screenshot preview.jpg', () => shot('preview.jpg'));

  if (!quick) {
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dist = (a, b) => Math.hypot(...sub(a, b));
    const testS = start.s + 40;

    async function releaseAll() {
      for (const key of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Space']) {
        await page.keyboard.up(key);
      }
    }
    async function holding(keys, fn) {
      try {
        for (const key of keys) await page.keyboard.down(key);
        return await fn();
      } finally {
        await releaseAll();
      }
    }

    // W3C standard mapping
    const PAD = { A: 0, X: 2, Y: 3, LT: 6, RT: 7, VIEW: 8, MENU: 9, LEFT: 14, RIGHT: 15 };
    const AXIS = { LX: 0, LY: 1, RX: 2, RY: 3 };

    async function checkGamepad(pad) {
      const step = (frames = 1) => pad.evaluate(([n, dt]) => { for (let i = 0; i < n; i++) window.game.step(dt); }, [frames, DT]);
      const set = (controls = {}) => pad.evaluate((c) => window.fakePad.set(c), controls);
      const action = (name) => pad.evaluate((n) => window.game.action(n), name);
      const drive = () => pad.evaluate(() => {
        const { s, speed, steer } = window.game.drive;
        return { s, speed, steer };
      });
      const paused = () => pad.locator('#pause').isVisible();
      // #restore is touch-only; the HUD state class changes immediately on every device.
      const hudHidden = () => pad.locator('#ui').evaluate(el => el.classList.contains('is-hidden'));
      const cockpit = async () => {
        const now = await state(pad);
        return dist(now.cam, now.pos) < 5;
      };
      // hold the controls for a number of frames
      const run = async (controls, frames) => {
        await set(controls);
        await step(frames);
        return drive();
      };
      const press = (index) => ({ buttons: { [index]: 1 } });
      // release then press; still held on return
      const push = async (index) => {
        await run({}, 3);
        await run(press(index), 1);
      };
      // back to a known state: pad centred, not paused, chase view, HUD visible, parked at testS
      async function fresh(neutral = {}) {
        await pad.keyboard.up('KeyW');
        await pad.keyboard.up('KeyD');
        await run(neutral, 3);
        if (await paused()) await action('pause');
        if (await cockpit()) await action('camera');
        if (await hudHidden()) await action('hud');
        await pad.evaluate((s) => window.game.reset(s), testS);
        await step(3);
      }
      const padCheck = (name, fn) => check(`gamepad: ${name}`, async () => {
        await fresh();
        return fn();
      });

      // stay neutral for a few frames after first connect
      await set();
      await step(5);

      for (const [label, left, right] of [
        ['left stick', { axes: { [AXIS.LX]: -1 } }, { axes: { [AXIS.LX]: 1 } }],
        ['D-pad', press(PAD.LEFT), press(PAD.RIGHT)],
      ]) {
        await padCheck(`${label} steers left and right (right is positive)`, async () => {
          const turn = async (controls = {}) => {
            await fresh();
            await run(press(PAD.RT), 60);
            const a = await state(pad);
            const after = await run({ ...controls, buttons: { ...controls.buttons, [PAD.RT]: 1 } }, 45);
            const b = await state(pad);
            return {
              steer: after.steer,
              lateral: dot(sub(b.pos, a.pos), a.camRight),
              heading: dot(b.carForward, a.camRight),
            };
          };
          const straight = await turn();
          for (const [controls, sign] of [[left, -1], [right, 1]]) {
            const result = await turn(controls);
            assert(result.steer * sign > 0.2, `drive.steer=${result.steer.toFixed(2)}, expected sign ${sign}`);
            assert((result.lateral - straight.lateral) * sign > 0.05, `sideways movement wrong or too small (${sign})`);
            assert((result.heading - straight.heading) * sign > 0.01, `nose turned the wrong way or too little (${sign})`);
          }
        });
      }

      await padCheck('right trigger half/full throttle differ', async () => {
        const half = await run({ buttons: { [PAD.RT]: 0.5 } }, 90);
        await fresh();
        const full = await run(press(PAD.RT), 90);
        const note = `half ${half.speed.toFixed(2)}, full ${full.speed.toFixed(2)} m/s`;
        assert(half.speed > 0.5 && full.speed > half.speed * 1.2, note);
        return note;
      });

      await padCheck('left trigger brakes by degree, then reverses when stopped', async () => {
        const slow = async (value) => {
          await fresh();
          const before = await run(press(PAD.RT), 120);
          const after = await run({ buttons: { [PAD.LT]: value } }, 20);
          return before.speed - after.speed;
        };
        const coast = await slow(0);
        const half = await slow(0.5);
        const full = await slow(1);
        const note = `speed drop: coast ${coast.toFixed(2)}, half ${half.toFixed(2)}, full ${full.toFixed(2)} m/s`;
        assert(half > coast + 0.3 && full > half + 0.5, note);
        const reverse = await run(press(PAD.LT), 240);
        assert(reverse.speed < -0.5, `holding left trigger did not reverse, speed=${reverse.speed.toFixed(2)}`);
        return note;
      });

      await padCheck('stick and trigger dead zones', async () => {
        const before = await state(pad);
        const after = await run({
          axes: { [AXIS.LX]: 0.08, [AXIS.LY]: -0.08, [AXIS.RX]: 0.08, [AXIS.RY]: 0.08 },
          buttons: { [PAD.LT]: 0.03, [PAD.RT]: 0.03 },
        }, 120);
        const now = await state(pad);
        assert(Math.abs(after.speed) < 0.05, `drift caused driving, speed=${after.speed.toFixed(3)}`);
        assert(Math.abs(after.steer) < 0.01, `drift caused steering, steer=${after.steer.toFixed(3)}`);
        assert(dot(before.camForward, now.camForward) > 0.999, 'drift moved the view');
      });

      await padCheck('A is handbrake', async () => {
        const slow = async (controls) => {
          await fresh();
          const before = await run(press(PAD.RT), 120);
          const after = await run(controls, 30);
          return before.speed - after.speed;
        };
        const coast = await slow({});
        const hand = await slow(press(PAD.A));
        assert(hand > coast + 1, `speed drop: coast ${coast.toFixed(2)}, handbrake ${hand.toFixed(2)} m/s`);
      });

      await padCheck('right stick looks left and right', async () => {
        for (const sign of [1, -1]) {
          await fresh();
          const a = await state(pad);
          await run({ axes: { [AXIS.RX]: sign } }, 60);
          const b = await state(pad);
          const turned = dot(b.camForward, a.camRight) * sign;
          assert(turned > 0.2, `after pushing ${sign > 0 ? 'right' : 'left'} the view turned ${turned.toFixed(2)}`);
        }
      });

      await padCheck('Y changes view, once per press', async () => {
        for (const expected of [true, false]) {
          await push(PAD.Y);
          for (let i = 0; i < 8; i++) {
            assert((await cockpit()) === expected, `wrong view on frame ${i + 1}, expected ${expected ? 'cockpit' : 'chase'}`);
            await step(1);
          }
        }
      });

      await padCheck('Menu pauses / resumes', async () => {
        await run(press(PAD.RT), 60);
        await push(PAD.MENU);
        const a = await drive();
        for (let i = 0; i < 8; i++) {
          assert(await paused(), `did not stay paused on held frame ${i + 1}`);
          await step(1);
        }
        await run({ buttons: { [PAD.RT]: 1 } }, 30);
        assert(Math.abs((await drive()).s - a.s) < 1e-3, 'still moving while paused');
        await push(PAD.MENU);
        assert(!(await paused()), 'pressing Menu again did not resume');
        const b = await drive();
        const c = await run(press(PAD.RT), 60);
        assert(c.s > b.s + 0.3, 'did not move forward after resuming');
      });

      await padCheck('X resets', async () => {
        await run(press(PAD.RT), 90);
        await run({}, 3);
        const before = await drive();
        await push(PAD.X);
        const after = await drive();
        assert(before.speed > 3, `speed before reset too low: ${before.speed.toFixed(2)}`);
        assert(Math.abs(after.speed) < 0.5 && Math.abs(after.s - before.s) < 2,
          `speed=${after.speed.toFixed(2)}, s ${before.s.toFixed(1)} → ${after.s.toFixed(1)}`);
      });

      await padCheck('View toggles HUD, once per press', async () => {
        for (const expected of [true, false]) {
          await push(PAD.VIEW);
          for (let i = 0; i < 4; i++) {
            assert((await hudHidden()) === expected, `HUD should be ${expected ? 'hidden' : 'shown'}`);
            await step(1);
          }
        }
      });

      await padCheck('disconnect while driving leaves no stuck input, keyboard still works', async () => {
        const held = { axes: { [AXIS.LX]: 1 }, buttons: { [PAD.RT]: 1 } };
        const moving = await run(held, 60);
        assert(moving.speed > 1 && moving.steer > 0.2, 'pad was not driving before disconnect');
        await pad.evaluate(() => window.fakePad.disconnect());
        await step(3);
        assert(await paused(), 'no auto-pause when the active pad disconnected');
        await action('pause');
        const a = await drive();
        await step(60);
        const b = await drive();
        assert(b.speed <= a.speed + 0.05, `still accelerating after disconnect: ${a.speed.toFixed(2)} → ${b.speed.toFixed(2)}`);
        assert(Math.abs(b.steer) < 0.05, `steering stuck after disconnect: ${b.steer.toFixed(2)}`);
        await pad.evaluate((s) => window.game.reset(s), testS);
        await step(60);
        const idle = await drive();
        assert(Math.abs(idle.speed) < 0.05 && Math.abs(idle.steer) < 0.01, 'input left over after reset');
        try {
          await pad.keyboard.down('KeyW');
          await pad.keyboard.down('KeyD');
          await step(60);
          const keys = await drive();
          assert(keys.speed > 1 && keys.steer > 0.2, `keyboard not working: speed=${keys.speed.toFixed(2)}, steer=${keys.steer.toFixed(2)}`);
        } finally {
          await pad.keyboard.up('KeyW');
          await pad.keyboard.up('KeyD');
        }
        await step(60);
        assert(Math.abs((await drive()).steer) < 0.05, 'steering did not centre after key release');
      });

      // SHANWAN USB: empty mapping, 13 buttons, 10 axes. All data below is simulated, not measured on hardware.
      const raw = (controls = {}) => ({ ...controls, raw: true });
      const tap = (index) => raw({ buttons: { [index]: 1 } });
      const rawPush = async (index) => {
        await run(raw(), 3);
        await run(tap(index), 1);
      };
      const rawCheck = (name, fn) => check(`gamepad: SHANWAN ${name}`, async () => {
        await fresh(raw());
        return fn();
      });

      await rawCheck('neutral hat does not drift and hint labels are right', async () => {
        const before = await state(pad);
        for (const hat of [0, 9 / 7, 23 / 7]) await run(raw({ axes: { 9: hat } }), 60);
        const after = await drive();
        const now = await state(pad);
        assert(Math.abs(after.speed) < 0.05 && Math.abs(after.steer) < 0.01, `moving while neutral: ${JSON.stringify(after)}`);
        assert(dot(before.camForward, now.camForward) > 0.999 && !(await paused()), 'view or pause changed while neutral');
        const labels = (await pad.locator('#pad-keys kbd[data-pad]').allTextContents()).join(' ');
        assert(labels === 'R1/R2 L1/L2 × △ □ Start', `hints were ${labels}`);
      });

      for (const [label, gas, brake] of [
        ['left stick', { axes: { 1: -1 } }, { axes: { 1: 1 } }],
        ['R1 / L1', { buttons: { 5: 1 } }, { buttons: { 4: 1 } }],
        ['R2 / L2', { buttons: { 7: 1 } }, { buttons: { 6: 1 } }],
      ]) {
        await rawCheck(`${label} accelerates, brakes and reverses`, async () => {
          const forward = await run(raw(gas), 120);
          assert(forward.speed > 3, `did not accelerate: ${forward.speed.toFixed(2)}`);
          const reverse = await run(raw(brake), 300);
          assert(reverse.speed < -0.5, `did not brake then reverse: ${reverse.speed.toFixed(2)}`);
        });
      }

      await rawCheck('△ view and Select HUD fire once, □ resets', async () => {
        for (const [index, read] of [[0, cockpit], [9, hudHidden]]) {
          for (const expected of [true, false]) {
            await rawPush(index);
            for (let i = 0; i < 4; i++) {
              assert((await read()) === expected, `button ${index} state should be ${expected}`);
              await step(1);
            }
          }
        }
        await run(raw({ axes: { 1: -1 } }), 90);
        await rawPush(3);
        assert(Math.abs((await drive()).speed) < 0.5, '□ did not reset');
      });

      await rawCheck('Start pauses, × resumes, disconnect while driving pauses', async () => {
        await rawPush(8);
        assert(await paused(), 'Start did not pause');
        await rawPush(2);
        assert(!(await paused()), '× did not resume');
        const moving = await run(raw({ axes: { 1: -1 } }), 60);
        assert(moving.speed > 1, 'not driving before disconnect');
        await pad.evaluate(() => window.fakePad.disconnect());
        await step(3);
        assert(await paused(), 'no auto-pause when the active pad disconnected');
        await action('pause');
        const a = await drive();
        await step(60);
        const b = await drive();
        assert(b.speed <= a.speed + 0.05, `still accelerating after disconnect: ${a.speed.toFixed(2)} → ${b.speed.toFixed(2)}`);
      });
    }

    await check('lamps are named and the car faces the same way as the opening camera', () => {
      assert(start.carForward, 'headLamp / tailLamp not found on the car');
      const alignment = dot(start.carForward, start.camForward);
      assert(alignment > 0.7, `angle between car nose and camera forward too large, dot=${alignment.toFixed(2)}`);
    });

    await check('no built-in rAF: state does not move unless step is called', async () => {
      await reset(testS);
      await holding(['KeyW'], () => step(60));
      const before = await state();
      await page.waitForTimeout(500);
      const after = await state();
      assert(before.s === after.s && dist(before.pos, after.pos) < 1e-6, `s ${before.s} → ${after.s}`);
    });

    await check('reset(s) teleports and zeroes speed', async () => {
      await reset(testS, 0);
      const now = await state();
      assert(Math.abs(now.s - testS) < 2, `expected s=${testS}, got ${now.s}`);
      assert(Math.abs(now.speed) < 0.5, `speed=${now.speed}`);
      assert(dist(now.cam, now.pos) < 40, 'camera did not follow the car');
    });

    const sets = [
      ['WASD', { gas: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD' }],
      ['Arrow keys', { gas: 'ArrowUp', back: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }],
    ];
    for (const [label, keys] of sets) {
      await check(`${label} sets input and clears on release`, async () => {
        for (const [field, key] of Object.entries(keys)) {
          const down = await holding([key], async () => (await state()).input);
          assert(down[field], `input.${field} not true while ${key} is down`);
          assert(!(await state()).input[field], `input.${field} not cleared after ${key} is released`);
        }
      });

      await check(`${label} forward/back direction (camera projection)`, async () => {
        for (const [field, sign] of [['gas', 1], ['back', -1]]) {
          await reset(testS);
          const a = await state();
          await holding([keys[field]], () => step(120));
          const b = await state();
          const along = dot(sub(b.pos, a.pos), a.camForward);
          assert(along * sign > 0.3, `${field} moved ${along.toFixed(2)} m along the camera forward axis`);
        }
      });

      await check(`${label} left/right steering (camera projection)`, async () => {
        const run = async (turn) => {
          await reset(testS);
          return holding([keys.gas], async () => {
            await step(60);
            const a = await state();
            if (turn) await page.keyboard.down(turn);
            await step(45);
            const b = await state();
            return {
              lateral: dot(sub(b.pos, a.pos), a.camRight),
              heading: b.carForward ? dot(b.carForward, a.camRight) : 0,
            };
          });
        };
        // compare with throttle only, to cancel out the bend itself
        const straight = await run(null);
        for (const [turn, sign] of [[keys.left, -1], [keys.right, 1]]) {
          const result = await run(turn);
          const lateral = (result.lateral - straight.lateral) * sign;
          const heading = (result.heading - straight.heading) * sign;
          assert(lateral > 0.05, `${turn} screen sideways movement wrong or too small: ${(lateral * sign).toFixed(3)} m`);
          assert(heading > 0.01, `${turn} nose turned the wrong way or too little: ${(heading * sign).toFixed(3)}`);
        }
      });
    }

    await check('Space handbrake sets input.hand', async () => {
      const down = await holding(['Space'], async () => (await state()).input);
      assert(down.hand, 'input.hand not true while pressed');
      assert(!(await state()).input.hand, 'not cleared after release');
    });

    await check('pause / resume', async () => {
      await reset(testS);
      await holding(['KeyW'], async () => {
        await step(60);
        await action('pause');
        const a = await state();
        await step(60);
        const b = await state();
        await action('pause');
        await step(60);
        const c = await state();
        assert(Math.abs(b.s - a.s) < 1e-3 && dist(a.pos, b.pos) < 1e-3, 'still moving while paused');
        assert(c.s > b.s + 0.3, 'did not keep moving after unpausing');
      });
    });

    await check('restart', async () => {
      await reset(testS + 100);
      await action('restart');
      await step(2);
      const now = await state();
      assert(Math.abs(now.s - start.s) < 2, `s=${now.s}, start was ${start.s}`);
      assert(Math.abs(now.speed) < 0.5, `speed=${now.speed}`);
    });

    await check('cockpit view cockpit.jpg', async () => {
      await reset(testS);
      const outside = await state();
      await action('camera');
      await step(30);
      const inside = await state();
      try {
        assert(dist(outside.cam, inside.cam) > 1, 'camera barely moved after switching');
        assert(dist(inside.cam, inside.pos) < dist(outside.cam, outside.pos), 'cockpit camera is not closer to the car');
        assert(dot(inside.camForward, inside.carForward ?? outside.camForward) > 0.7, 'cockpit view does not face forward');
        return await shot('cockpit.jpg');
      } finally {
        await action('camera');
        await step(30);
      }
    });

    await check('hide HUD / sound toggle', async () => {
      const visible = () => page.evaluate(() => [...document.body.querySelectorAll('*')].filter((el) =>
        el !== window.game.renderer.domElement && !['SCRIPT', 'STYLE'].includes(el.tagName) &&
        el.getClientRects().length && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length);
      const before = await visible();
      await action('hud');
      await page.waitForTimeout(600);
      const hidden = await visible();
      await action('hud');
      await page.waitForTimeout(600);
      await action('sound');
      await action('sound');
      assert(hidden < before, `visible elements ${before} → ${hidden}`);
      assert((await visible()) === before, 'HUD not restored after toggling again');
    });

    await check('lakeside screenshot lakeside.jpg (s=720)', async () => {
      await action('restart');
      await reset(720);
      const now = await state();
      assert(Math.abs(now.s - 720) < 2, `s=${now.s}`);
      return shot('lakeside.jpg');
    });

    await check('full drive in real time midway.jpg / finish.jpg (from s=0, no teleport)', async () => {
      const { LENGTH, roadX } = await import('./route.js');
      const road = Array.from({ length: LENGTH + 121 }, (_, s) => roadX(s));
      const MID_S = 420; // lakeside right bend
      await releaseAll();
      await action('restart');

      // test path follower: only writes the four input booleans, never the car's position, heading or speed
      await page.evaluate(([samples, length]) => {
        const game = window.game;
        const { drive, car, input } = game;
        const forward = new car.position.constructor();
        const xAt = (s) => {
          const i = Math.max(0, Math.min(samples.length - 2, Math.floor(s)));
          return samples[i] + (samples[i + 1] - samples[i]) * (s - i);
        };
        const heading = (s) => Math.atan(xAt(s + 1) - xAt(s));
        const stats = { frames: 0, maxSpeed: 0, maxLateral: 0, offroad: 0, maxJump: 0, startS: drive.s };
        window.testRun = {
          stats,
          drive(untilS, maxFrames) {
            for (let i = 0; i < maxFrames && drive.s < untilS && drive.finished !== true; i++) {
              const s = drive.s;
              const v = Math.abs(drive.speed);

              // error between the look-ahead point and car heading → pure-pursuit curvature → wanted steering
              const ahead = 5 + v * 0.45;
              const dx = xAt(s + ahead) - car.position.x;
              const dz = -(s + ahead) - car.position.z;
              forward.set(0, 0, -1).applyQuaternion(car.quaternion);
              const error = Math.atan2(dx, -dz) - Math.atan2(forward.x, -forward.z);
              const curvature = 2 * Math.sin(error) / Math.hypot(dx, dz);
              const maxAngle = Math.min(0.56, Math.atan(2.78 * 9.2 / Math.max(1, v * v)));
              const wanted = Math.max(-1, Math.min(1, Math.atan(curvature * 2.78) / maxAngle));
              input.right = wanted - drive.steer > 0.04;
              input.left = wanted - drive.steer < -0.04;

              // limit speed for the bends ahead
              let limit = 40;
              for (let d = 0; d <= 70; d += 5) {
                const bend = Math.abs(heading(s + d + 6) - heading(s + d)) / 6;
                limit = Math.min(limit, Math.sqrt(6.5 / Math.max(bend, 1e-4) + 2 * 6 * d));
              }
              input.back = v > limit + 1.5;
              input.gas = !input.back && v < limit;

              const before = car.position.clone();
              game.step(1 / 60);
              stats.frames++;
              stats.maxJump = Math.max(stats.maxJump, Math.hypot(car.position.x - before.x, car.position.z - before.z));
              stats.maxSpeed = Math.max(stats.maxSpeed, Math.abs(drive.speed) * 3.6);
              const slope = xAt(drive.s + 1) - xAt(drive.s);
              stats.maxLateral = Math.max(stats.maxLateral, Math.abs(car.position.x - xAt(drive.s)) / Math.hypot(1, slope));
              if (drive.offroad) stats.offroad++;
              if (drive.s >= length) break;
            }
            return { ...stats, s: drive.s, speed: drive.speed * 3.6, finished: drive.finished === true };
          },
        };
      }, [road, LENGTH]);

      try {
        const run = (untilS, frames) => page.evaluate(([s, n]) => window.testRun.drive(s, n), [untilS, frames]);
        const mid = await run(MID_S, 60 * 180);
        assert(mid.startS < 1, `did not start at s=0: ${mid.startS}`);
        assert(mid.s >= MID_S, `did not reach the lakeside bend, stopped at s=${mid.s.toFixed(1)}`);
        assert(mid.speed > 40, `too slow through the lakeside bend: ${mid.speed.toFixed(0)} km/h`);
        await shot('midway.jpg');

        const end = await run(LENGTH, 60 * 180);
        assert(end.finished, `did not finish, stopped at s=${end.s.toFixed(1)}`);
        await releaseAll();
        await page.evaluate(() => {
          const { input, step } = window.game;
          input.gas = input.back = input.left = input.right = false;
          for (let i = 0; i < 180; i++) step(1 / 60); // let the game brake itself after the line
        });
        await page.waitForTimeout(800);
        await shot('finish.jpg');

        const ui = await page.evaluate(() => ({
          time: document.querySelector('#finish-time').textContent.trim(),
          speed: Number(document.querySelector('#finish-speed').textContent),
        }));
        const seconds = end.frames / 60;
        const average = LENGTH / seconds * 3.6;
        const offroad = end.offroad / 60;
        const summary = `result time ${ui.time}, average ${ui.speed} km/h; physics ${seconds.toFixed(1)} s, top ${end.maxSpeed.toFixed(0)} km/h, ` +
          `bend shot ${mid.speed.toFixed(0)} km/h @ s=${Math.round(mid.s)}, max off centre ${end.maxLateral.toFixed(2)} m, off road ${offroad.toFixed(2)} s`;
        assert(end.maxJump < 1, `moved ${end.maxJump.toFixed(2)} m in one frame, looks like a teleport`);
        assert(seconds > 70 && seconds < 150, `unreasonable time: ${summary}`);
        assert(ui.speed > 55 && ui.speed < 115 && Math.abs(ui.speed - average) < 3, `odd average speed: ${summary}`);
        assert(end.maxSpeed < 115, `odd top speed: ${summary}`);
        assert(offroad === 0, `left the road: ${summary}`);
        return summary;
      } finally {
        await page.evaluate(() => {
          const { input } = window.game;
          input.gas = input.back = input.left = input.right = false;
          delete window.testRun;
        });
      }
    });

    await check('collision boxes screenshot debug.jpg', async () => {
      await action('restart');
      await reset(testS);
      await page.evaluate(() => window.game.drive.debug(true));
      try {
        await step(2);
        return await shot('debug.jpg');
      } finally {
        await page.evaluate(() => window.game.drive.debug(false));
      }
    });

    await check('normal mode starts', async () => {
      const normal = await context.newPage();
      watch(normal, 'normal');
      await normal.goto(url, { waitUntil: 'load', timeout: 120000 });
      await normal.locator('#loader.done').waitFor({ state: 'attached', timeout: 120000 });
      await normal.locator('#loader').waitFor({ state: 'hidden' });
      await normal.close();
    });

    await check('SHANWAN raw readings (simulated: empty mapping, 13 buttons, 10 axes)', async () => {
      const source = await readFile(path.join(root, 'gamepad.js'), 'utf8');
      const unit = await context.newPage();
      try {
        watch(unit, 'shanwan');
        const problems = await unit.evaluate(async (moduleUrl) => {
          const { createGamepad } = await import(moduleUrl);
          let pad = null;
          Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
          const problems = [];
          const expect = (label, actual, wanted) => {
            const [a, w] = [JSON.stringify(actual), JSON.stringify(wanted)];
            if (a !== w) problems.push(`${label} got ${a}, expected ${w}`);
          };
          let reader = createGamepad();
          const read = ({ axes = {}, buttons = [], count = 10, size = 13, mapping = '',
            id = 'PS3/PC Gamepad (Vendor: 2563 Product: 0575)' } = {}) => {
            pad = {
              id, mapping, index: 0, connected: true,
              axes: Array.from({ length: count }, (_, i) => axes[i] ?? 0),
              buttons: Array.from({ length: size }, (_, i) => ({ pressed: buttons.includes(i), value: +buttons.includes(i) })),
            };
            return reader.poll();
          };
          const drive = (controls) => { const f = read(controls); return [f.gas, f.brake, f.steer]; };
          const hat = (n) => ({ axes: { 9: 2 * n / 7 - 1 } });

          expect('pad type', read().type, 'shanwan');
          for (const [name, v] of [['initial 0', 0], ['n=8', 9 / 7], ['n=15', 23 / 7]]) {
            expect(`hat neutral ${name}`, drive({ axes: { 9: v } }), [0, 0, 0]);
          }
          [[1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 1, -1], [0, 0, -1], [1, 0, -1]]
            .forEach((wanted, n) => expect(`hat direction ${n}`, drive(hat(n)), wanted));

          let f = read({ axes: { 2: 1, 5: -1 } });
          expect('right stick uses axes 2 / 5', [f.lookX > 0.5, f.lookY < -0.5], [true, true]);
          f = read({ axes: { 3: 1, 4: 1 } });
          expect('axes 3 / 4 ignored with 10 axes', [f.lookX, f.lookY], [0, 0]);
          expect('short array: right Y falls back to axis 3', read({ count: 4, axes: { 3: 1 } }).lookY > 0.9, true);

          expect('left stick forward', drive({ axes: { 1: -1 } }), [1, 0, 0]);
          expect('left stick back', drive({ axes: { 1: 1 } }), [0, 1, 0]);
          expect('left stick dead zone', drive({ axes: { 0: 0.1, 1: -0.1 } }), [0, 0, 0]);
          const half = read({ axes: { 1: -0.6 } }).gas;
          expect('half push is analog', half > 0.3 && half < 0.7, true);
          for (const i of [5, 7]) expect(`shoulder ${i} accelerates`, drive({ buttons: [i] }), [1, 0, 0]);
          for (const i of [4, 6]) expect(`shoulder ${i} brakes`, drive({ buttons: [i] }), [0, 1, 0]);

          for (const [index, standard] of [[2, 0], [1, 1], [3, 2], [0, 3], [8, 9], [9, 8]]) {
            read();
            expect(`raw button ${index} edge`, [...read({ buttons: [index] }).pressed], [standard]);
            expect(`raw button ${index} no repeat when held`, [...read({ buttons: [index] }).pressed], []);
          }
          read();
          f = read({ buttons: [12] });
          expect('Guide is not D-pad up', [f.gas, [...f.pressed]], [0, []]);

          reader = createGamepad();
          const held = { axes: { 1: -1, 9: -1 }, buttons: [2, 5] };
          read(held);
          f = read(held);
          expect('controls held on connect are ignored', [f.gas, f.hand, [...f.pressed]], [0, false, []]);
          read();
          expect('works after release', drive({ axes: { 1: -1 } }), [1, 0, 0]);

          reader = createGamepad();
          expect('other unmapped pads still ignored', read({ id: 'Unknown Pad' }).connected, false);
          const standard = { mapping: 'standard', size: 17, count: 4 };
          reader = createGamepad();
          expect('standard pad with the same name: type', read(standard).type, 'ps');
          expect('standard button 12 is still up', drive({ ...standard, buttons: [12] }), [1, 0, 0]);
          expect('standard left stick Y does not drive', drive({ ...standard, axes: { 1: -1 } }), [0, 0, 0]);
          return problems;
        }, `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`);
        assert(!problems.length, problems.join('; '));
      } finally {
        await unit.close();
      }
    });

    // gamepad tests use their own page: the fake pad exists only there and does not affect the tests above; closed afterwards.
    await check('gamepad page starts (simulated standard and SHANWAN pads, index=1)', async () => {
      const padPage = await context.newPage();
      try {
        watch(padPage, 'gamepad');
        await padPage.addInitScript(() => {
          let pad = null;
          let stamp = 0;
          const button = (value) => ({ pressed: value > 0.12, touched: value > 0, value });
          // return a snapshot each time like Chrome; slots 0, 2 and 3 are empty
          Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            value: () => {
              const list = [null, pad && { ...pad, axes: [...pad.axes], buttons: pad.buttons.map((b) => ({ ...b })) }, , null];
              return list;
            },
          });
          const announce = (type, gamepad) => {
            const event = new Event(type);
            Object.defineProperty(event, 'gamepad', { value: gamepad });
            window.dispatchEvent(event);
          };
          // each call sets the full state; unlisted axes and buttons return to neutral
          window.fakePad = {
            set({ axes = {}, buttons = {}, raw = false } = {}) {
              const added = !pad;
              pad = {
                id: raw ? 'PS3/PC Gamepad (Vendor: 2563 Product: 0575)' : 'Test Controller (STANDARD GAMEPAD)',
                index: 1, connected: true, mapping: raw ? '' : 'standard',
                timestamp: ++stamp,
                axes: Array.from({ length: raw ? 10 : 4 }, (_, i) => axes[i] ?? 0),
                buttons: Array.from({ length: raw ? 13 : 17 }, (_, i) => button(buttons[i] ?? 0)),
              };
              if (added) announce('gamepadconnected', pad);
            },
            disconnect() {
              const old = pad;
              pad = null;
              if (old) announce('gamepaddisconnected', { ...old, connected: false });
            },
          };
        });
        await padPage.goto(`${url}?test`, { waitUntil: 'load', timeout: 120000 });
        await padPage.waitForFunction(() => window.game?.step, null, { timeout: 120000 });
        await padPage.locator('#loader').waitFor({ state: 'hidden' });
        await checkGamepad(padPage);
      } finally {
        await padPage.close();
      }
    });
  }

  await check('WebGL state is healthy', async () => {
    const gl = await page.evaluate(() => {
      window.game.render();
      const context = window.game.renderer.getContext();
      return { lost: context.isContextLost(), error: context.getError() };
    });
    assert(!gl.lost && gl.error === 0, JSON.stringify(gl));
  });
} catch (error) {
  failures.push('startup');
  console.log(`✗ startup failed: ${error.message.split('\n')[0]}`);
} finally {
  await browser.close();
}

await check('no console / shader / network errors', () => {
  if (errors.length) console.log([...new Set(errors)].slice(0, 20).join('\n'));
  assert(!errors.length, `${errors.length} found`);
});

console.log(failures.length ? `\n${failures.length} failed: ${failures.join(', ')}` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
