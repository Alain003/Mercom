import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export const FINISH_PRESETS = {
  mat: { roughness: 0.92, metalness: 0.0 },
  satin: { roughness: 0.55, metalness: 0.08 },
  brillant: { roughness: 0.12, metalness: 0.0 },
  metallique: { roughness: 0.28, metalness: 0.88 },
  brose: { roughness: 0.45, metalness: 0.8 },
};

export class ProductViewer {
  constructor(container) {
    this.container = container;
    this.materialsByName = new Map();
    this.baseState = new Map();
    this.textureCache = new Map();
    this.modelRoot = null;
    this.disposed = false;
    this.loadToken = 0;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.85;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.05, 100);
    this.camera.position.set(2.7, 2.15, 3.6);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.6;
    this.controls.maxDistance = 9;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.03;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 1.1;
    this.controls.target.set(0, 0.92, 0);
    this.controls.addEventListener("start", () => {
      this.controls.autoRotate = false;
    });

    const hemi = new THREE.HemisphereLight(0xdfeaff, 0x1a2430, 0.5);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(3.5, 6, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 20;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x66b7ff, 0.9);
    rim.position.set(-4, 3, -3);
    this.scene.add(rim);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(4.2, 64),
      new THREE.ShadowMaterial({ opacity: 0.34 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    this._onResize = () => this.resize();
    this.resizeObserver = new ResizeObserver(this._onResize);
    this.resizeObserver.observe(container);
    window.addEventListener("resize", this._onResize);
    this.resize();

    this.renderer.setAnimationLoop(() => {
      if (this.disposed) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  resize() {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  async loadModel(url) {
    const token = ++this.loadToken;
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    if (token !== this.loadToken) return false;

    this._clearModel();

    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = 2.1 / maxDim;

    const wrapper = new THREE.Group();
    root.position.sub(center);
    wrapper.add(root);
    wrapper.scale.setScalar(scale);
    wrapper.position.y = (size.y * scale) / 2 + 0.002;
    this.scene.add(wrapper);
    this.modelRoot = wrapper;

    const cloneMap = new Map();
    this.materialsByName.clear();
    this.baseState.clear();

    const processMaterial = (material) => {
      if (!material) return material;
      let clone = cloneMap.get(material);
      if (!clone) {
        clone = material.clone();
        cloneMap.set(material, clone);
        this._registerMaterial(clone);
      }
      return clone;
    };

    root.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = true;
      object.receiveShadow = true;
      if (Array.isArray(object.material)) {
        object.material = object.material.map(processMaterial);
      } else {
        object.material = processMaterial(object.material);
      }
    });

    this.controls.target.set(0, 0.92, 0);
    this.camera.position.set(2.7, 2.15, 3.6);
    this.controls.update();
    return true;
  }

  _registerMaterial(material) {
    const name = material.name || "";
    if (!name) return;
    if (!this.materialsByName.has(name)) this.materialsByName.set(name, []);
    this.materialsByName.get(name).push(material);
    this.baseState.set(material, {
      color: material.color ? material.color.clone() : null,
      roughness: material.roughness,
      metalness: material.metalness,
      map: material.map || null,
      emissive: material.emissive ? material.emissive.clone() : null,
    });
  }

  _clearModel() {
    if (this.modelRoot) {
      this.scene.remove(this.modelRoot);
      this.modelRoot.traverse((object) => {
        if (object.isMesh && object.geometry) object.geometry.dispose();
      });
      for (const material of this.baseState.keys()) material.dispose();
      this.modelRoot = null;
    }
    this.materialsByName.clear();
    this.baseState.clear();
  }

  hasMaterial(name) {
    return this.materialsByName.has(name);
  }

  resetAll() {
    for (const [material, base] of this.baseState.entries()) {
      if (base.color && material.color) material.color.copy(base.color);
      if (base.emissive && material.emissive) material.emissive.copy(base.emissive);
      material.roughness = base.roughness;
      material.metalness = base.metalness;
      material.map = base.map;
      material.needsUpdate = true;
    }
  }

  setColor(name, hex) {
    const list = this.materialsByName.get(name);
    if (!list) return;
    for (const material of list) {
      const base = this.baseState.get(material);
      if (base && base.map) material.map = base.map;
      if (material.color) material.color.set(hex);
      material.needsUpdate = true;
    }
  }

  setFinish(name, presetKey) {
    const preset = FINISH_PRESETS[presetKey] || FINISH_PRESETS.mat;
    const list = this.materialsByName.get(name);
    if (!list) return;
    for (const material of list) {
      material.roughness = preset.roughness;
      material.metalness = preset.metalness;
      material.needsUpdate = true;
    }
  }

  async setImage(name, url) {
    const list = this.materialsByName.get(name);
    if (!list) return;
    if (!url) {
      for (const material of list) {
        const base = this.baseState.get(material);
        material.map = base ? base.map : null;
        if (base && base.color && material.color) material.color.copy(base.color);
        material.roughness = base ? base.roughness : 0.5;
        material.metalness = base ? base.metalness : 0.0;
        material.needsUpdate = true;
      }
      return;
    }
    const texture = await this._loadTexture(url);
    for (const material of list) {
      material.map = texture;
      if (material.color) material.color.set(0xffffff);
      material.roughness = 0.62;
      material.metalness = 0.0;
      material.needsUpdate = true;
    }
  }

  _loadTexture(url) {
    if (this.textureCache.has(url)) return Promise.resolve(this.textureCache.get(url));
    return new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(
        url,
        (texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
          this.textureCache.set(url, texture);
          resolve(texture);
        },
        undefined,
        () => reject(new Error("Impossible de charger l'image"))
      );
    });
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    window.removeEventListener("resize", this._onResize);
    this._clearModel();
    for (const texture of this.textureCache.values()) texture.dispose();
    this.textureCache.clear();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
