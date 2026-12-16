import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { closedExtrusion } from "./closedExtrusion";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LocateFixed, Scan } from "lucide-react";
import "./RoofViewport.css";

type Props = {
  polygon: number[][];
  centers: number[][];
  width: number;
  length: number;
  height: number;
  excluded: number[];
  onToggle: (index: number) => void;
};

// Visual treatment only. Module footprints and building height come from the layout.
function panelTexture(ghost: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 512;
  const paint = canvas.getContext("2d")!;
  if (ghost) {
    paint.strokeStyle = "#f5b85d";
    paint.lineWidth = 7;
    paint.setLineDash([18, 9]);
    paint.strokeRect(6, 6, 244, 500);
    paint.setLineDash([]);
    paint.beginPath();
    paint.moveTo(95, 256);
    paint.lineTo(161, 256);
    paint.moveTo(128, 223);
    paint.lineTo(128, 289);
    paint.stroke();
  } else {
    paint.fillStyle = "#d5eff3";
    paint.fillRect(0, 0, 256, 512);
    paint.fillStyle = "#54859b";
    paint.fillRect(5, 5, 246, 502);
    const blue = paint.createLinearGradient(0, 0, 184, 512);
    blue.addColorStop(0, "#285f83");
    blue.addColorStop(.46, "#103457");
    blue.addColorStop(1, "#172743");
    paint.fillStyle = blue;
    for (let z = 0; z < 12; z++) for (let x = 0; x < 6; x++) {
      const y = 7 + z * 41.5 + (z > 5 ? 2 : 0);
      paint.fillRect(7 + 40.5 * x, y, 39, 40);
    }
    paint.fillStyle = "#b4dfec";
    paint.fillRect(6, 255, 244, 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}

function mount(host: HTMLDivElement, toggle: (index: number) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.dataset.testid = "roof-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "Roof layout. Arrow keys select a module, Enter or Space toggles it.");
  host.prepend(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 10000);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = .4;
  controls.maxPolarAngle = Math.PI * .43;
  controls.enableDamping = false;
  const sun = new THREE.DirectionalLight(0xfff2de, 2);
  sun.position.set(-3, 7, 2);
  scene.add(sun, new THREE.HemisphereLight(0xeefaff, 0x586979, 1.55));

  const deck = new THREE.MeshLambertMaterial({ color: 0xb7b9b6 });
  const wall = new THREE.MeshLambertMaterial({ color: 0x60707c });
  const rim = new THREE.LineBasicMaterial({ color: 0xffecd3 });
  const moduleMap = panelTexture(false);
  const ghostMap = panelTexture(true);
  const moduleFace = new THREE.MeshBasicMaterial({ map: moduleMap });
  const ghostFace = new THREE.MeshBasicMaterial({ map: ghostMap, transparent: true, depthWrite: false });
  const contact = new THREE.MeshBasicMaterial({ color: 0x293540, transparent: true, opacity: .55, depthWrite: false });
  const glow = new THREE.MeshBasicMaterial({ color: 0xffb641, transparent: true, opacity: .7, depthWrite: false });
  const square = new THREE.PlaneGeometry().rotateX(-Math.PI / 2);
  const highlight = new THREE.Mesh(square, glow);
  highlight.visible = false;
  highlight.renderOrder = 3;
  scene.add(highlight);

  const hud = host.querySelector<HTMLElement>(".roof-view-hint")!;
  const compass = host.querySelector<HTMLElement>(".roof-view-compass")!;
  const bar = host.querySelector<HTMLElement>(".roof-view-scale")!;
  const ray = new THREE.Raycaster();
  const point = new THREE.Vector3();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const matrix = new THREE.Matrix4();
  let active: THREE.InstancedMesh, ghost: THREE.InstancedMesh, shadow: THREE.InstancedMesh;
  let building: THREE.Mesh, outline: THREE.LineLoop;
  let originX = 0, originZ = 0, span = 1, diagram = false, selected = -1;
  let slots: number[][] = [], width = 0, length = 0;
  let omitted = new Set<number>();
  let frame = 0, previous = "", previousPolygon = "", previousExclusions = "";

  function redraw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const px = Math.max(host.clientWidth, 1) * camera.zoom / (camera.right - camera.left);
      const base = 10 ** Math.floor(Math.log10(88 / px));
      const metres = [5, 2, 1].find(n => n * base * px <= 88)! * base;
      bar.style.width = metres * px + "px";
      bar.textContent = Number(metres.toPrecision(3)) + " m";
      compass.style.transform = "rotate(" + controls.getAzimuthalAngle() + "rad)";
      renderer.render(scene, camera);
    });
  }

  function inspect(index: number) {
    selected = index;
    highlight.visible = index >= 0;
    if (index >= 0) {
      const [x, z] = slots[index];
      highlight.scale.set(width, 1, length);
      highlight.position.set(x - originX, .07, z - originZ);
      hud.textContent = "Slot " + (index + 1) + (omitted.has(index) ? " · Restore" : " · Remove");
    } else {
      hud.textContent = "Drag to orbit · Scroll to zoom";
    }
    canvas.style.cursor = index >= 0 ? "pointer" : "grab";
    redraw();
  }

  function resize() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.setSize(w, h, false);
    camera.right = span * w / Math.min(w, h) * .64;
    camera.left = -camera.right;
    camera.top = span * h / Math.min(w, h) * .64;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    redraw();
  }

  function reset(top: boolean) {
    diagram = top;
    controls.target.set(0, 0, 0);
    camera.zoom = top ? 1 : 1.17;
    camera.position.set(top ? 0 : .48, 1, top ? .00001 : .68).multiplyScalar(span * 3);
    camera.updateProjectionMatrix();
    controls.update();
    inspect(-1);
  }

  function clearGeometry() {
    if (!building) return;
    scene.remove(building, outline, active, ghost, shadow);
    building.geometry.dispose();
    outline.geometry.dispose();
    for (const group of [active, ghost, shadow]) group.dispose();
  }

  function update(props: Props) {
    const polygonKey = JSON.stringify(props.polygon);
    const key = JSON.stringify([polygonKey, props.centers, props.width, props.length, props.height]);
    const exclusions = JSON.stringify(props.excluded);
    if (key === previous && exclusions === previousExclusions) return;
    previousExclusions = exclusions;
    if (key !== previous) {
      const sameRoof = polygonKey === previousPolygon;
      previousPolygon = polygonKey;
      previous = key;
      clearGeometry();
      ({ centers: slots, width, length } = props);
      const corners = props.polygon.map(([x, z]) => new THREE.Vector2(x, -z));
      const box = new THREE.Box2().setFromPoints(corners);
      const center = box.getCenter(new THREE.Vector2());
      originX = center.x;
      originZ = -center.y;
      span = Math.max(1, box.getSize(new THREE.Vector2()).length());
      controls.maxZoom = Math.max(8, span / 2);
      const footprint = corners.map(v => v.sub(center));
      const shell = closedExtrusion(new THREE.Shape(footprint), props.height);
      shell.rotateX(-Math.PI / 2).translate(0, -props.height, 0);
      building = new THREE.Mesh(shell, [deck, wall]);
      outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
        footprint.map(p => new THREE.Vector3(p.x, .01, -p.y))
      ), rim);
      active = new THREE.InstancedMesh(square, moduleFace, slots.length);
      ghost = new THREE.InstancedMesh(square, ghostFace, slots.length);
      shadow = new THREE.InstancedMesh(square, contact, slots.length);
      for (const group of [active, ghost, shadow]) group.frustumCulled = false;
      scene.add(building, outline, active, ghost, shadow);
      resize();
      if (!sameRoof) reset(diagram);
      else inspect(-1);
    }
    omitted = new Set(props.excluded);
    active.count = ghost.count = shadow.count = 0;
    slots.forEach(([x, z], i) => {
      const dx = x - originX, dz = z - originZ;
      matrix.makeScale(width, 1, length);
      if (omitted.has(i)) {
        ghost.setMatrixAt(ghost.count++, matrix.setPosition(dx, .05, dz));
      } else {
        active.setMatrixAt(active.count++, matrix.setPosition(dx, .05, dz));
        shadow.setMatrixAt(shadow.count++, matrix.setPosition(dx + .045, .015, dz - .04));
      }
    });
    for (const group of [active, ghost, shadow]) group.instanceMatrix.needsUpdate = true;
    inspect(selected);
  }

  // Intersect the common module plane once instead of testing every triangle.
  function pick(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    ray.setFromCamera(new THREE.Vector2(
      2 * (e.clientX - rect.left) / rect.width - 1,
      1 - 2 * (e.clientY - rect.top) / rect.height
    ), camera);
    plane.constant = -.05;
    if (!ray.ray.intersectPlane(plane, point)) return -1;
    const x = point.x + originX, z = point.z + originZ;
    return slots.findIndex(p => Math.abs(p[0] - x) <= width / 2 && Math.abs(p[1] - z) <= length / 2);
  }

  let press: { id: number; x: number; y: number } | null = null;
  function down(e: PointerEvent) {
    press = e.isPrimary && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  }
  function move(e: PointerEvent) {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press = null;
    if (e.buttons || e.pointerType === "touch") {
      if (selected >= 0) inspect(-1);
      return;
    }
    const hit = pick(e);
    if (hit !== selected) inspect(hit);
  }
  function up(e: PointerEvent) {
    const click = press && press.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 4;
    press = null;
    if (!click) return;
    const hit = pick(e);
    inspect(hit);
    if (hit >= 0) toggle(hit);
  }
  function leave() { inspect(-1); }
  function cancel() { press = null; leave(); }
  function keydown(e: KeyboardEvent) {
    if (!slots.length) return;
    if (["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(e.key)) {
      const delta = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
      inspect(selected < 0 ? 0 : (selected + delta + slots.length) % slots.length);
    } else if ((e.key === "Enter" || e.key === " ") && selected >= 0) {
      if (!e.repeat) toggle(selected);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  controls.addEventListener("change", redraw);
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointerleave", leave);
  canvas.addEventListener("pointercancel", cancel);
  canvas.addEventListener("keydown", keydown);
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  return { update, reset, dispose() {
    observer.disconnect();
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointerleave", leave);
    canvas.removeEventListener("pointercancel", cancel);
    canvas.removeEventListener("keydown", keydown);
    controls.removeEventListener("change", redraw);
    controls.dispose();
    cancelAnimationFrame(frame);
    clearGeometry();
    square.dispose();
    for (const item of [deck, wall, rim, moduleFace, ghostFace, contact, glow, moduleMap, ghostMap]) item.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }};
}

export function RoofViewport(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<ReturnType<typeof mount> | null>(null);
  const toggle = useRef(props.onToggle);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    try {
      viewer.current = mount(host.current!, index => toggle.current(index));
    } catch {
      setFailed(true);
    }
    return () => { viewer.current?.dispose(); viewer.current = null; };
  }, []);
  useEffect(() => { toggle.current = props.onToggle; }, [props.onToggle]);
  useEffect(() => {
    if (props.polygon.length >= 3) viewer.current?.update(props);
  }, [props.centers, props.excluded, props.width, props.length, props.height, props.polygon]);

  return (
    <div className="roof-view" ref={host} data-testid="roof-viewport">
      {failed ? <p role="alert">WebGL is unavailable. Reopen the editor on a WebGL-capable device.</p> : <>
        <div className="roof-view-controls">
          <button type="button" data-testid="roof-top" onClick={() => viewer.current?.reset(true)}><Scan size={14}/> Plan</button>
          <button type="button" data-testid="roof-reset" onClick={() => viewer.current?.reset(false)}><LocateFixed size={14}/> Recenter</button>
        </div>
        <div className="roof-view-compass" aria-hidden="true">N</div>
        <div className="roof-view-scale" aria-label="Horizontal scale" />
        <div className="roof-view-hint" data-testid="roof-hover" role="status" />
      </>}
    </div>
  );
}
