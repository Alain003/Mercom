import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const WIDTH = 640;
const HEIGHT = 400;
const FOV = 35;

let renderer = null;
let environment = null;

function getRenderer() {
  if (renderer) return renderer;
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(1);
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setClearColor(0x000000, 0);
  const pmrem = new THREE.PMREMGenerator(renderer);
  environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return renderer;
}

function disposeModel(root) {
  root.traverse((object) => {
    if (!object.isMesh) return;
    if (object.geometry) object.geometry.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const key of [
        "map",
        "normalMap",
        "roughnessMap",
        "metalnessMap",
        "emissiveMap",
        "aoMap",
        "alphaMap",
      ]) {
        const texture = material[key];
        if (texture && typeof texture.dispose === "function") texture.dispose();
      }
      material.dispose();
    }
  });
}

export async function renderTopThumbnail(url) {
  const gl = getRenderer();
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url);
  const scene = new THREE.Scene();
  scene.environment = environment;
  scene.environmentIntensity = 0.85;

  try {
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) throw new Error("Modèle vide");
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = 2.1 / maxDim;

    const wrapper = new THREE.Group();
    root.position.sub(center);
    wrapper.add(root);
    wrapper.scale.setScalar(scale);
    scene.add(wrapper);
    wrapper.updateMatrixWorld(true);

    const bounds = new THREE.Box3().setFromObject(wrapper);
    const cx = (bounds.min.x + bounds.max.x) / 2;
    const cz = (bounds.min.z + bounds.max.z) / 2;
    const topY = bounds.max.y;
    const halfX = Math.max(cx - bounds.min.x, bounds.max.x - cx);
    const halfZ = Math.max(cz - bounds.min.z, bounds.max.z - cz);
    const aspect = WIDTH / HEIGHT;
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const distance = Math.max(halfZ / tan, halfX / (tan * aspect)) * 1.18;

    const camera = new THREE.PerspectiveCamera(
      FOV,
      aspect,
      0.01,
      distance + (bounds.max.y - bounds.min.y) + 4
    );
    camera.up.set(0, 0, -1);
    camera.position.set(cx, topY + distance, cz);
    camera.lookAt(cx, topY, cz);

    const hemi = new THREE.HemisphereLight(0xe8f1ff, 0x1a2430, 0.9);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(cx + 2.5, topY + 5, cz + 3);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0x66b7ff, 0.8);
    fill.position.set(cx - 4, topY + 3, cz - 3);
    scene.add(fill);

    gl.render(scene, camera);
    return gl.domElement.toDataURL("image/webp", 0.86);
  } finally {
    scene.environment = null;
    disposeModel(gltf.scene);
  }
}
