# E120: Corolla driving simulator

A browser driving game around a Toyota Corolla E120 (ninth generation, 2000–2007).
Three.js for rendering, cannon-es for rigid bodies and collisions, Web Audio for sound, React and Tailwind for menus and HUD.

```
npm install
npm run dev       # development
npm run build     # one self-contained dist/index.html
```

`?quality=low|medium|high` forces a graphics tier. `?debug` exposes the game as `window.__game`.

## Structure

```
src/
  App.tsx                     canvas host, loading and error screens
  ui/                         Menu, Hud, Cluster (gauges), TouchControls, Dialogs, Settings
  game/
    config.ts                 car data, engine and gearbox, paints, quality tiers, levels
    assets.ts                 ← plug in real .glb, .hdr and audio files here
    core/
      GameManager.ts          fixed-step loop, game phases, wiring between systems
      store.ts                snapshot the React layer reads
      math.ts                 curves, noise, damping, seeded random
    input/InputManager.ts     keyboard, touch stick and buttons, gamepad
    vehicle/
      Vehicle.ts              ties physics to the visual rig; doors, lamps, wipers, gauges
      VehiclePhysics.ts       suspension, Ackermann steering, tyres, ABS, TRC, VSC, contacts
      Powertrain.ts           engine, torque converter, 4-speed automatic
      DoorSystem.ts           hinged doors that react to acceleration and airflow
      DamageModel.ts          soft-body style dents on any mesh
      WindscreenRain.ts       raindrops the wipers clear
      CorollaModel.ts         GLTFLoader setup, node and material mapping
      rig.ts                  the contract between model and simulation
      body/                   procedural E120: surface, panels, interior, wheels, materials
    world/                    track, ground, sky and time of day, vegetation, roadside, traffic, effects
    audio/                    synth.ts (sound recipes), AudioManager.ts (mixer, spatial audio)
    gameplay/                 ScoreSystem.ts, LevelManager.ts
    render/                   RenderPipeline.ts (AO, bloom, grading, SMAA), CameraRig.ts
```

## Using a real car model

Save it as `public/models/corolla_e120.glb` and reload. The loader finds parts by node name, so
name them `wheel_FL`, `door_FL`, `boot`, `steering_wheel` and so on. `src/game/assets.ts` lists the
export settings and names; `NODE_ALIASES` in `CorollaModel.ts` accepts other conventions.
If the file is missing or unusable the procedural car is used.

Note that `npm run build` inlines code and textures but copies `public/` next to `index.html`,
so deploy the whole `dist/` folder once you add a model, HDRI or recordings.

## Tuning

- **Handling:** `COROLLA` in `config.ts`. Springs, dampers, anti-roll bars, tyre curve, brakes.
- **Difficulty:** `LEVELS` in `config.ts`. Each level sets traffic, closures, grip, rain, gate speed and time.
- **Track:** `RAW` control points in `world/Track.ts`. Road, scenery, traffic and gates follow.
