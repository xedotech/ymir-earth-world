import * as THREE from "three";

type Placement = readonly [x: number, y: number, z: number, width: number, height: number, depth: number];

// CC0 Poly Haven Asphalt Track and Concrete Floor Worn 02 surface maps.
const surfaceAssets = {
  asphalt: [
    new URL("../assets/coastal/asphalt-color.jpg", import.meta.url).href,
    new URL("../assets/coastal/asphalt-normal.jpg", import.meta.url).href,
  ],
  concrete: [
    new URL("../assets/coastal/concrete-color.jpg", import.meta.url).href,
    new URL("../assets/coastal/concrete-normal.jpg", import.meta.url).href,
  ],
} as const;

// The campus is an illustrative environment. Its placements are independent of solver inputs and results.
export function createCoastalCampus(scene: THREE.Scene, anisotropy: number): () => void {
  const group = new THREE.Group();
  const loader = new THREE.TextureLoader();
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  geometries.push(unitBox);
  scene.add(group);

  const finish = (color: number, roughness = 0.85) => {
    const material = new THREE.MeshStandardMaterial({ color, roughness });
    materials.push(material);
    return material;
  };
  const paved = (kind: keyof typeof surfaceAssets, tint: number, relief: number) => {
    const [colorUrl, normalUrl] = surfaceAssets[kind];
    const map = loader.load(colorUrl);
    const normalMap = loader.load(normalUrl);
    map.colorSpace = THREE.SRGBColorSpace;
    for (const texture of [map, normalMap]) {
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = anisotropy;
      textures.push(texture);
    }
    const material = finish(tint);
    material.map = map;
    material.normalMap = normalMap;
    material.normalScale.set(relief, relief);
    return material;
  };
  const plane = (width: number, depth: number, x: number, y: number, z: number, material: THREE.Material) => {
    const geometry = new THREE.PlaneGeometry(width, depth);
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * width / 3.5, uv.getY(i) * depth / 3.5);
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const fixture = new THREE.Object3D();
  const boxes = (placements: readonly Placement[], material: THREE.Material, castShadow = false) => {
    const mesh = new THREE.InstancedMesh(unitBox, material, placements.length);
    placements.forEach(([x, y, z, width, height, depth], i) => {
      fixture.position.set(x, y, z);
      fixture.scale.set(width, height, depth);
      fixture.rotation.set(0, 0, 0);
      fixture.updateMatrix();
      mesh.setMatrixAt(i, fixture.matrix);
    });
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const asphalt = paved("asphalt", 0xb1aea5, 0.56);
  const concrete = paved("concrete", 0xc1bcb1, 0.55);
  const soil = finish(0x73795a);
  const harbor = finish(0x577b82, 0.38);
  const curb = finish(0xa6a18f);
  const yellowPaint = finish(0xc49a4b);
  const whitePaint = finish(0xd8d1bc);

  plane(190, 160, 0, -0.1, -14, soil);
  plane(144, 23, 0, -0.07, -31.5, harbor);
  plane(29, 20, 0, 0, -2.5, concrete);
  plane(65, 3.2, 0, 0.009, 6, asphalt);
  plane(2.6, 13, 5.6, 0.009, -0.6, asphalt);
  plane(90, 1.8, 0, -0.03, -19.4, asphalt);

  const stripes: Placement[] = [];
  const joints: Placement[] = [];
  for (let i = -12; i <= 12; i++) {
    stripes.push([i * 2.15, 0.013, 6, 0.95, 0.002, 0.035]);
    joints.push([i * 1.9, 0.018, 4.32, 1.78, 0.075, 0.14]);
  }
  boxes(stripes, yellowPaint);
  boxes(joints, curb, true);
  boxes([
    [5.48, 0.013, -1.2, 0.035, 0.002, 11],
    [5.71, 0.013, -1.2, 0.035, 0.002, 11],
    [-2.6, 0.014, 3.83, 4.2, 0.002, 0.028],
    [2.35, 0.014, 3.83, 3.6, 0.002, 0.028],
  ], whitePaint);
  const seam = finish(0x6c695f);
  const seams: Placement[] = [];
  for (let i = 0; i < 7; i++) seams.push([(i - 3) * 1.95, 0.003, -0.5, 0.015, 0.002, 9.45]);
  boxes(seams, seam);

  const metal = finish(0x657171, 0.48);
  boxes([
    [-5.6, 1.26, 3.5, 0.065, 2.52, 0.065], [4.1, 1.26, 3.5, 0.065, 2.52, 0.065],
    [-5.6, 2.55, 3.5, 0.32, 0.08, 0.14], [4.1, 2.55, 3.5, 0.32, 0.08, 0.14],
    [-3.1, 0.39, -5.55, 0.055, 0.78, 0.055], [3.5, 0.39, -5.55, 0.055, 0.78, 0.055],
    [0.2, 0.66, -5.55, 6.6, 0.046, 0.046],
  ], metal, true);

  const curtainWall: Placement[] = [
    [0.2, 0.49, -2.69, 5.03, 0.075, 0.10],
    [0.2, 1.83, -2.69, 5.03, 0.075, 0.10],
    [0.2, 1.25, -2.69, 4.94, 0.025, 0.06],
  ];
  for (let i = 0; i <= 9; i++) curtainWall.push([i * 0.54 - 2.23, 1.15, -2.69, 0.036, 1.35, 0.064]);
  boxes(curtainWall, metal);
  boxes([
    [0.2, 2.24, -2.61, 5.9, 0.10, 0.09], [0.2, 0.19, -2.57, 5.9, 0.14, 0.27],
    [-2.68, 1.11, -2.71, 0.14, 2.20, 0.20], [3.08, 1.11, -2.71, 0.14, 2.20, 0.20],
  ], curb, true);

  const steel = finish(0x717c80, 0.46);
  const vent = finish(0x354145, 0.52);
  const metalDoor: Placement[] = [
    [2.3, 1.51, 1.343, 2.72, 0.036, 0.034],
    [2.3, 0.09, 1.343, 2.72, 0.035, 0.033],
  ];
  const equipmentVents: Placement[] = [];
  for (let i = 0; i < 5; i++) {
    const x = 1.02 + i * 0.64;
    metalDoor.push([x, 0.79, 1.343, 0.026, 1.42, 0.034]);
    if (i === 4) continue;
    for (let j = 0; j < 5; j++) equipmentVents.push([x + 0.32, 0.27 + j * 0.045, 1.347, 0.44, 0.022, 0.025]);
  }
  for (let i = 0; i < 8; i++) {
    equipmentVents.push([3.655, 0.42 + i * 0.067, 0.59, 0.020, 0.021, 0.73]);
    equipmentVents.push([-2.44, 0.26 + i * 0.049, 3.537, 0.99, 0.021, 0.021]);
  }
  boxes(metalDoor, steel);
  boxes(equipmentVents, vent);
  boxes([
    [0.20, 0.81, 2.539, 0.43, 0.25, 0.023],
    [0.20, 0.34, 2.538, 0.51, 0.035, 0.020],
    [-2.36, 0.94, 2.97, 0.15, 0.07, 0.12],
  ], vent);
  boxes([[0.28, 0.88, 2.553, 0.08, 0.032, 0.015]], finish(0x718c70));

  const palette = [0x878d88, 0xb0aca0, 0x9aaba9, 0xb7b9ac, 0x8f9e9c];
  const buildings: Placement[] = [];
  const rooftops: Placement[] = [];
  const windowBands: Placement[] = [];
  for (let i = 0; i < 33; i++) {
    const x = -65 + i * 3.95;
    const z = -46 - (i % 5) * 3.7;
    const height = 1.5 + ((i * 17 + 13) % 31) / 4.5 + (i % 9 === 0 ? 3.1 : 0);
    const width = 2.2 + (i % 3) * 0.53;
    const depth = 3 + (i % 4) * 0.8;
    buildings.push([x, height / 2 - 0.08, z, width, height, depth]);
    rooftops.push([x + 0.27, height + 0.07, z, width * 0.6, 0.30, depth * 0.74]);
    for (let floor = 0.66; floor < height - 0.28; floor += 0.64) {
      windowBands.push([x, floor, z + depth / 2 + 0.013, width * 0.76, 0.19, 0.024]);
      windowBands.push([x + width / 2 + 0.013, floor, z, 0.024, 0.19, depth * 0.68]);
    }
  }
  const skyline = boxes(buildings, finish(0xffffff));
  buildings.forEach((_, i) => skyline.setColorAt(i, new THREE.Color(palette[i % palette.length])));
  boxes(rooftops, finish(0x7e8987));
  boxes(windowBands, finish(0x526d78, 0.65));

  const palmLocations: ReadonlyArray<readonly [number, number, number]> = [
    [-7.4, 2.6, 1.03], [6.95, 1.2, 0.95], [-7.3, -4.7, 1.1], [7.75, -5.3, 1.08],
    [-11.1, -7.6, 0.96], [-13.3, -10.9, 1.09], [9.8, -12.6, 0.81], [14.9, -9.9, 1.06],
    [-16.5, -16.8, 1.21], [-4.6, -15.9, 0.97], [4.4, -16.9, 0.80], [19.4, -17.3, 1.12],
  ];
  const trunkPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(), new THREE.Vector3(0.07, 1, 0),
    new THREE.Vector3(0.21, 2.2, -0.06), new THREE.Vector3(0.45, 3.35, -0.10),
  ]);
  const trunk = new THREE.TubeGeometry(trunkPath, 13, 0.075, 6, false);
  const crown = new THREE.Vector3(0.45, 3.35, -0.10);
  const vertices: number[] = [];
  const vertexColors: number[] = [];
  const across = new THREE.Vector3();
  for (let frond = 0; frond < 11; frond++) {
    const angle = frond * Math.PI * 2 / 11;
    const lift = frond % 3 === 0 ? 0.55 : 0.16;
    const length = 0.93 + (frond % 4) * 0.15;
    across.set(-Math.sin(angle), 0, Math.cos(angle));
    const point = (t: number) => new THREE.Vector3(
      crown.x + Math.cos(angle) * length * t,
      crown.y + Math.sin(t * Math.PI) * lift - t * t * 0.36,
      crown.z + Math.sin(angle) * length * t,
    );
    for (let blade = 0; blade < 11; blade++) {
      const t = 0.10 + blade * 0.076;
      const root = point(t);
      const end = point(t + 0.10);
      const size = (1 - t) * (0.26 + lift * 0.16);
      for (const side of [-1, 1]) {
        const tip = point(t + 0.18).addScaledVector(across, side * size);
        tip.y -= 0.07 + t * 0.12;
        for (const vertex of [root, tip, end]) vertices.push(vertex.x, vertex.y, vertex.z);
        const color = new THREE.Color(frond % 3 === 0 ? 0x687c40 : 0x405934);
        for (let j = 0; j < 3; j++) vertexColors.push(color.r, color.g, color.b);
      }
    }
  }
  const leaves = new THREE.BufferGeometry();
  leaves.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  leaves.setAttribute("color", new THREE.Float32BufferAttribute(vertexColors, 3));
  leaves.computeVertexNormals();
  const leafMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.82 });
  geometries.push(trunk, leaves);
  materials.push(leafMaterial);
  const trunks = new THREE.InstancedMesh(trunk, finish(0x777465), palmLocations.length);
  const crowns = new THREE.InstancedMesh(leaves, leafMaterial, palmLocations.length);
  palmLocations.forEach(([x, z, scale], i) => {
    fixture.position.set(x, 0, z);
    fixture.scale.setScalar(scale);
    fixture.rotation.set(0, i * 2.17, 0);
    fixture.updateMatrix();
    trunks.setMatrixAt(i, fixture.matrix);
    crowns.setMatrixAt(i, fixture.matrix);
  });
  trunks.castShadow = crowns.castShadow = true;
  group.add(trunks, crowns);

  return () => {
    group.removeFromParent();
    for (const object of group.children) {
      if (object instanceof THREE.InstancedMesh) object.dispose();
    }
    for (const resource of [...textures, ...materials, ...geometries]) resource.dispose();
  };
}
