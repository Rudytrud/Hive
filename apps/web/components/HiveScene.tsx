"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export interface SceneToken {
  mint: string;
  symbol: string;
  name: string;
}

/**
 * One continuous scene for the whole homepage: a field of pale wax cells with a honey-filled
 * $HIVE cell at the centre. `stage` (0..6, fractional) comes from scroll and decides both
 * where the camera is and what the comb is doing, so the six steps of the flywheel are
 * acted out by the object itself instead of drawn as a diagram.
 */
const RADIUS = 7;
const GAP = 0.075;
const SQ3 = Math.sqrt(3);
const TARGETS = [1, 3, 5]; // ring-one slots that play the three selected tokens

const LACQUER = new THREE.Color("#e3bf78"); // wax
const GOLD = new THREE.Color("#e08a0c");
const HOT = new THREE.Color("#f5a516");
const EMBER = new THREE.Color("#b5350a");

interface Cell {
  x: number;
  z: number;
  r: number;
  ring: number;
  seed: number;
  slot: number; // 0 centre, 1..6 ring one clockwise, -1 otherwise
}

function buildCells(): Cell[] {
  const ringOne: Array<[number, number]> = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
  const cells: Cell[] = [];
  for (let q = -RADIUS; q <= RADIUS; q++) {
    for (let r = Math.max(-RADIUS, -q - RADIUS); r <= Math.min(RADIUS, -q + RADIUS); r++) {
      const x = SQ3 * (q + r / 2);
      const z = 1.5 * r;
      const ring = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      const slot = ring === 0 ? 0 : ring === 1 ? ringOne.findIndex(([a, b]) => a === q && b === r) + 1 : -1;
      const s = Math.sin(q * 127.1 + r * 311.7) * 43758.5453;
      cells.push({ x, z, r: Math.hypot(x, z), ring, seed: s - Math.floor(s), slot });
    }
  }
  return cells;
}

/** [camera position, look-at] for each stage. Desktop framing; phones pull back. */
const SHOTS: Array<[THREE.Vector3, THREE.Vector3]> = [
  [new THREE.Vector3(0.8, 3.3, 8.6), new THREE.Vector3(0, 0.35, 0)], // hero: low across the field
  [new THREE.Vector3(-6.5, 4.6, 7.2), new THREE.Vector3(0, 0, 0)], // trading
  [new THREE.Vector3(0, 10.5, 5.2), new THREE.Vector3(0, 0, 0)], // fees converge, from above
  [new THREE.Vector3(3.4, 2.9, 5.4), new THREE.Vector3(0, 0.9, 0)], // treasury: close on the gold cell
  [new THREE.Vector3(5.2, 5.4, 5.6), new THREE.Vector3(0, 0.6, 0)], // selection
  [new THREE.Vector3(-0.5, 6.4, 7.8), new THREE.Vector3(0, 0.6, 0)], // buybacks
  [new THREE.Vector3(0, 13, 9.5), new THREE.Vector3(0, -0.4, 0)], // burns: pull away
];

const smooth = (t: number) => t * t * (3 - 2 * t);
const tri = (stage: number, k: number) => Math.max(0, 1 - Math.abs(stage - k));
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function hexPrism() {
  const shape = new THREE.Shape(
    Array.from({ length: 6 }, (_, k) => {
      const a = (Math.PI / 180) * (60 * k - 90);
      const rad = 1 - GAP - 0.045;
      return new THREE.Vector2(rad * Math.cos(a), rad * Math.sin(a));
    }),
  );
  const g = new THREE.ExtrudeGeometry(shape, { depth: 5, bevelEnabled: true, bevelThickness: 0.045, bevelSize: 0.045, bevelSegments: 4 });
  g.rotateX(-Math.PI / 2); // extrude upward
  g.translate(0, -5.045, 0); // top face at y = 0
  return g;
}

function label(text: string, color: string) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${text.length > 6 ? 78 : 104}px "Geist", ui-sans-serif, system-ui, sans-serif`;
  ctx.fillText(text, 256, 262);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function Studio() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.55;
    scene.fog = new THREE.Fog("#f4eade", 10, 26);
    return () => {
      scene.environment = null;
      scene.fog = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

function Comb({ stageRef, tokens, onHover, onPick }: { stageRef: MutableRefObject<number>; tokens: SceneToken[]; onHover: (slot: number | null) => void; onPick: (slot: number) => void }) {
  const cells = useMemo(buildCells, []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const glow = useRef<THREE.PointLight>(null);
  const labels = useRef<Array<THREE.Mesh | null>>([]);
  const { camera, size, pointer } = useThree();

  const geometry = useMemo(hexPrism, []);
  const material = useMemo(() => new THREE.MeshPhysicalMaterial({ color: "#ffffff", metalness: 0, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.25, emissive: new THREE.Color("#8a4a00"), emissiveIntensity: 0.1 }), []);
  const plate = useMemo(() => new THREE.MeshStandardMaterial({ color: "#8f4a08", metalness: 0, roughness: 0.6 }), []);
  const faceGeo = useMemo(() => new THREE.PlaneGeometry(1.25, 1.25).rotateX(-Math.PI / 2), []);
  const textures = useMemo(() => [label("$HIVE", "#141414"), ...tokens.slice(0, 6).map((t) => label(`$${t.symbol}`.slice(0, 9), "#141414"))], [tokens]);

  const smoothed = useRef(0);
  const start = useRef<number | null>(null);
  const hit = useRef(new THREE.Vector3(99, 0, 99));
  const heights = useRef(new Float32Array(cells.length));
  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), c: new THREE.Color(), look: new THREE.Vector3(), pos: new THREE.Vector3(), ray: new THREE.Raycaster(), plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p: new THREE.Vector3() }), []);

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
      plate.dispose();
      faceGeo.dispose();
      textures.forEach((t) => t.dispose());
    },
    [geometry, material, plate, faceGeo, textures],
  );

  useFrame((state, dt) => {
    const im = mesh.current;
    if (!im) return;
    const t = state.clock.elapsedTime;
    start.current ??= t;
    const since = t - start.current;
    smoothed.current += (stageRef.current - smoothed.current) * Math.min(1, dt * 3.2);
    const stage = smoothed.current;

    // --- camera: interpolate between shots, with a little parallax from the pointer
    const i = Math.min(SHOTS.length - 2, Math.floor(stage));
    const f = smooth(clamp01(stage - i));
    const portrait = size.width / size.height < 0.9;
    tmp.pos.lerpVectors(SHOTS[i][0], SHOTS[i + 1][0], f);
    tmp.look.lerpVectors(SHOTS[i][1], SHOTS[i + 1][1], f);
    if (portrait) tmp.pos.multiplyScalar(1.55).setY(tmp.pos.y * 1.05);
    tmp.pos.x += pointer.x * 0.35;
    tmp.pos.y += pointer.y * 0.18;
    camera.position.lerp(tmp.pos, Math.min(1, dt * 4));
    camera.lookAt(tmp.look);
    // Shift the picture so the comb sits beside the text (desktop) or above it (phones).
    const cam = camera as THREE.PerspectiveCamera;
    if (portrait) cam.setViewOffset(size.width, size.height, 0, size.height * 0.17, size.width, size.height);
    else cam.setViewOffset(size.width, size.height, -size.width * 0.17, 0, size.width, size.height);

    // --- where the pointer meets the comb, for the local swell
    tmp.ray.setFromCamera(pointer, camera);
    if (tmp.ray.ray.intersectPlane(tmp.plane, tmp.p)) hit.current.lerp(tmp.p, 0.12);

    const w = [0, 1, 2, 3, 4, 5, 6].map((k) => tri(stage, k));
    const chosen = clamp01(stage - 3.35) * (1 - clamp01((stage - 5.55) * 2.5)); // gold from selection until the burn
    const burn = clamp01((stage - 5.45) * 1.8);

    for (let n = 0; n < cells.length; n++) {
      const c = cells[n];
      const enter = 1 - Math.pow(2, -10 * clamp01((since - c.r * 0.07) / 1.5));
      let h = 0.1 * Math.sin(c.r * 0.85 - t * 0.55) + 0.05 * Math.sin(c.x * 1.3 + t * 0.4) * Math.cos(c.z * 1.1 - t * 0.3);
      const dx = c.x - hit.current.x;
      const dz = c.z - hit.current.z;
      h += 0.3 * Math.exp(-(dx * dx + dz * dz) / 2.4);
      let gold = 0;
      let heat = 0;

      // 1 trading: cells across the field tick up and down
      const tick = Math.pow(Math.max(0, Math.sin(t * 2.6 + c.seed * 40)), 10);
      h += w[1] * 0.55 * tick;
      heat += w[1] * 0.5 * tick;
      // 2 creator fees: rings of light close in on the centre
      const ringWave = Math.pow(Math.max(0, Math.cos(c.r * 1.15 + t * 2.4)), 8);
      h += w[2] * 0.16 * ringWave;
      heat += w[2] * 0.9 * ringWave * Math.exp(-c.r * 0.12);
      // 3 treasury: the centre rises and holds the light
      if (c.slot === 0) h += 0.5 + w[3] * 1.5 + w[4] * 0.9 + w[5] * 0.7;
      else if (c.ring === 1) h += w[3] * 0.12;
      // 4 selection, 5 buybacks: three cells are lifted and turn to gold
      if (TARGETS.includes(c.slot)) {
        h += chosen * (0.75 + 0.5 * w[5]);
        gold = chosen;
        heat += w[5] * (0.5 + 0.5 * Math.sin(t * 3 + c.slot));
        // 6 burns: they drop through the floor, glowing
        h -= burn * 3.2;
      }
      if (c.slot === 0) {
        gold = 1;
        heat += w[3] * 0.5 + w[5] * 0.35;
        h -= burn * 0.9;
      }

      const y = (h + 0.0) * enter - (1 - enter) * 3.5;
      heights.current[n] = y;
      tmp.m.makeTranslation(c.x, y, c.z);
      im.setMatrixAt(n, tmp.m);

      tmp.c.copy(LACQUER).lerp(GOLD, gold);
      if (heat > 0) tmp.c.lerp(gold > 0.5 ? HOT : GOLD, clamp01(heat) * (gold > 0.5 ? 0.6 : 0.55));
      if (burn > 0 && (TARGETS.includes(c.slot) || c.slot === 0)) tmp.c.lerp(EMBER, burn * 0.8);
      im.setColorAt(n, tmp.c);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;

    // labels ride on their cells
    cells.forEach((c, n) => {
      if (c.slot < 0) return;
      const l = labels.current[c.slot];
      if (l) l.position.set(c.x, heights.current[n] + 0.012, c.z);
    });

    if (glow.current) {
      glow.current.intensity = 2 + w[3] * 14 + w[5] * 10 + burn * 22 + w[2] * 4;
      glow.current.color.copy(burn > 0.2 ? EMBER : GOLD);
      glow.current.position.set(0, 3.2 + w[3] * 1.2, 0.2);
    }
  });

  return (
    <group>
      <pointLight ref={glow} color="#f0a21f" intensity={6} distance={12} decay={1.6} />
      <mesh position={[0, -0.42, 0]} rotation={[-Math.PI / 2, 0, 0]} material={plate}>
        <circleGeometry args={[RADIUS * 2.1, 48]} />
      </mesh>
      <instancedMesh
        ref={mesh}
        args={[geometry, material, cells.length]}
        frustumCulled={false}
        onPointerMove={(e) => {
          const slot = e.instanceId !== undefined ? cells[e.instanceId].slot : -1;
          const has = slot > 0 && !!tokens[slot - 1];
          document.body.style.cursor = has ? "pointer" : "";
          onHover(slot >= 0 ? slot : null);
        }}
        onPointerOut={() => {
          document.body.style.cursor = "";
          onHover(null);
        }}
        onClick={(e) => {
          const slot = e.instanceId !== undefined ? cells[e.instanceId].slot : -1;
          if (slot >= 0) onPick(slot);
        }}
      />
      {textures.map((tex, slot) => (
        <mesh
          key={slot}
          ref={(m) => {
            labels.current[slot] = m;
          }}
          geometry={faceGeo}
          raycast={() => null}
        >
          <meshBasicMaterial map={tex} transparent toneMapped={false} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

export default function HiveScene({ stageRef, tokens, active, onHover, onPick, onReady }: { stageRef: MutableRefObject<number>; tokens: SceneToken[]; active: boolean; onHover: (slot: number | null) => void; onPick: (slot: number) => void; onReady: () => void }) {
  return (
    <Canvas
      dpr={[1, 1.6]}
      frameloop={active ? "always" : "never"}
      camera={{ position: [0.6, 4, 13], fov: 36, near: 0.1, far: 60 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.0;
        onReady();
      }}
    >
      <Studio />
      <directionalLight position={[-6, 9, 4]} intensity={1.6} color="#fff1d0" />
      <directionalLight position={[7, 3, -6]} intensity={0.9} color="#ffb347" />
      <Comb stageRef={stageRef} tokens={tokens} onHover={onHover} onPick={onPick} />
    </Canvas>
  );
}
