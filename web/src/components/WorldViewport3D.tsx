import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { EarthLocation, PackRunResult, WorldSceneId } from "../types";

interface WorldViewport3DProps {
  sceneId: WorldSceneId;
  locations: EarthLocation[];
  selectedLocation: EarthLocation | null;
  onSelectLocation: (locId: string) => void;
  timeProgress: number; // 0..1 normalized time-warp scrubber
  isPlaying: boolean;
  activeResult: PackRunResult | null;
  secondaryResult?: PackRunResult | null;
  underfillEnabled?: boolean;
  aoaDeg?: number;
}

function latLonToVec3(lat: number, lon: number, radius: number): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

function createProceduralEarthTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;

  // Deep ocean gradient
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "#12263a");
  grad.addColorStop(0.5, "#0a1d30");
  grad.addColorStop(1, "#12263a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  // Subtle lat/lon scientific graticule
  ctx.strokeStyle = "rgba(79, 209, 224, 0.12)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= 1024; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }
  for (let y = 0; y <= 512; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(1024, y);
    ctx.stroke();
  }

  // Stylized accurate continental silhouettes (rough polygons for clean procedural offline Earth)
  const continents: Array<[string, Array<[number, number]>]> = [
    // Africa
    ["#5a4a2c", [[492, 165], [565, 168], [608, 220], [595, 295], [562, 370], [532, 372], [510, 295], [472, 245], [470, 195]]],
    // Europe
    ["#3e5438", [[480, 155], [520, 100], [600, 92], [610, 150], [555, 160], [500, 160]]],
    // Asia
    ["#4b5335", [[600, 90], [820, 92], [875, 155], [810, 240], [740, 250], [690, 225], [615, 195], [595, 150]]],
    // North America
    ["#42563a", [[145, 88], [305, 85], [340, 145], [295, 205], [245, 228], [185, 185], [140, 130]]],
    // South America
    ["#355939", [[285, 245], [358, 270], [375, 330], [335, 425], [305, 420], [292, 330], [272, 275]]],
    // Australia
    ["#735230", [[805, 315], [895, 312], [908, 375], [840, 385], [798, 355]]],
    // Antarctica
    ["#c8d6df", [[0, 478], [1024, 478], [1024, 512], [0, 512]]],
  ];

  for (const [color, pts] of continents) {
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(212, 138, 40, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Subtle Sahara/Arabia arid tint
  const arid = ctx.createRadialGradient(545, 205, 10, 565, 205, 95);
  arid.addColorStop(0, "rgba(212, 138, 40, 0.45)");
  arid.addColorStop(1, "rgba(212, 138, 40, 0)");
  ctx.fillStyle = arid;
  ctx.fillRect(450, 140, 250, 120);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createAgentAvatar(colorHex: string, x: number, z: number): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.4, metalness: 0.25 });
  const headMat = new THREE.MeshStandardMaterial({ color: "#f9f0e0", roughness: 0.5 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.42, 6, 12), bodyMat);
  body.position.y = 0.46;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 14), headMat);
  head.position.y = 0.92;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.22, 0.27, 24),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  g.add(body, head, ring);
  g.position.set(x, 0, z);
  return g;
}

export const WorldViewport3D: React.FC<WorldViewport3DProps> = ({
  sceneId,
  locations,
  selectedLocation,
  onSelectLocation,
  timeProgress,
  isPlaying,
  activeResult,
  underfillEnabled = false,
  aoaDeg = 5.5,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({
    timeProgress,
    isPlaying,
    activeResult,
    selectedLocation,
    underfillEnabled,
    aoaDeg,
  });
  stateRef.current = { timeProgress, isPlaying, activeResult, selectedLocation, underfillEnabled, aoaDeg };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    el.innerHTML = "";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(46, el.clientWidth / el.clientHeight, 0.1, 200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxDistance = 32;
    controls.minDistance = 2.0;

    // Studio + Warm Ymir Lighting
    scene.add(new THREE.AmbientLight(0xf9f0e0, 0.65));
    const sun = new THREE.DirectionalLight(0xffe8c2, 2.2);
    sun.position.set(8, 12, 9);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x4fd1e0, 0.9);
    rim.position.set(-9, 5, -7);
    scene.add(rim);

    // Subtle cosmic starfield / lab grid backdrop
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(700 * 3);
    for (let i = 0; i < 700; i++) {
      const r = 35 + Math.random() * 45;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      starPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      starPos[i * 3 + 1] = r * Math.cos(ph);
      starPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xf9f0e0, size: 0.14, transparent: true, opacity: 0.5 })));

    // Dynamic animated handles
    let onTick: (t: number, dt: number) => void = () => {};
    const clickableMeshes: Array<{ mesh: THREE.Object3D; locId: string }> = [];

    if (sceneId === "earth") {
      camera.position.set(0, 2.4, 7.6);
      const earthGroup = new THREE.Group();
      scene.add(earthGroup);

      const earthTex = createProceduralEarthTexture();
      const earthMesh = new THREE.Mesh(
        new THREE.SphereGeometry(2.5, 64, 48),
        new THREE.MeshStandardMaterial({ map: earthTex, roughness: 0.68, metalness: 0.1 })
      );
      earthGroup.add(earthMesh);

      // Atmosphere glow halo
      const atmo = new THREE.Mesh(
        new THREE.SphereGeometry(2.64, 48, 36),
        new THREE.MeshBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.14, side: THREE.BackSide })
      );
      earthGroup.add(atmo);

      // Clickable glowing Earth city pins
      locations.forEach((loc) => {
        const isSel = selectedLocation?.location_id === loc.location_id;
        const pos = latLonToVec3(loc.latitude, loc.longitude, 2.54);
        const pin = new THREE.Mesh(
          new THREE.SphereGeometry(isSel ? 0.1 : 0.065, 16, 16),
          new THREE.MeshBasicMaterial({ color: isSel ? 0x4fd1e0 : 0xd48a28 })
        );
        pin.position.copy(pos);
        earthGroup.add(pin);
        clickableMeshes.push({ mesh: pin, locId: loc.location_id });

        // Vertical telemetry beacon spike
        const spikeGeo = new THREE.CylinderGeometry(0.012, 0.012, isSel ? 0.45 : 0.24, 8);
        const spike = new THREE.Mesh(spikeGeo, new THREE.MeshBasicMaterial({ color: isSel ? 0x4fd1e0 : 0xc75b17 }));
        spike.position.copy(pos.clone().normalize().multiplyScalar(2.52 + (isSel ? 0.22 : 0.12)));
        spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pos.clone().normalize());
        earthGroup.add(spike);
      });

      // Live Orbiting LEO Sun-Synchronous Satellite (YmirSat-EO1, ~97.6 deg inclination!)
      const orbitRadius = 3.25;
      const orbitCurvePts: THREE.Vector3[] = [];
      const incl = (97.6 * Math.PI) / 180;
      for (let i = 0; i <= 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        orbitCurvePts.push(
          new THREE.Vector3(
            orbitRadius * Math.cos(a),
            orbitRadius * Math.sin(a) * Math.sin(incl),
            orbitRadius * Math.sin(a) * Math.cos(incl)
          )
        );
      }
      const orbitLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(orbitCurvePts),
        new THREE.LineBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.55 })
      );
      scene.add(orbitLine);

      // 3D Satellite Bus + GaAs Solar Wings
      const satGroup = new THREE.Group();
      const satBody = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.18, 0.22),
        new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.8, roughness: 0.25 })
      );
      const wingMat = new THREE.MeshStandardMaterial({ color: 0x1e40af, emissive: 0x0c2461, metalness: 0.5, roughness: 0.3 });
      const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.02, 0.18), wingMat);
      wingL.position.x = -0.38;
      const wingR = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.02, 0.18), wingMat);
      wingR.position.x = 0.38;
      satGroup.add(satBody, wingL, wingR);
      scene.add(satGroup);

      onTick = (t) => {
        earthGroup.rotation.y = t * 0.08;
        const a = t * 0.65 + stateRef.current.timeProgress * Math.PI * 4;
        satGroup.position.set(
          orbitRadius * Math.cos(a),
          orbitRadius * Math.sin(a) * Math.sin(incl),
          orbitRadius * Math.sin(a) * Math.cos(incl)
        );
        satGroup.lookAt(0, 0, 0);
      };
    } else if (sceneId === "microgrid") {
      camera.position.set(7.5, 5.2, 8.5);
      // Terrain slab + scientific grid
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(18, 18),
        new THREE.MeshStandardMaterial({ color: 0x22160d, roughness: 0.92 })
      );
      ground.rotation.x = -Math.PI / 2;
      scene.add(ground);
      scene.add(new THREE.GridHelper(18, 18, 0xd48a28, 0x3b2416));

      // Tilted Solar PV Arrays
      const pvMat = new THREE.MeshStandardMaterial({ color: 0x16325b, metalness: 0.65, roughness: 0.22, emissive: 0x071936 });
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          const panel = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.07, 1.1), pvMat);
          panel.position.set(-4.0 + col * 2.0, 0.75, -2.5 + row * 2.1);
          panel.rotation.x = 0.32;
          scene.add(panel);
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.75), new THREE.MeshStandardMaterial({ color: 0x888888 }));
          leg.position.set(-4.0 + col * 2.0, 0.37, -2.5 + row * 2.1);
          scene.add(leg);
        }
      }

      // Battery Energy Storage Container (dynamically glows with temperature/SOH ageing!)
      const battMat = new THREE.MeshStandardMaterial({ color: 0x2c3e50, emissive: 0x10b981, emissiveIntensity: 0.35, roughness: 0.35, metalness: 0.5 });
      const battBox = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.5, 1.4), battMat);
      battBox.position.set(2.4, 0.75, -1.8);
      scene.add(battBox);

      // Inverter Cabinet & Commercial Clinic Facility Building
      const invBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 1.2, 0.7),
        new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.5, roughness: 0.3 })
      );
      invBox.position.set(0.3, 0.6, 1.2);
      scene.add(invBox);

      const building = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 2.0, 2.6),
        new THREE.MeshStandardMaterial({ color: 0x3b2c22, roughness: 0.75 })
      );
      building.position.set(3.4, 1.0, 2.2);
      scene.add(building);

      // Backup Diesel Generator
      const genMat = new THREE.MeshStandardMaterial({ color: 0xc75b17, emissive: 0x000000, roughness: 0.5 });
      const gen = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.9, 0.9), genMat);
      gen.position.set(-2.5, 0.45, 2.8);
      scene.add(gen);

      // Animated Power Flow Pulses along conduits
      const pulseSpheres: THREE.Mesh[] = [];
      for (let i = 0; i < 12; i++) {
        const sp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 12), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(sp);
        pulseSpheres.push(sp);
      }

      // 3D Specialist AI Agents stationed in the facility
      const a1 = createAgentAvatar("#D48A28", 1.1, 0.1);
      const a2 = createAgentAvatar("#4FD1E0", 2.0, 0.6);
      const a3 = createAgentAvatar("#34D399", -0.8, 2.0);
      scene.add(a1, a2, a3);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        // Shift battery thermal/ageing glow from emerald -> amber -> burnt red with Time-Warp!
        const rCol = Math.min(1, tp * 1.6);
        const gCol = Math.max(0.15, 0.85 - tp * 0.75);
        battMat.emissive.setRGB(rCol, gCol, 0.15);
        battMat.emissiveIntensity = 0.25 + 0.35 * Math.sin(t * 3.0) * 0.5 + tp * 0.4;

        // Diesel backup activates visually around cloudy blackout window (tp ~ 0.45..0.58)
        const dieselOn = tp > 0.42 && tp < 0.60;
        genMat.emissive.setHex(dieselOn ? 0xff4500 : 0x000000);
        genMat.emissiveIntensity = dieselOn ? 0.5 + 0.3 * Math.sin(t * 14) : 0;

        pulseSpheres.forEach((sp, idx) => {
          const p = (t * 0.55 + idx / 12) % 1;
          sp.position.set(-2.0 + p * 5.2, 0.15, -1.0 + p * 3.0);
        });
        a1.position.y = Math.sin(t * 2.2) * 0.03;
        a2.position.y = Math.sin(t * 2.5 + 1) * 0.03;
      };
    } else if (sceneId === "ev_lab") {
      camera.position.set(5.4, 2.8, 6.2);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(22, 22),
        new THREE.MeshStandardMaterial({ color: 0x19120d, roughness: 0.75, metalness: 0.2 })
      );
      floor.rotation.x = -Math.PI / 2;
      scene.add(floor);
      scene.add(new THREE.GridHelper(22, 22, 0x4fd1e0, 0x2c1f16));

      const ev = new THREE.Group();
      scene.add(ev);

      // Structural Skateboard Battery Pack (color shifts with Time-Warp 0..10 yr ageing!)
      const packMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, emissive: 0x10b981, emissiveIntensity: 0.45, metalness: 0.5, roughness: 0.25 });
      const pack = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.24, 1.55), packMat);
      pack.position.y = 0.46;
      ev.add(pack);

      // Front & Rear Electric Drive Motors
      const motorMat = new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.8, roughness: 0.2 });
      const mFront = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.9, 20), motorMat);
      mFront.rotation.x = Math.PI / 2;
      mFront.position.set(1.5, 0.52, 0);
      const mRear = mFront.clone();
      mRear.position.set(-1.5, 0.52, 0);
      ev.add(mFront, mRear);

      // Sculpted Translucent Aerodynamic EV Body Shell
      const shellMat = new THREE.MeshPhysicalMaterial({
        color: 0xf9f0e0,
        transparent: true,
        opacity: 0.26,
        roughness: 0.15,
        metalness: 0.35,
      });
      const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.55, 1.85), shellMat);
      lowerBody.position.y = 0.82;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.56, 1.55), shellMat);
      cabin.position.set(-0.15, 1.32, 0);
      ev.add(lowerBody, cabin);

      // 4 Spinning Wheels
      const wheels: THREE.Mesh[] = [];
      const wMat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.8 });
      const wCoords: Array<[number, number]> = [[1.45, 0.96], [1.45, -0.96], [-1.45, 0.96], [-1.45, -0.96]];
      wCoords.forEach(([wx, wz]) => {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.26, 20), wMat);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(wx, 0.38, wz);
        ev.add(wheel);
        wheels.push(wheel);
      });

      // Live Aerodynamic Streamlines flowing over EV canopy!
      const flowDots: THREE.Mesh[] = [];
      for (let i = 0; i < 36; i++) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(dot);
        flowDots.push(dot);
      }
      scene.add(createAgentAvatar("#4FD1E0", 2.8, 2.3), createAgentAvatar("#D48A28", -2.6, 2.2));

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        wheels.forEach((w) => (w.rotation.z -= 0.14));
        packMat.emissive.setRGB(0.15 + tp * 0.8, 0.85 - tp * 0.55, 0.35 - tp * 0.25);
        flowDots.forEach((dot, i) => {
          const lane = (i % 6) - 2.5;
          const phase = ((t * 1.4 + i * 0.19) % 1);
          const x = 4.2 - phase * 8.4;
          const arch = Math.exp(-0.22 * (x * x)) * 1.35;
          dot.position.set(x, 0.55 + arch + Math.abs(lane) * 0.08, lane * 0.36);
        });
      };
    } else if (sceneId === "euv_foundry") {
      camera.position.set(5.5, 4.2, 6.4);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(16, 16),
        new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.4, metalness: 0.5 })
      );
      floor.rotation.x = -Math.PI / 2;
      scene.add(floor);
      scene.add(new THREE.GridHelper(16, 16, 0x4fd1e0, 0x1f2937));

      // EUV Vacuum Scanner Gantry
      const gantry = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 3.6, 2.6),
        new THREE.MeshPhysicalMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.16, roughness: 0.2, metalness: 0.6 })
      );
      gantry.position.set(0, 1.85, 0);
      scene.add(gantry);

      // Tin-Plasma 13.5 nm Source Sphere
      const plasma = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 24, 24),
        new THREE.MeshBasicMaterial({ color: 0x4fd1e0 })
      );
      plasma.position.set(-1.3, 2.9, 0);
      scene.add(plasma);

      // Mo/Si Multilayer Bragg Mirrors + 13.5nm EUV Laser Optical Train
      const mirrorPositions = [
        new THREE.Vector3(-1.3, 2.9, 0),
        new THREE.Vector3(0.9, 3.1, 0),
        new THREE.Vector3(-0.7, 2.1, 0),
        new THREE.Vector3(0.0, 0.42, 0),
      ];
      mirrorPositions.slice(1, 3).forEach((p, idx) => {
        const mir = new THREE.Mesh(
          new THREE.CylinderGeometry(0.42, 0.42, 0.08, 28),
          new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.95, roughness: 0.08 })
        );
        mir.position.copy(p);
        mir.rotation.z = idx === 0 ? -0.65 : 0.55;
        scene.add(mir);
      });
      const beamLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(mirrorPositions),
        new THREE.LineBasicMaterial({ color: 0x4fd1e0 })
      );
      scene.add(beamLine);

      // Spinning 300mm Silicon Wafer Stage + Photons
      const waferStage = new THREE.Group();
      waferStage.position.set(0, 0.35, 0);
      const wafer = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.15, 0.06, 48),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.9, roughness: 0.15, emissive: 0x0f172a })
      );
      waferStage.add(wafer);
      // Die pattern dots on wafer
      for (let r = -3; r <= 3; r++) {
        for (let c = -3; c <= 3; c++) {
          if (r * r + c * c <= 10) {
            const die = new THREE.Mesh(
              new THREE.BoxGeometry(0.22, 0.02, 0.22),
              new THREE.MeshBasicMaterial({ color: (r + c) % 5 === 0 ? 0xf87171 : 0x34d399 })
            );
            die.position.set(r * 0.28, 0.04, c * 0.28);
            waferStage.add(die);
          }
        }
      }
      scene.add(waferStage);
      scene.add(createAgentAvatar("#C75B17", 2.9, 1.8), createAgentAvatar("#60A5FA", -2.9, 1.7));

      onTick = (t) => {
        plasma.scale.setScalar(1.0 + 0.22 * Math.sin(t * 18));
        waferStage.rotation.y = t * 0.45;
      };
    } else if (sceneId === "device_qual") {
      camera.position.set(4.8, 3.2, 5.4);
      const pad = new THREE.Mesh(
        new THREE.CylinderGeometry(3.2, 3.2, 0.12, 48),
        new THREE.MeshStandardMaterial({ color: 0x261a12, roughness: 0.8 })
      );
      pad.position.y = -1.3;
      scene.add(pad);

      // Exploded Phone-Class Hardware Stackup
      const phone = new THREE.Group();
      scene.add(phone);
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.12, 3.4),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.25 })
      );
      const pcb = new THREE.Mesh(
        new THREE.BoxGeometry(1.55, 0.08, 2.9),
        new THREE.MeshStandardMaterial({ color: 0x166534, roughness: 0.5 })
      );
      pcb.position.y = 0.42;
      const battery = new THREE.Mesh(
        new THREE.BoxGeometry(1.15, 0.14, 1.65),
        new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.35 })
      );
      battery.position.set(0, 0.72, 0.45);
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(1.78, 0.05, 3.38),
        new THREE.MeshPhysicalMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.25, roughness: 0.1 })
      );
      glass.position.y = 1.15;

      // Corner BGA SoC Package + Glowing Stress/Thermal Hotspot!
      const bga = new THREE.Mesh(
        new THREE.BoxGeometry(0.65, 0.1, 0.65),
        new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.4 })
      );
      bga.position.set(-0.32, 0.52, -0.82);

      const hotspotMat = new THREE.MeshBasicMaterial({ color: 0xff3b00, transparent: true, opacity: 0.85 });
      const hotspot = new THREE.Mesh(new THREE.SphereGeometry(0.18, 20, 20), hotspotMat);
      hotspot.position.set(-0.62, 0.48, -1.12);

      const underfillRing = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 0.06, 0.75),
        new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.65 })
      );
      underfillRing.position.set(-0.32, 0.47, -0.82);
      phone.add(frame, pcb, battery, glass, bga, hotspot, underfillRing);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        const uf = stateRef.current.underfillEnabled;
        underfillRing.visible = Boolean(uf);
        // Slow-motion JESD22-B111 shock oscillation + ageing glow
        phone.position.y = Math.abs(Math.sin(t * 2.2)) * 0.55 - 0.15;
        phone.rotation.z = Math.sin(t * 2.2) * 0.12;
        hotspotMat.color.setHex(uf ? 0x34d399 : 0xff3b00);
        hotspot.scale.setScalar((uf ? 0.55 : 1.0 + tp * 0.6) + 0.18 * Math.sin(t * 9));
      };
    } else if (sceneId === "quantum_atoms") {
      camera.position.set(0, 3.2, 8.2);
      // 1. Left side: 3D Lennard-Jones Velocity-Verlet Atom Box
      const boxWire = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(3.2, 3.2, 3.2)),
        new THREE.LineBasicMaterial({ color: 0xd48a28, transparent: true, opacity: 0.5 })
      );
      boxWire.position.x = -2.3;
      scene.add(boxWire);

      const atoms: THREE.Mesh[] = [];
      const atomMat = new THREE.MeshStandardMaterial({ color: 0x4fd1e0, emissive: 0x0e7490, roughness: 0.25, metalness: 0.4 });
      for (let i = 0; i < 25; i++) {
        const a = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 16), atomMat);
        scene.add(a);
        atoms.push(a);
      }

      // 2. Right side: 3D Bloch Sphere Transmon Qubit + Wavefunction Probability Ring
      const blochGroup = new THREE.Group();
      blochGroup.position.x = 2.3;
      const blochWire = new THREE.Mesh(
        new THREE.SphereGeometry(1.5, 24, 18),
        new THREE.MeshBasicMaterial({ color: 0xc084fc, wireframe: true, transparent: true, opacity: 0.28 })
      );
      const stateArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0.6, 0).normalize(), new THREE.Vector3(0, 0, 0), 1.45, 0x4fd1e0, 0.25, 0.15);
      blochGroup.add(blochWire, stateArrow);
      scene.add(blochGroup);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        const frames = (stateRef.current.activeResult?.series?.md_frames as number[][][] | undefined) || null;
        if (frames && frames.length > 0) {
          const fIdx = Math.floor((t * 8) % frames.length);
          const frame = frames[fIdx];
          const boxL = Number(stateRef.current.activeResult?.series?.box_L || 8.25);
          atoms.forEach((atom, i) => {
            const p = frame[i % frame.length];
            atom.position.set(
              -2.3 + ((p[0] / boxL) - 0.5) * 2.9,
              ((p[1] / boxL) - 0.5) * 2.9,
              Math.sin(t * 2 + i) * 0.9
            );
          });
        } else {
          atoms.forEach((atom, i) => {
            atom.position.set(
              -2.3 + Math.sin(t * 1.6 + i * 1.1) * 1.2,
              Math.cos(t * 1.9 + i * 0.7) * 1.2,
              Math.sin(t * 1.3 + i * 2.1) * 1.2
            );
          });
        }
        // Bloch vector Larmor precession + real T2 coherence decay with Time-Warp!
        const decay = Math.exp(-tp * 2.5);
        const dir = new THREE.Vector3(Math.cos(t * 3.5) * decay, 1.0 - 0.7 * decay, Math.sin(t * 3.5) * decay).normalize();
        stateArrow.setDirection(dir);
        stateArrow.setLength(0.45 + 1.0 * decay, 0.22, 0.12);
      };
    } else if (sceneId === "wind_tunnel") {
      camera.position.set(0.5, 2.2, 6.8);
      // 3D Cambered Wing + Live Deflected Streamlines + FDTD EM Slab
      const wing = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 0.16, 3.4),
        new THREE.MeshStandardMaterial({ color: 0xf9f0e0, metalness: 0.65, roughness: 0.25 })
      );
      scene.add(wing);

      const streamDots: THREE.Mesh[] = [];
      for (let i = 0; i < 45; i++) {
        const d = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(d);
        streamDots.push(d);
      }

      // FDTD EM Wave ribbon floating beneath wing
      const emPts = Array.from({ length: 60 }, (_, i) => new THREE.Vector3(-3 + i * 0.1, -1.7, 0));
      const emGeo = new THREE.BufferGeometry().setFromPoints(emPts);
      const emLine = new THREE.Line(emGeo, new THREE.LineBasicMaterial({ color: 0xd48a28 }));
      scene.add(emLine);

      onTick = (t) => {
        const aoaRad = ((stateRef.current.aoaDeg || 5.5) * Math.PI) / 180;
        wing.rotation.z = aoaRad;
        streamDots.forEach((d, i) => {
          const row = (i % 9) - 4;
          const p = ((t * 1.25 + i * 0.13) % 1);
          const x = -3.8 + p * 7.6;
          const deflect = Math.exp(-0.3 * x * x) * (row >= 0 ? 0.45 : -0.3) - Math.max(0, x) * Math.sin(aoaRad) * 0.35;
          d.position.set(x, row * 0.38 + deflect, ((i % 5) - 2) * 0.65);
        });
        const posAttr = emGeo.getAttribute("position") as THREE.BufferAttribute;
        for (let i = 0; i < 60; i++) {
          const x = -3 + i * 0.1;
          const amp = x > 0.5 ? 0.22 : 0.42;
          posAttr.setY(i, -1.7 + Math.sin(x * 4.5 - t * 6.0) * amp);
        }
        posAttr.needsUpdate = true;
      };
    } else {
      // bio_health: Glass Bioreactor with PETase Enzymes + Hodgkin-Huxley Pulsing Axon
      camera.position.set(0, 2.5, 7.6);
      const vessel = new THREE.Mesh(
        new THREE.CylinderGeometry(1.4, 1.4, 3.0, 32),
        new THREE.MeshPhysicalMaterial({ color: 0x34d399, transparent: true, opacity: 0.18, roughness: 0.1 })
      );
      vessel.position.x = -2.0;
      scene.add(vessel);

      const bioSpheres: THREE.Mesh[] = [];
      for (let i = 0; i < 28; i++) {
        const s = new THREE.Mesh(
          new THREE.SphereGeometry(i < 8 ? 0.16 : 0.09, 14, 14),
          new THREE.MeshStandardMaterial({ color: i < 8 ? 0x34d399 : 0xd48a28, emissive: i < 8 ? 0x065f46 : 0x7c2d12 })
        );
        scene.add(s);
        bioSpheres.push(s);
      }

      // 3D Neuronal Axon Tube with Action Potential Spike Pulse
      const axon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.16, 0.16, 4.2, 20),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4 })
      );
      axon.rotation.z = Math.PI / 2;
      axon.position.set(2.2, 0.2, 0);
      const spikePulse = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 20, 20),
        new THREE.MeshBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.8 })
      );
      scene.add(axon, spikePulse);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        bioSpheres.forEach((s, i) => {
          const ang = t * (0.8 + (i % 4) * 0.2) + i;
          const rad = 0.35 + (i % 5) * 0.18;
          s.position.set(-2.0 + Math.cos(ang) * rad, Math.sin(t + i) * 1.1, Math.sin(ang) * rad);
          if (i >= 8) {
            (s.material as THREE.MeshStandardMaterial).color.setHex(tp > (i - 8) / 20 ? 0x4fd1e0 : 0xd48a28);
          }
        });
        spikePulse.position.set(0.1 + ((t * 1.8) % 4.2), 0.2, 0);
      };
    }

    // WASD Free-Flight Controls
    const keys = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "SELECT") return;
      keys.add(e.key.toLowerCase());
    };
    const onKeyUp = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    // Click Raycaster for Earth City Pins
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const onClick = (e: MouseEvent) => {
      if (clickableMeshes.length === 0) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes.map((c) => c.mesh));
      if (hits.length > 0) {
        const found = clickableMeshes.find((c) => c.mesh === hits[0].object);
        if (found) onSelectLocation(found.locId);
      }
    };
    renderer.domElement.addEventListener("click", onClick);

    const onResize = () => {
      if (!el) return;
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", onResize);

    let rafId = 0;
    const clock = new THREE.Clock();
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;

      // WASD Camera Fly
      const moveSpeed = 5.0 * dt;
      if (keys.size > 0) {
        camera.getWorldDirection(forward);
        right.crossVectors(forward, camera.up).normalize();
        if (keys.has("w")) {
          camera.position.addScaledVector(forward, moveSpeed);
          controls.target.addScaledVector(forward, moveSpeed);
        }
        if (keys.has("s")) {
          camera.position.addScaledVector(forward, -moveSpeed);
          controls.target.addScaledVector(forward, -moveSpeed);
        }
        if (keys.has("a")) {
          camera.position.addScaledVector(right, -moveSpeed);
          controls.target.addScaledVector(right, -moveSpeed);
        }
        if (keys.has("d")) {
          camera.position.addScaledVector(right, moveSpeed);
          controls.target.addScaledVector(right, moveSpeed);
        }
      }

      onTick(t, dt);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("click", onClick);
      controls.dispose();
      renderer.dispose();
    };
  }, [sceneId, locations, selectedLocation?.location_id]);

  return <div ref={containerRef} className="viewport-layer" />;
};
