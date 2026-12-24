// 内置展厅模型对应的 Sculta-Pipe 源码（与 examples/*.sculta 保持一致，零 Vite 专有导入）
export const EXAMPLE_SOURCES: Readonly<Record<string, string>> = {
  "gear-drive": `# Precision Helical-Bevel Gear Drive (Sculta v0.4.8 Showcase)
# Showcases: helical gear(), bevel_gear(), vcolor(), emissive ring,
#            embedded glTF cameras & KHR_lights_punctual scene lights.
# Run: npx sculta-play --watch examples/gear-drive.sculta
units("mm")

# 1. Anodized dark steel mounting collar
base = pipe(30, 10, 6)
  | align_z0(0)
  | mat("oxide_base", color=(0.18, 0.22, 0.28), metallic=0.84, roughness=0.34)

# 2. Helical spur gear with z-axis heat-tempered vertex color gradient
helical = gear(24, 2, 16, helix=22, helix_steps=16, bore=10)
  | align_z0(6)
  | vcolor(low=(0.36, 0.56, 0.84), high=(0.90, 0.84, 0.72), axis="z")
  | mat("tempered_steel", metallic=0.92, roughness=0.22)

# 3. Emissive telemetry indicator ring seated flush on top of helical gear
glow_ring = pipe(14.5, 10.2, 2.2)
  | align_z0(22)
  | mat(
      "telemetry_ring",
      color=(0.08, 0.58, 0.90),
      emissive=(0.18, 0.82, 1.0),
      emissive_strength=2.2,
      metallic=0.25,
      roughness=0.20,
    )

# 4. Precision bevel gear crown (solid gear + central bore cut for strict manifold)
bevel = bevel_gear(16, 2, cone=45, fw=8)
  | cut(cyl(6, 30))
  | align_z0(24.2)
  | mat("machined_brass", color=(0.88, 0.72, 0.36), metallic=0.94, roughness=0.19)

# 5. Stepped ground chrome center shaft (0.2 mm radial clearance inside bores)
shaft = pipe(5.8, 2.6, 36)
  | align_z0(0)
  | mat("chrome_shaft", color=(0.88, 0.91, 0.96), metallic=0.96, roughness=0.14)

# Embedded glTF cameras (#472) — switchable via the topbar Camera dropdown
cam_hero = camera(eye=(76, -72, 54), target=(0, 0, 15), fov=36, name="Hero 3/4")
cam_bevel = camera(eye=(46, -34, 34), target=(0, 0, 22), fov=33, name="Bevel Detail")
cam_top = camera(eye=(0, -0.5, 98), target=(0, 0, 15), fov=35, name="Top Axial")

# Embedded KHR_lights_punctual scene lights (#472) — toggle Studio HDRI / Scene Lights
key_light = light(
  kind="point",
  at=(75, -55, 78),
  color=(1.0, 0.88, 0.70),
  intensity=0.035,
  name="Warm Key",
)
rim_spot = light(
  kind="spot",
  at=(-68, 54, 60),
  target=(0, 0, 15),
  color=(0.28, 0.78, 1.0),
  intensity=0.028,
  inner_cone=20,
  outer_cone=42,
  name="Cyan Rim",
)
sun_fill = sun(
  dir=(-0.4, 0.5, -0.8),
  color=(0.94, 0.96, 1.0),
  intensity=1.2,
  name="Key Sun",
)`,

  flange: `# Parametric CNC Mounting Flange (Sculta-Pipe)
# Run: npx sculta-play --watch examples/flange.sculta
# Edit bore_r, bolt_r, or boss_h and save for <50ms hot-reload.
units("mm")

bore_r = 18
bolt_r = 4.8
boss_h = 12

plate = box(96, 64, 14)
  | bevel("vertical", 8, segs=4)
  | cut(cyl(bore_r, 24))
  | cut(cyl(bolt_r, 24), at=[(-34, -20, 0), (-34, 20, 0), (34, -20, 0), (34, 20, 0)])
  | align_z0(0)
  | mat("brushed_steel", color=(0.76, 0.80, 0.85), metallic=0.92, roughness=0.24)

boss = pipe(bore_r + 8, bore_r, boss_h)
  | on(plate)
  | mat("brushed_steel", color=(0.76, 0.80, 0.85), metallic=0.92, roughness=0.24)

collar = pipe(bore_r + 4.5, bore_r - 2, 4.5)
  | on(boss)
  | mat("oxide_collar", color=(0.23, 0.28, 0.34), metallic=0.85, roughness=0.34)`,

  heatsink: `# Anodized Aluminum Finned Heatsink with Hollow Copper Core
# Run: npx sculta-play --watch examples/heatsink.sculta
units("mm")

_base = box(84, 84, 8)
  | bevel("vertical", 5, segs=3)
  | align_z0(0)

_fins = [box(80, 2.2, 22) | move(0, -35 + i * 7, 18.5) for i in range(11)]
  | cut(cyl(15.8, 30) | move(0, 0, 18.5))

heatsink_body = _base
  | add(_fins)
  | cut(cyl(14.8, 40, segs=48))
  | cut(cyl(3.2, 20), at=[(-34, -34, 0), (-34, 34, 0), (34, -34, 0), (34, 34, 0)])
  | mat("anodized_aluminum", color=(0.24, 0.29, 0.36), metallic=0.86, roughness=0.30)

copper_core = revolve([
    (9.5, 0), (14.5, 0), (14.5, 8), (13.4, 29),
    (11.8, 31), (9.5, 31), (9.5, 18), (7.5, 15), (7.5, 4)
  ], segs=48)
  | mat("machined_copper", color=(0.84, 0.52, 0.36), metallic=0.94, roughness=0.20)`,

  housing: `# Stepped Bearing Housing (Satin Titanium + Hardened Inner Race)
# Run: npx sculta-play --watch examples/bearing-housing.sculta
units("mm")

foot = box(76, 76, 10)
  | bevel("vertical", 10, segs=4)
  | cut(cyl(20, 18))
  | cut(cyl(4.2, 18), at=[(-26, -26, 0), (-26, 26, 0), (26, -26, 0), (26, 26, 0)])
  | align_z0(0)
  | mat("satin_titanium", color=(0.70, 0.73, 0.77), metallic=0.88, roughness=0.28)

housing = revolve([
    (20, 10), (30, 10), (30, 18), (27.5, 20), (27.5, 28),
    (29.5, 29), (29.5, 34), (27, 36), (27, 45), (25, 47),
    (17, 47), (17, 36), (15, 34), (15, 24), (20, 22)
  ], segs=48)
  | mat("satin_titanium", color=(0.70, 0.73, 0.77), metallic=0.88, roughness=0.28)

inner_race = pipe(16.8, 12.2, 9.5)
  | align_z0(36.2)
  | mat("bearing_steel", color=(0.88, 0.91, 0.95), metallic=0.96, roughness=0.14)`,

  manifold: `# Hydraulic Valve Block (Blasted Aluminum + Machined Brass Fittings)
# Run: npx sculta-play --watch examples/valve-block.sculta
units("mm")

body = box(88, 52, 40)
  | bevel("vertical", 5, segs=3)
  | cut(cyl(11, 50), at=[(-20, 0, 0), (20, 0, 0)])
  | cut(cyl(3.4, 50), at=[(-36, -18, 0), (-36, 18, 0), (36, -18, 0), (36, 18, 0)])
  | align_z0(0)
  | mat("blasted_aluminum", color=(0.79, 0.82, 0.86), metallic=0.82, roughness=0.34)

port_left = pipe(14.5, 9.5, 8.5)
  | align_z0(40)
  | move(-20, 0, 0)
  | mat("machined_brass", color=(0.85, 0.71, 0.39), metallic=0.92, roughness=0.21)

port_right = pipe(14.5, 9.5, 8.5)
  | align_z0(40)
  | move(20, 0, 0)
  | mat("machined_brass", color=(0.85, 0.71, 0.39), metallic=0.92, roughness=0.21)

plug_left = cyl(7.2, 6, segs=6, axis="x")
  | move(-47, 0, 20)
  | mat("machined_brass", color=(0.85, 0.71, 0.39), metallic=0.92, roughness=0.21)

plug_right = cyl(7.2, 6, segs=6, axis="x")
  | move(47, 0, 20)
  | mat("machined_brass", color=(0.85, 0.71, 0.39), metallic=0.92, roughness=0.21)`,
};
