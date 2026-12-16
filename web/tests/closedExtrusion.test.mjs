import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {closedExtrusion} from "../src/components/closedExtrusion.ts";

function surfaceAreas(mesh) {
  const p=mesh.getAttribute("position");
  const areas={up:0,down:0};
  for(let i=0; i<p.count; i+=3) {
    const [a,b,c]=[0,1,2].map(j=>new THREE.Vector3().fromBufferAttribute(p,i+j));
    const area=b.sub(a).cross(c.sub(a)).z/2;
    if (area>0) areas.up+=area;
    else areas.down-=area;
  }
  return areas;
}

test("closed stepped footprint has both caps with opposite winding",()=>{
  const corners=[[0,0],[4,0],[4,1],[1,1],[1,4],[0,4]].map(p=>new THREE.Vector2(...p));
  for(const ring of [corners, [...corners].reverse()]) {
    const solid=closedExtrusion(new THREE.Shape(ring),12);
    assert.deepEqual(surfaceAreas(solid),{up:7,down:7});
    assert.equal(solid.groups.length,2);
    assert.ok(solid.groups.every(g=>g.count>0));
    assert.equal(solid.getAttribute("position").count,solid.getAttribute("uv").count);
    solid.dispose();
  }
});

test("a courtyard remains open through both lids",()=>{
  const square=(a,b)=>[[a,a],[b,a],[b,b],[a,b]].map(p=>new THREE.Vector2(...p));
  const shape=new THREE.Shape(square(0,5));
  shape.holes.push(new THREE.Path(square(1,4).reverse()));
  const solid=closedExtrusion(shape,2);
  assert.deepEqual(surfaceAreas(solid),{up:16,down:16});
  solid.dispose();
});
