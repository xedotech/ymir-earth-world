import * as THREE from "three";

// Some Three.js builds triangulate only bevel contours and emit zero lids
// for a straight extrusion. Keep native output when the cap group exists.
export function closedExtrusion(shape: THREE.Shape, depth: number): THREE.BufferGeometry {
  const shell = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  if (shell.groups.some(group => group.materialIndex === 0 && group.count > 0)) return shell;
  const face = new THREE.ShapeGeometry(shape);
  const index = face.index;
  if (!index || !index.count) {
    face.dispose();
    return shell;
  }
  const points = face.getAttribute("position");
  const capCount = index.count * 2;
  const sides = shell.getAttribute("position").count;
  const positions = new Float32Array((capCount+sides)*3);
  const uvs = new Float32Array((capCount+sides)*2);
  for (let i=0; i<index.count; i++) {
    const j = index.getX(i);
    const x = points.getX(j), y = points.getY(j);
    const front = index.count+i, back = index.count-1-i;
    positions.set([x,y,depth],front*3);
    positions.set([x,y,0],back*3);
    uvs.set([x,y],front*2);
    uvs.set([x,y],back*2);
  }
  positions.set(shell.getAttribute("position").array,capCount*3);
  uvs.set(shell.getAttribute("uv").array,capCount*2);
  face.dispose();
  shell.dispose();
  const solid = new THREE.BufferGeometry();
  solid.setAttribute("position",new THREE.BufferAttribute(positions,3));
  solid.setAttribute("uv",new THREE.BufferAttribute(uvs,2));
  solid.computeVertexNormals();
  solid.addGroup(0,capCount,0);
  solid.addGroup(capCount,sides,1);
  return solid;
}
