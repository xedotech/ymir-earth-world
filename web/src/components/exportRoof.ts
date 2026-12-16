import * as THREE from "three";
import { closedExtrusion } from "./closedExtrusion";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

interface RoofFile {
  polygon_m: number[][];
  height_m: number;
  width_m: number;
  length_m: number;
  centers_m: number[][];
  slots_sha256: string;
  source: { building_name: string; attribution: string; snapshot_utc: string };
  grid: { building_id: string; district_id: string };
}

// Reuse one mesh across the active slots. A separate scene excludes the orbit
// camera, ground grid, hover marker, shadow geometry and the removed modules.
export async function exportRoof(layout: RoofFile, excluded: number[]) {
  const corners = layout.polygon_m.map(([x,z])=>new THREE.Vector2(x,-z));
  const origin = new THREE.Box2().setFromPoints(corners).getCenter(new THREE.Vector2());
  const shape = new THREE.Shape(corners.map(p=>p.sub(origin)));
  const volume = closedExtrusion(shape,layout.height_m);
  volume.rotateX(-Math.PI/2);
  const plane = new THREE.PlaneGeometry(layout.width_m, layout.length_m).rotateX(-Math.PI/2);
  const shell = new THREE.MeshStandardMaterial({color:0x728490,roughness:0.95});
  const silicon = new THREE.MeshStandardMaterial({color:0x164378,metalness:0.25,roughness:0.45,side:THREE.DoubleSide});
  const scene = new THREE.Scene();
  scene.name = layout.source.building_name;
  scene.userData = {
    schema:"ymir.roof.glb.v1",district_id:layout.grid.district_id,building_id:layout.grid.building_id,
    units:"m", axes:"X east, Y up, Z south. Building base at local Y zero.",
    district_origin_xz_m:[origin.x,-origin.y],
    slots_sha256:layout.slots_sha256,excluded,source:layout.source,
    scope:"Concept geometry. Module clearance envelopes on the roof plane. No installation detail.",
  };
  const building = new THREE.Mesh(volume,shell);
  building.name="Footprint";
  scene.add(building);
  const omitted=new Set(excluded);
  layout.centers_m.forEach(([x,z],index)=>{
    if (omitted.has(index)) return;
    const panel=new THREE.Mesh(plane,silicon);
    panel.name="Module_"+(index+1);
    // A tiny display offset avoids coplanar rendering artifacts.
    panel.position.set(x-origin.x,layout.height_m+0.001,z+origin.y);
    panel.userData={slot_index:index,display_offset_m:0.001};
    scene.add(panel);
  });
  try {
    const data = await new GLTFExporter().parseAsync(scene,{binary:true,trs:true});
    if (!(data instanceof ArrayBuffer)) throw new Error("Could not encode the 3D design.");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([data],{type:"model/gltf-binary"}));
    link.download="ymir-"+layout.grid.building_id+".glb";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1500);
  } finally {
    volume.dispose(); plane.dispose(); shell.dispose(); silicon.dispose();
  }
}
