"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { HoneyCell } from "./HoneycombHero";

const S = 1.0; // centre-to-vertex of a cell slot
const GAP = 0.07;
const DEPTH = 0.42;
const SQ3 = Math.sqrt(3);

/** Axial coordinates: centre, then ring one clockwise from the right, then ring two. */
const RING1: Array<[number, number]> = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
const RING2: Array<[number, number]> = [[2, 0], [1, 1], [0, 2], [-1, 2], [-2, 2], [-2, 1], [-2, 0], [-1, -1], [0, -2], [1, -2], [2, -2], [2, -1]];
const toXY = ([q, r]: [number, number]): [number, number] => [S * SQ3 * (q + r / 2), -S * 1.5 * r];

function hexShape(radius: number, hole?: number) {
  const pts = (rad: number) =>
    Array.from({ length: 6 }, (_, k) => {
      const a = (Math.PI / 180) * (60 * k - 90);
      return new THREE.Vector2(rad * Math.cos(a), rad * Math.sin(a));
    });
  const shape = new THREE.Shape(pts(radius));
  if (hole) shape.holes.push(new THREE.Path(pts(hole).reverse()));
  return shape;
}

function labelTexture(text: string, fg: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const size = text.length > 6 ? 40 : text.length > 4 ? 50 : 60;
  ctx.font = `600 ${size}px Geist, ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText(text, 128, 132);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function Environment() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.5;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

interface Slot {
  xy: [number, number];
  ring: 0 | 1 | 2;
  cell: HoneyCell | null;
}

function Comb({ slots, active, onHover, onSelect }: { slots: Slot[]; active: boolean; onHover: (i: number | null) => void; onSelect: (i: number) => void }) {
  const group = useRef<THREE.Group>(null);
  const meshes = useRef<Array<THREE.Mesh | null>>([]);
  const start = useRef<number | null>(null);
  const light = useRef<THREE.PointLight>(null);

  const geo = useMemo(() => {
    const bevel = { depth: DEPTH, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 3 };
    return {
      solid: new THREE.ExtrudeGeometry(hexShape(S - GAP - 0.05), bevel),
      rim: new THREE.ExtrudeGeometry(hexShape(S - GAP - 0.05, S - GAP - 0.2), { ...bevel, depth: DEPTH * 0.7 }),
      face: new THREE.CircleGeometry(S * 0.72, 6),
    };
  }, []);

  const materials = useMemo(
    () =>
      slots.map((s) => {
        if (s.ring === 0) {
          return new THREE.MeshPhysicalMaterial({ color: "#f5b82e", metalness: 0.9, roughness: 0.3, clearcoat: 0.5, clearcoatRoughness: 0.3, emissive: "#d98a16", emissiveIntensity: 0.12 });
        }
        return new THREE.MeshPhysicalMaterial({
          color: s.cell ? "#2b2a27" : "#181817",
          metalness: 0.85,
          roughness: s.cell ? 0.34 : 0.46,
          clearcoat: 0.4,
          clearcoatRoughness: 0.4,
          emissive: "#f5b82e",
          emissiveIntensity: 0,
        });
      }),
    [slots],
  );

  const labels = useMemo(
    () => slots.map((s) => (s.ring === 0 ? labelTexture("$HIVE", "#141414") : s.cell ? labelTexture(`$${s.cell.symbol}`.slice(0, 9), "#f5f2ea") : null)),
    [slots],
  );

  // The light travels centre -> ring one -> its ring-two neighbour -> next ring-one cell -> centre.
  const path = useMemo(() => {
    const p: Array<[number, number]> = [];
    for (let i = 0; i < 6; i += 2) {
      p.push([0, 0], toXY(RING1[i]), toXY(RING2[i * 2]), toXY(RING1[(i + 1) % 6]));
    }
    return p;
  }, []);

  useEffect(
    () => () => {
      Object.values(geo).forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      labels.forEach((t) => t?.dispose());
    },
    [geo, materials, labels],
  );

  useFrame((state) => {
    if (!active || !group.current) return;
    const t = state.clock.elapsedTime;
    start.current ??= t;
    const since = t - start.current;

    // Cursor response: a few degrees, eased, never a spin.
    const g = group.current;
    g.rotation.y += (state.pointer.x * 0.16 - g.rotation.y) * 0.05;
    g.rotation.x += (-0.52 - state.pointer.y * 0.1 - g.rotation.x) * 0.05;
    g.rotation.z = Math.sin(t * 0.12) * 0.035;

    const u = (t * 0.55) % path.length;
    const a = path[Math.floor(u)];
    const b = path[(Math.floor(u) + 1) % path.length];
    const f = u - Math.floor(u);
    const ease = f * f * (3 - 2 * f);
    const px = a[0] + (b[0] - a[0]) * ease;
    const py = a[1] + (b[1] - a[1]) * ease;
    if (light.current) light.current.position.set(px, py, 1.3);

    slots.forEach((s, i) => {
      const m = meshes.current[i];
      if (!m) return;
      const delay = s.ring * 0.22 + (i % 6) * 0.035;
      const k = Math.min(1, Math.max(0, (since - delay) / 0.9));
      const e = 1 - Math.pow(2, -10 * k);
      m.scale.setScalar(0.6 + 0.4 * e);
      m.position.z = (1 - e) * -1.2 + (s.ring === 0 ? 0.16 : 0);
      (m.material as THREE.MeshPhysicalMaterial).opacity = e;
      if (s.ring !== 0) {
        const d2 = (s.xy[0] - px) ** 2 + (s.xy[1] - py) ** 2;
        materials[i].emissiveIntensity = Math.exp(-d2 / 0.9) * 0.34 * e;
      }
    });
  });

  return (
    <group ref={group} rotation={[-0.52, 0, 0]}>
      <pointLight ref={light} color="#f5b82e" intensity={5} distance={5} decay={2} />
      {slots.map((s, i) => (
        <mesh
          key={i}
          ref={(m) => {
            meshes.current[i] = m;
          }}
          geometry={s.ring !== 0 && !s.cell ? geo.rim : geo.solid}
          material={materials[i]}
          position={[s.xy[0], s.xy[1], 0]}
          onPointerOver={(e) => {
            e.stopPropagation();
            onHover(i);
            document.body.style.cursor = s.cell ? "pointer" : "default";
          }}
          onPointerOut={() => {
            onHover(null);
            document.body.style.cursor = "";
          }}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(i);
          }}
        >
          {labels[i] && (
            <mesh geometry={geo.face} position={[0, 0, DEPTH + 0.056]} raycast={() => null}>
              <meshBasicMaterial map={labels[i]!} transparent toneMapped={false} />
            </mesh>
          )}
        </mesh>
      ))}
    </group>
  );
}

export default function Honeycomb3D({ cells, active, onHover, onSelect }: { cells: HoneyCell[]; active: boolean; onHover: (i: number | null) => void; onSelect: (i: number) => void }) {
  const slots = useMemo<Slot[]>(() => {
    const ring1 = RING1.map((c, i): Slot => ({ xy: toXY(c), ring: 1, cell: cells[i] ?? null }));
    const ring2 = RING2.map((c, i): Slot => ({ xy: toXY(c), ring: 2, cell: cells[6 + i] ?? null }));
    return [{ xy: [0, 0], ring: 0, cell: null }, ...ring1, ...ring2];
  }, [cells]);

  return (
    <Canvas
      dpr={[1, 1.75]}
      frameloop={active ? "always" : "never"}
      camera={{ position: [0, -0.3, 14.2], fov: 34 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
      }}
    >
      <Environment />
      <ambientLight intensity={0.25} />
      <directionalLight position={[-4, 6, 6]} intensity={1.1} color="#f5f2ea" />
      <directionalLight position={[6, -2, 3]} intensity={0.5} color="#d98a16" />
      <Comb slots={slots} active={active} onHover={onHover} onSelect={onSelect} />
    </Canvas>
  );
}
