# Ladakh Drive

Made by Sandeep Kumar Naysrania.

[▶ Play online](https://naysrania18.github.io/ladakh-drive/)

Free base edition · [ISC code licence](LICENSE) · [Assets and licences](ASSETS.md) · [Commercial use](COMMERCIAL.md)

![Setting off beside the prayer flags, along the lake towards Kharzong La](preview.jpg)

Set off from the prayer flags on the hillside, follow the lakeshore on your right, and drive through the flags at the pass. Gravel off the road gives less grip; lift off before a bend and accelerate once you are back in the wheel tracks.

**The route is fictional and inspired by Ladakh, India.** Pangmo Tso (inspired by Pangong Tso) and Kharzong La (inspired by Khardung La) are invented places. The route is about 2.4 km long, and its altitudes and distances are for the game only.

## Start driving

Run `npm ci` and `npm run build`, then double-click `ladakh-drive.html` to open it in a browser that supports WebGL 2. The built file needs no network, installation or server. The `index.html` in the source is a build template, not the game.

| Action | Keys |
| --- | --- |
| Accelerate / brake, reverse | W / S or ↑ / ↓ |
| Steer | A / D or ← / → |
| Handbrake / return to road | Space / R |
| Cockpit or chase view | C |
| Look around / zoom (chase view) | Mouse drag / wheel |
| Hide or show HUD / fullscreen | H / F |
| Sound / pause | M / P or Esc |

### Gamepad

Connect a gamepad by Bluetooth or USB, click the game, then press and release any button on the pad. On first connection, or when you return to the game, centre the sticks and release every button before driving. The game supports the browser's `standard` layout and the non-standard pad listed below.

| Action | Xbox | PlayStation |
| --- | --- | --- |
| Steer / look around | Left stick / right stick | Left stick / right stick |
| Throttle / brake, reverse once stopped | RT / LT | R2 / L2 |
| Handbrake | A | × |
| Return to road | X | □ |
| Change view | Y | △ |
| Pause / resume | Menu | Options |
| Hide or show HUD | View | Create / Share |
| Resume when paused, drive again after finishing | A | × |

Sticks and triggers are analog. The D-pad also steers left and right and accelerates or brakes up and down. If the browser is blocking sound, click the game.

**SHANWAN PS3/PC Gamepad (USB 2563:0575):** in Chrome on a Mac, the raw axes and buttons work even when the browser does not give the pad a standard layout. Push the left stick forward to accelerate, pull it back to brake or reverse, and move it sideways to steer; R1 / R2 also accelerate and L1 / L2 brake. The right stick looks around, Start pauses and Select hides or shows the HUD. The face buttons follow the PlayStation layout above.

## Changing and testing

Use Node.js 22 or later. Run `npm ci` in this folder, then `npm run build` to make the standalone HTML. `npm test` needs Chrome installed; it checks steering direction and camera, pause, reset and reaching the finish, and saves game screenshots locally.

The route is measured in metres, `s = -z`, the right side is world +X, and the lake surface is at height 0. `route.js` defines distance and centre line, and `heightAt(x,z)` in `terrain.js` is the single source of ground height. If you lengthen the route, also check terrain coverage, landmark and finish positions, distant seams and the distance readout. Vehicle, driving and sound, camera and HUD are in `vehicle.js`, `drive.js`, `main.js` and `ui.js`.

## Asset sources

- [Everestpanoram.jpg](https://commons.wikimedia.org/wiki/File:Everestpanoram.jpg), W. Mason Fuller, public domain.
- [Kloppenheim 06](https://polyhaven.com/a/kloppenheim_06), Greg Zaal / Poly Haven, CC0.
- Clouds: [Kloofendal 48d Partly Cloudy](https://polyhaven.com/a/kloofendal_48d_partly_cloudy), Poly Haven, CC0.
- Ground: [Dry Ground Rocks](https://polyhaven.com/a/dry_ground_rocks), [Rocky Trail](https://polyhaven.com/a/rocky_trail), [Gravelly Sand](https://polyhaven.com/a/gravelly_sand), [Cliff Side](https://polyhaven.com/a/cliff_side), [Brown Mud Rocks 01](https://polyhaven.com/a/brown_mud_rocks_01), Poly Haven, CC0.

The distant scenery is a game environment texture made from photos that were selected, stitched and colour-graded. It is not a survey of any real place. The build uses the baked texture directly and does not need the original photos.
