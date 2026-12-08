"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

/**
 * A broken-off piece of honeycomb: open wax cells with honey pooled inside, an uneven
 * edge, glossy and warm. It leans like a studio product shot, turns a few degrees on its
 * own and follows the cursor slightly.
 */
const SQ3 = Math.sqrt(3);
const DEPTH = 1.5;

interface Cell {
  x: number;
  y: number;
  edge: number; // 0 centre .. 1 rim of the piece
  seed: number;
}

function buildCells(): Cell[] {
  const out: Cell[] = [];
  const R = 9;
  for (let q = -R; q <= R; q++) {
    for (let r = -R; r <= R; r++) {
      const x = SQ3 * (q + r / 2);
      const y = 1.5 * r;
      const a = Math.atan2(y, x * 0.9);
      // An irregular outline: wider than tall, with bites taken out of it.
      const limit = 7.4 + 0.8 * Math.sin(a * 2 + 0.9) + 0.6 * Math.sin(a * 3 - 0.4) + 0.45 * Math.sin(a * 5 - 1.2) + 0.3 * Math.sin(a * 8 + 2.1);
      const d = Math.hypot(x * 0.9, y);
      if (d > limit) continue;
      const s = Math.sin(q * 91.7 + r * 173.3) * 43758.5453;
      out.push({ x, y, edge: d / limit, seed: s - Math.floor(s) });
    }
  }
  return out;
}

function hexPath(radius: number) {
  return Array.from({ length: 6 }, (_, k) => {
    const a = (Math.PI / 180) * (60 * k - 90);
    return new THREE.Vector2(radius * Math.cos(a), radius * Math.sin(a));
  });
}

function Studio() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.6;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

function Chunk() {
  const cells = useMemo(buildCells, []);
  const group = useRef<THREE.Group>(null);
  const walls = useRef<THREE.InstancedMesh>(null);
  const honey = useRef<THREE.InstancedMesh>(null);
  const start = useRef<number | null>(null);

  const geo = useMemo(() => {
    const wall = new THREE.Shape(hexPath(0.96));
    wall.holes.push(new THREE.Path(hexPath(0.66).reverse()));
    const bevel = { bevelEnabled: true, bevelThickness: 0.13, bevelSize: 0.11, bevelSegments: 6 };
    return {
      wall: new THREE.ExtrudeGeometry(wall, { depth: DEPTH, ...bevel }).translate(0, 0, -DEPTH),
      honey: new THREE.ExtrudeGeometry(new THREE.Shape(hexPath(0.76)), { depth: 0.5, ...bevel, bevelSize: 0.03 }).translate(0, 0, -0.5),
    };
  }, []);

  const mats = useMemo(
    () => ({
      // Wax: soft, slightly rough, lit from within so it never goes grey in shadow.
      wall: new THREE.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.16, emissive: new THREE.Color("#a04a00"), emissiveIntensity: 0.16 }),
      // Honey: wet and deep.
      honey: new THREE.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, emissive: new THREE.Color("#8a3600"), emissiveIntensity: 0.22 }),
    }),
    [],
  );

  useEffect(() => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const c = new THREE.Color();
    const pale = new THREE.Color("#f2b53c");
    const gold = new THREE.Color("#e08a0c");
    const deep = new THREE.Color("#b85206");
    cells.forEach((cell, i) => {
      // Cells near the broken edge are shorter and paler, as if melted back.
      const melt = Math.max(0, cell.edge - 0.72) / 0.28;
      const z = -melt * 0.55 + (cell.seed - 0.5) * 0.12;
      const s = 1 - melt * 0.06 + (cell.seed - 0.5) * 0.03;
      m.compose(new THREE.Vector3(cell.x, cell.y, z), q, new THREE.Vector3(s, s, 1 - melt * 0.25));
      walls.current!.setMatrixAt(i, m);
      c.copy(gold).lerp(pale, Math.min(1, melt * 0.9 + cell.seed * 0.25)).lerp(deep, Math.max(0, 0.45 - cell.edge) * 0.5);
      walls.current!.setColorAt(i, c);

      // Honey sits at a different level in every cell; a few cells near the rim are empty.
      const level = cell.edge > 0.86 && cell.seed > 0.45 ? -DEPTH * 2 : -(0.3 + cell.seed * 0.5) + z;
      m.compose(new THREE.Vector3(cell.x, cell.y, level), q, new THREE.Vector3(1, 1, 1));
      honey.current!.setMatrixAt(i, m);
      c.copy(deep).lerp(gold, cell.seed * 0.35 + melt * 0.2);
      honey.current!.setColorAt(i, c);
    });
    for (const im of [walls.current!, honey.current!]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    return () => {
      Object.values(geo).forEach((g) => g.dispose());
      Object.values(mats).forEach((mm) => mm.dispose());
    };
  }, [cells, geo, mats]);

  useFrame((state) => {
    const g = group.current;
    if (!g) return;
    const t = state.clock.elapsedTime;
    start.current ??= t;
    const k = Math.min(1, (t - start.current) / 1.6);
    const e = 1 - Math.pow(2, -10 * k);
    g.scale.setScalar(0.86 + 0.14 * e);
    g.rotation.y += (-0.5 + Math.sin(t * 0.22) * 0.1 + state.pointer.x * 0.22 - g.rotation.y) * 0.05;
    g.rotation.x += (0.12 + Math.cos(t * 0.18) * 0.04 - state.pointer.y * 0.14 - g.rotation.x) * 0.05;
    g.position.y = Math.sin(t * 0.5) * 0.06;
  });

  return (
    <group ref={group} rotation={[0.12, -0.5, 0.3]}>
      <instancedMesh ref={walls} args={[geo.wall, mats.wall, cells.length]} frustumCulled={false} />
      <instancedMesh ref={honey} args={[geo.honey, mats.honey, cells.length]} frustumCulled={false} />
      {/* The back of the comb, so no light shows through empty cells. */}
      <mesh position={[0, 0, -DEPTH - 0.02]}>
        <circleGeometry args={[6.2, 40]} />
        <meshStandardMaterial color="#9a4a06" roughness={0.6} />
      </mesh>
    </group>
  );
}

export default function HoneyChunk({ active, onReady }: { active: boolean; onReady: () => void }) {
  return (
    <Canvas
      dpr={[1, 1.8]}
      frameloop={active ? "always" : "never"}
      camera={{ position: [0, 0, 28], fov: 32 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.0;
        onReady();
      }}
    >
      <Studio />
      <directionalLight position={[-5, 8, 9]} intensity={1.7} color="#fff1d0" />
      <directionalLight position={[7, -3, 5]} intensity={0.7} color="#ff9d2e" />
      <Chunk />
    </Canvas>
  );
}
