import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  canvasBlendOperation,
  normalizeBlendMode,
} from "./blend-modes.js";
import {
  DEFAULT_IMAGE_TRANSFORM,
  domeUvPoint,
  imageAspectOf,
  imageContainSize,
  imageFitZoom,
  imageTextureMatrix,
  normalizeImageTransform,
} from "./image-transform.js";

import { FINISH_PRESETS } from "./finish-presets.js";
import { modelTransformMatrix } from "./model-elements.js";

const MODEL_FONT_URL = new URL(
  "../assets/fonts/droid_sans_regular.typeface.json",
  import.meta.url
).href;

export { FINISH_PRESETS };

export class ProductViewer {
  constructor(container) {
    this.container = container;
    this.materialsByName = new Map();
    this.meshesByName = new Map();
    this.baseState = new Map();
    this.imageCache = new Map();
    this.imageTextures = new Map();
    this.imageLayouts = new Map();
    this.imageCompositions = new Map();
    this.imageLoadTokens = new Map();
    this.compositionSize = 1024;
    this.originalUv = new WeakMap();
    this.geometryOwners = new WeakMap();
    this.projectedGeometries = new Set();
    this.modelRoot = null;
    this.baseRoot = null;
    this.baseNodes = new Map();
    this.baseNodeMatrices = new Map();
    this.baseSanitizedNodes = new Map();
    this.baseSanitizedMatrices = new Map();
    this.modelElementGroups = new Map();
    this.replacedNodes = new Map();
    this.modelElementToken = 0;
    this.modelElementPromise = Promise.resolve();
    this.fontPromise = null;
    this.modelCenter = new THREE.Vector3(0, 1.05, 0);
    this.modelRadius = 1;
    this.userInteracted = false;
    this.disposed = false;
    this.loadToken = 0;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
    } catch (err) {
      const detail = err && err.message ? " (" + err.message + ")" : "";
      throw new Error("WebGL n'est pas disponible sur cet appareil" + detail, {
        cause: err,
      });
    }
    this.renderer = renderer;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping =
      THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.65;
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
    this.controls.target.set(0, 1.05, 0);
    this.controls.addEventListener("start", () => {
      this.controls.autoRotate = false;
      this.userInteracted = true;
    });

    const hemi = new THREE.HemisphereLight(0xf4f7ff, 0x1b2028, 0.38);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.65);
    key.position.set(3.2, 6, 4.5);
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

    const rim = new THREE.DirectionalLight(0xb8d4ff, 0.32);
    rim.position.set(-4, 3.2, -3.2);
    this.scene.add(rim);

    const fill = new THREE.DirectionalLight(0xffffff, 0.22);
    fill.position.set(-3.5, 1.8, 3.5);
    this.scene.add(fill);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(4.2, 64),
      new THREE.ShadowMaterial({ opacity: 0.3 })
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
    if (this.modelRoot && !this.userInteracted) this._frameModel();
  }

  _frameModel() {
    if (!this.modelRoot) return;
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(this.camera.aspect || 1, 0.1);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const fitFov = Math.max(0.12, Math.min(vFov, hFov));
    const radius = Math.max(this.modelRadius || 1, 0.35);
    const distance = (radius / Math.sin(fitFov / 2)) * 1.08;
    const direction = new THREE.Vector3(0.58, 0.34, 0.76).normalize();

    this.controls.target.copy(this.modelCenter);
    this.camera.position
      .copy(this.modelCenter)
      .addScaledVector(direction, distance);
    this.controls.minDistance = Math.max(0.7, radius * 0.6);
    this.controls.maxDistance = Math.max(9, distance * 1.7);
    this.controls.update();
  }

  captureImage(options = {}) {
    if (!this.modelRoot) return null;
    const width = Math.max(1, Math.round(Number(options.width) || 960));
    const height = Math.max(1, Math.round(Number(options.height) || 640));
    const type = options.type || "image/webp";
    const qualityValue = Number(options.quality);
    const quality = Number.isFinite(qualityValue)
      ? Math.min(Math.max(qualityValue, 0), 1)
      : 0.85;
    const pixelRatio = this.renderer.getPixelRatio();
    const size = this.renderer.getSize(new THREE.Vector2());
    const aspect = this.camera.aspect;
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
      const url = this.renderer.domElement.toDataURL(type, quality);
      return url && url.startsWith("data:image/") ? url : null;
    } catch (err) {
      return null;
    } finally {
      this.renderer.setPixelRatio(pixelRatio);
      this.renderer.setSize(size.x, size.y, false);
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  async loadModel(url) {
    const token = ++this.loadToken;
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    if (token !== this.loadToken) return false;

    this.clearModelElements();
    this._clearModel();

    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = 2.1 / maxDim;

    const scaledSize = size.clone().multiplyScalar(scale);
    const wrapper = new THREE.Group();
    root.position.sub(center);
    wrapper.add(root);
    wrapper.scale.setScalar(scale);
    wrapper.position.set(0, scaledSize.y / 2 + 0.002, 0);
    this.scene.add(wrapper);
    this.modelRoot = wrapper;
    this.baseRoot = root;
    this.modelCenter.set(0, scaledSize.y / 2, 0);
    this.modelRadius = Math.max(scaledSize.length() / 2, 0.35);
    this.userInteracted = false;
    this.controls.autoRotate = true;

    wrapper.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    this.baseNodes.clear();
    this.baseNodeMatrices.clear();
    this.baseSanitizedNodes.clear();
    this.baseSanitizedMatrices.clear();
    root.traverse((object) => {
      if (!object.name) return;
      const relative = new THREE.Matrix4().multiplyMatrices(
        rootInverse,
        object.matrixWorld
      );
      if (!this.baseNodes.has(object.name)) {
        this.baseNodes.set(object.name, object);
        this.baseNodeMatrices.set(object.name, relative);
      }
      const sanitized = THREE.PropertyBinding.sanitizeNodeName(object.name);
      if (!this.baseSanitizedNodes.has(sanitized)) {
        this.baseSanitizedNodes.set(sanitized, object);
        this.baseSanitizedMatrices.set(sanitized, relative);
      }
    });

    const cloneMap = new Map();
    this.materialsByName.clear();
    this.meshesByName.clear();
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
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!material || !material.name) continue;
        if (!this.meshesByName.has(material.name)) this.meshesByName.set(material.name, []);
        this.meshesByName.get(material.name).push(object);
      }
    });

    this._frameModel();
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
      envMapIntensity:
        typeof material.envMapIntensity === "number" ? material.envMapIntensity : 1,
      map: material.map || null,
      emissive: material.emissive ? material.emissive.clone() : null,
    });
  }

  _findBaseNode(name) {
    if (!name) return null;
    const sanitized = THREE.PropertyBinding.sanitizeNodeName(name);
    return this.baseNodes.get(name) || this.baseSanitizedNodes.get(sanitized) || null;
  }

  _findBaseNodeMatrix(name) {
    if (!name) return null;
    const sanitized = THREE.PropertyBinding.sanitizeNodeName(name);
    const matrix =
      this.baseNodeMatrices.get(name) || this.baseSanitizedMatrices.get(sanitized);
    return matrix ? matrix.clone() : null;
  }

  _disposeElementGroup(group) {
    if (!group) return;
    const materials = new Set();
    group.traverse((object) => {
      if (!object.isMesh) return;
      if (object.geometry) object.geometry.dispose();
      const list = Array.isArray(object.material)
        ? object.material
        : [object.material];
      for (const material of list) {
        if (material) materials.add(material);
      }
    });
    for (const material of materials) {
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
      if (typeof material.dispose === "function") material.dispose();
    }
  }

  _restoreReplacedNodes() {
    for (const [node, info] of this.replacedNodes.entries()) {
      if (!node.parent && info.parent) {
        if (info.next && info.next.parent === info.parent) {
          const index = info.parent.children.indexOf(info.next);
          info.parent.children.splice(index, 0, node);
          node.parent = info.parent;
        } else {
          info.parent.add(node);
        }
      }
    }
    this.replacedNodes.clear();
  }

  _detachBaseNode(name) {
    const node = this._findBaseNode(name);
    if (!node || !node.parent || this.replacedNodes.has(node)) return;
    this.replacedNodes.set(node, {
      parent: node.parent,
      next: node.nextSibling,
    });
    node.parent.remove(node);
  }

  _removeModelElementGroups() {
    for (const group of this.modelElementGroups.values()) {
      if (group.parent) group.parent.remove(group);
      this._disposeElementGroup(group);
    }
    this.modelElementGroups.clear();
    this._restoreReplacedNodes();
  }

  clearModelElements() {
    this.modelElementToken += 1;
    this._removeModelElementGroups();
  }

  _loadFont() {
    if (!this.fontPromise) {
      this.fontPromise = new Promise((resolve, reject) => {
        const loader = new FontLoader();
        loader.load(MODEL_FONT_URL, resolve, undefined, reject);
      });
      this.fontPromise.catch(() => {
        this.fontPromise = null;
      });
    }
    return this.fontPromise;
  }

  _makeModelHolder(matrix) {
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    holder.matrix.copy(matrix);
    return holder;
  }

  async _buildPartElement(entry, matrix) {
    const gltf = await new GLTFLoader().loadAsync(entry.url);
    const variant = gltf.scene;
    variant.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = true;
      object.receiveShadow = true;
    });
    const holder = this._makeModelHolder(matrix);
    holder.name = "forma3d-part-" + entry.slot_id;
    holder.add(variant);
    return holder;
  }

  async _buildTextElement(entry, matrix) {
    const font = await this._loadFont();
    const geometry = new TextGeometry(String(entry.text || ""), {
      font,
      size: Number(entry.text_size) || 0.25,
      depth: Number(entry.text_depth) || 0.04,
      curveSegments: 6,
      bevelEnabled: false,
    });
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box || box.isEmpty()) {
      geometry.dispose();
      throw new Error("Texte 3D vide");
    }
    geometry.translate(
      -(box.min.x + box.max.x) / 2,
      -(box.min.y + box.max.y) / 2,
      0
    );
    const material = new THREE.MeshStandardMaterial({
      color: entry.color || entry.value || "#ffffff",
      roughness: 0.42,
      metalness: 0.08,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const holder = this._makeModelHolder(matrix);
    holder.name = "forma3d-text-" + entry.slot_id;
    holder.add(mesh);
    return holder;
  }

  async applyModelSelections(entries = []) {
    const task = this._applyModelSelections(entries);
    this.modelElementPromise = task.catch(() => {});
    return task;
  }

  async _applyModelSelections(entries = []) {
    const token = this.modelElementToken + 1;
    this.modelElementToken = token;
    this._removeModelElementGroups();
    if (!this.baseRoot) return;
    const list = Array.isArray(entries) ? entries : [];
    const tasks = [];
    for (const entry of list) {
      if (!entry || !entry.anchor_name) continue;
      const anchor = this._findBaseNodeMatrix(entry.anchor_name);
      if (!anchor) continue;
      const matrix = anchor.multiply(modelTransformMatrix(entry.transform));
      if (entry.slot_type === "part" && entry.url) {
        tasks.push({
          entry,
          promise: this._buildPartElement(entry, matrix),
        });
      } else if (entry.slot_type === "text" && String(entry.text || "").trim()) {
        tasks.push({
          entry,
          promise: this._buildTextElement(entry, matrix),
        });
      }
    }
    if (!tasks.length) return;
    const settled = await Promise.allSettled(tasks.map((task) => task.promise));
    if (token !== this.modelElementToken || !this.baseRoot) {
      for (const result of settled) {
        if (result.status === "fulfilled") this._disposeElementGroup(result.value);
      }
      return;
    }
    settled.forEach((result, index) => {
      if (result.status !== "fulfilled") {
        console.warn("Élément 3D non chargé", tasks[index].entry.slot_id, result.reason);
        return;
      }
      const entry = tasks[index].entry;
      const holder = result.value;
      this.baseRoot.add(holder);
      this.modelElementGroups.set(entry.slot_id, holder);
      if (entry.slot_type === "part" && entry.replace_node_name) {
        this._detachBaseNode(entry.replace_node_name);
      }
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
    this.baseRoot = null;
    this.baseNodes.clear();
    this.baseNodeMatrices.clear();
    this.baseSanitizedNodes.clear();
    this.baseSanitizedMatrices.clear();
    this.replacedNodes.clear();
    this.materialsByName.clear();
    this.meshesByName.clear();
    this.baseState.clear();
    for (const texture of this.imageTextures.values()) texture.dispose();
    this.imageTextures.clear();
    this.imageLayouts.clear();
    this.imageCompositions.clear();
    this.imageLoadTokens.clear();
    this.imageCache.clear();
    this.originalUv = new WeakMap();
    this.geometryOwners = new WeakMap();
    this.projectedGeometries.clear();
  }

  hasMaterial(name) {
    return this.materialsByName.has(name);
  }

  resetAll() {
    for (const geometry of Array.from(this.projectedGeometries)) {
      this._restoreGeometryUv(geometry);
    }
    for (const texture of this.imageTextures.values()) texture.dispose();
    this.imageTextures.clear();
    this.imageLayouts.clear();
    this.imageCompositions.clear();
    for (const [material, base] of this.baseState.entries()) {
      if (base.color && material.color) material.color.copy(base.color);
      if (base.emissive && material.emissive) material.emissive.copy(base.emissive);
      material.roughness = base.roughness;
      material.metalness = base.metalness;
      material.envMapIntensity = base.envMapIntensity;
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
      if (base) material.envMapIntensity = base.envMapIntensity;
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

  async setImage(name, url, projection = "auto", transform = null) {
    const layers = url
      ? [{ url, transform: normalizeImageTransform(transform), opacity: 1 }]
      : [];
    return this.setImageLayers(name, layers, projection);
  }

  async setImageLayers(name, layers = [], projection = "auto") {
    const list = this.materialsByName.get(name);
    if (!list) return;
    const normalizedLayers = (Array.isArray(layers) ? layers : [])
      .map((layer) => {
        if (!layer || typeof layer !== "object" || !layer.url) return null;
        const opacity = Number(layer.opacity);
        return {
          url: layer.url,
          transform: normalizeImageTransform(layer.transform),
          opacity: Number.isFinite(opacity) ? Math.min(Math.max(opacity, 0), 1) : 1,
          blend: normalizeBlendMode(layer.blend),
        };
      })
      .filter(Boolean);

    const token = (this.imageLoadTokens.get(name) || 0) + 1;
    this.imageLoadTokens.set(name, token);

    if (!normalizedLayers.length) {
      this._disposeSlotTexture(name);
      this._restoreBaseMaterial(name, list);
      return;
    }

    const images = await Promise.all(
      normalizedLayers.map((layer) => this._loadImage(layer.url))
    );
    if (this.imageLoadTokens.get(name) !== token) return;

    const base = list[0] ? this.baseState.get(list[0]) : null;
    const backgroundColor =
      base && base.color ? "#" + base.color.getHexString(THREE.SRGBColorSpace) : "#ffffff";

    this._disposeSlotTexture(name);
    this._applyProjection(name, projection);
    const layout = this.imageLayouts.get(name) || {
      uSize: 1,
      vSize: 1,
      centerU: 0.5,
      centerV: 0.5,
      aspect: 1,
    };
    const entries = normalizedLayers.map((layer, index) => ({
      url: layer.url,
      image: images[index],
      aspect: imageAspectOf(images[index]),
      transform: layer.transform,
      opacity: layer.opacity,
      blend: layer.blend,
    }));
    const canvas = this._composeImageLayers(entries, layout, backgroundColor);
    const texture = this._createCanvasTexture(canvas);
    this.imageCompositions.set(name, {
      canvas,
      entries,
      layout,
      backgroundColor,
    });
    this.imageTextures.set(name, texture);
    for (const material of list) {
      material.map = texture;
      if (material.color) material.color.set(0xffffff);
      material.roughness = 0.74;
      material.metalness = 0.0;
      material.envMapIntensity = 0.55;
      material.needsUpdate = true;
    }
  }

  setImageTransform(name, transform) {
    if (this.imageCompositions.has(name)) {
      this.setImageLayerTransform(name, 0, transform);
      return;
    }
    const texture = this.imageTextures.get(name);
    const layout = this.imageLayouts.get(name);
    if (!texture || !layout) return;
    const matrix = imageTextureMatrix(layout, imageAspectOf(texture.image), transform);
    texture.matrixAutoUpdate = false;
    texture.matrix.set(...matrix);
    texture.needsUpdate = true;
  }

  setImageLayerTransform(name, index, transform) {
    const composition = this.imageCompositions.get(name);
    if (!composition || !composition.entries[index]) return;
    composition.entries[index].transform = normalizeImageTransform(transform);
    this._redrawComposition(name);
  }

  setImageLayerOpacity(name, index, opacity) {
    const composition = this.imageCompositions.get(name);
    if (!composition || !composition.entries[index]) return;
    const value = Number(opacity);
    composition.entries[index].opacity = Number.isFinite(value)
      ? Math.min(Math.max(value, 0), 1)
      : 1;
    this._redrawComposition(name);
  }

  setImageLayerBlend(name, index, blend) {
    const composition = this.imageCompositions.get(name);
    if (!composition || !composition.entries[index]) return;
    composition.entries[index].blend = normalizeBlendMode(blend);
    this._redrawComposition(name);
  }

  async exportGLB(options = {}) {
    if (!this.modelRoot) {
      throw new Error("Aucun modèle 3D disponible pour l'export");
    }
    await this.modelElementPromise;
    const exporter = new GLTFExporter();
    const binary = options.binary !== false;
    const result = await exporter.parseAsync(this.modelRoot, {
      binary,
      onlyVisible: false,
      embedImages: true,
    });
    if (result instanceof Blob) return result;
    return new Blob([result], {
      type: binary ? "model/gltf-binary" : "model/gltf+json",
    });
  }

  getSurfaceAspect(name) {
    const layout = this.imageLayouts.get(name);
    return layout ? layout.aspect : null;
  }

  getFitTransform(
    name,
    mode = "contain",
    rotation = DEFAULT_IMAGE_TRANSFORM.rotation,
    layerIndex = 0
  ) {
    const layout = this.imageLayouts.get(name);
    if (!layout) {
      return normalizeImageTransform({ ...DEFAULT_IMAGE_TRANSFORM, rotation });
    }
    let aspect = null;
    const composition = this.imageCompositions.get(name);
    if (composition && composition.entries.length) {
      const safeIndex = Math.min(
        Math.max(Number(layerIndex) || 0, 0),
        composition.entries.length - 1
      );
      aspect = composition.entries[safeIndex].aspect;
    }
    if (aspect == null) {
      const texture = this.imageTextures.get(name);
      if (texture) aspect = imageAspectOf(texture.image);
    }
    if (aspect == null) {
      return normalizeImageTransform({ ...DEFAULT_IMAGE_TRANSFORM, rotation });
    }
    const zoom = imageFitZoom(layout, aspect, mode, rotation);
    return normalizeImageTransform({ ...DEFAULT_IMAGE_TRANSFORM, zoom, rotation });
  }

  _restoreBaseMaterial(name, list) {
    for (const material of list) {
      const base = this.baseState.get(material);
      material.map = base ? base.map : null;
      if (base && base.color && material.color) material.color.copy(base.color);
      material.roughness = base ? base.roughness : 0.5;
      material.metalness = base ? base.metalness : 0.0;
      material.envMapIntensity = base ? base.envMapIntensity : 1;
      material.needsUpdate = true;
    }
    for (const mesh of this.meshesByName.get(name) || []) {
      if (this.geometryOwners.get(mesh.geometry) === name) {
        this._restoreGeometryUv(mesh.geometry);
      }
    }
    this.imageLayouts.delete(name);
  }

  _composeImageLayers(entries, layout, backgroundColor, targetCanvas = null) {
    const size = this.compositionSize || 1024;
    const canvas = targetCanvas || document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Contexte 2D indisponible pour composer les calques");
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.fillStyle = backgroundColor || "#ffffff";
    context.fillRect(0, 0, size, size);

    const uSize = Number(layout.uSize) || 1;
    const vSize = Number(layout.vSize) || 1;
    const centerU = Number.isFinite(Number(layout.centerU)) ? Number(layout.centerU) : 0.5;
    const centerV = Number.isFinite(Number(layout.centerV)) ? Number(layout.centerV) : 0.5;

    for (const entry of entries) {
      const image = entry.image;
      if (!image) continue;
      const width = Number(image.naturalWidth || image.width) || 1;
      const height = Number(image.naturalHeight || image.height) || 1;
      const contain = imageContainSize(layout, imageAspectOf(image));
      const transform = normalizeImageTransform(entry.transform);
      const a = contain.u * transform.zoom * (transform.flip_x ? -1 : 1);
      const b = contain.v * transform.zoom * (transform.flip_y ? -1 : 1);
      if (!a || !b) continue;
      const qcU = centerU - transform.offset_x * uSize;
      const qcV = centerV - transform.offset_y * vSize;
      const theta = (transform.rotation * Math.PI) / 180;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const m11 = ((a * size) / width) * cos;
      const m21 = ((-b * size) / height) * sin;
      const m12 = ((-a * size) / width) * sin;
      const m22 = ((b * size) / height) * cos;
      context.save();
      context.globalAlpha = entry.opacity;
      context.globalCompositeOperation = canvasBlendOperation(entry.blend);
      context.setTransform(m11, m12, m21, m22, qcU * size, (1 - qcV) * size);
      context.drawImage(image, -width / 2, -height / 2, width, height);
      context.restore();
    }
    return canvas;
  }

  _redrawComposition(name) {
    const composition = this.imageCompositions.get(name);
    if (!composition) return;
    this._composeImageLayers(
      composition.entries,
      composition.layout,
      composition.backgroundColor,
      composition.canvas
    );
    const texture = this.imageTextures.get(name);
    if (texture) texture.needsUpdate = true;
  }

  _disposeSlotTexture(name) {
    const texture = this.imageTextures.get(name);
    this.imageLayouts.delete(name);
    this.imageCompositions.delete(name);
    if (!texture) return;
    texture.dispose();
    this.imageTextures.delete(name);
  }

  _uvBounds(name) {
    const meshes = this.meshesByName.get(name) || [];
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const mesh of meshes) {
      const attribute = mesh.geometry && mesh.geometry.attributes.uv;
      if (!attribute) continue;
      for (let i = 0; i < attribute.count; i += 1) {
        const u = attribute.getX(i);
        const v = attribute.getY(i);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    if (!Number.isFinite(minU) || !Number.isFinite(minV)) return null;
    return { minU, minV, maxU, maxV };
  }

  _rememberGeometryUv(geometry) {
    if (!geometry || this.originalUv.has(geometry)) return;
    this.originalUv.set(geometry, geometry.getAttribute("uv") || null);
    this.projectedGeometries.add(geometry);
  }

  _restoreGeometryUv(geometry) {
    if (!geometry) return;
    if (this.originalUv.has(geometry)) {
      const original = this.originalUv.get(geometry);
      if (original) geometry.setAttribute("uv", original);
      else geometry.deleteAttribute("uv");
      this.originalUv.delete(geometry);
    }
    this.geometryOwners.delete(geometry);
    this.projectedGeometries.delete(geometry);
  }

  _claimGeometry(mesh, name) {
    const geometry = mesh.geometry;
    if (!geometry) return null;
    const owner = this.geometryOwners.get(geometry);
    if (owner && owner !== name) {
      const clone = geometry.clone();
      const original = this.originalUv.has(geometry)
        ? this.originalUv.get(geometry)
        : geometry.getAttribute("uv") || null;
      if (original) clone.setAttribute("uv", original);
      else clone.deleteAttribute("uv");
      mesh.geometry = clone;
      this.originalUv.set(clone, original);
      this.projectedGeometries.add(clone);
      this.geometryOwners.set(clone, name);
      return clone;
    }
    this.geometryOwners.set(geometry, name);
    return geometry;
  }

  _resolveProjectionMode(meshes, projection) {
    if (["uv", "top", "dome", "front", "side"].includes(projection)) return projection;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let total = 0;
    const normalMatrix = new THREE.Matrix3();
    const normal = new THREE.Vector3();
    for (const mesh of meshes) {
      const attribute = mesh.geometry && mesh.geometry.attributes.normal;
      if (!attribute) continue;
      normalMatrix.getNormalMatrix(mesh.matrixWorld);
      for (let i = 0; i < attribute.count; i += 1) {
        normal.fromBufferAttribute(attribute, i).applyMatrix3(normalMatrix).normalize();
        nx += Math.abs(normal.x);
        ny += Math.abs(normal.y);
        nz += Math.abs(normal.z);
      }
      total += attribute.count;
    }
    if (!total) return "uv";
    const sum = nx + ny + nz || 1;
    const dominant = Math.max(nx, ny, nz);
    if (dominant / sum < 0.7) return "uv";
    if (dominant === ny) return "top";
    if (dominant === nz) return "front";
    return "side";
  }

  _worldBounds(meshes) {
    const vertex = new THREE.Vector3();
    const box = new THREE.Box3();
    for (const mesh of meshes) {
      const position = mesh.geometry && mesh.geometry.attributes.position;
      if (!position) continue;
      for (let i = 0; i < position.count; i += 1) {
        vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        box.expandByPoint(vertex);
      }
    }
    return box;
  }

  _applyDomeProjection(name, meshes) {
    const box = this._worldBounds(meshes);
    if (box.isEmpty()) return false;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radiusX = size.x / 2;
    const radiusZ = size.z / 2;
    const height = size.y;
    if (
      radiusX <= 1e-6 ||
      radiusZ <= 1e-6 ||
      height <= Math.max(radiusX, radiusZ) * 0.05
    ) {
      return false;
    }
    const frame = {
      centerX: center.x,
      centerZ: center.z,
      baseY: box.min.y,
      height,
      radiusX,
      radiusZ,
    };
    const vertex = new THREE.Vector3();
    const entries = [];
    let maxAbsU = 0;
    let maxAbsV = 0;
    for (const mesh of meshes) {
      const position = mesh.geometry && mesh.geometry.attributes.position;
      if (!position) continue;
      const raw = new Float32Array(position.count * 2);
      for (let i = 0; i < position.count; i += 1) {
        vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        const projected = domeUvPoint(vertex, frame);
        raw[i * 2] = projected.u;
        raw[i * 2 + 1] = projected.v;
        maxAbsU = Math.max(maxAbsU, Math.abs(projected.u));
        maxAbsV = Math.max(maxAbsV, Math.abs(projected.v));
      }
      entries.push({ mesh, raw });
    }
    if (!entries.length || maxAbsU <= 1e-9 || maxAbsV <= 1e-9) return false;
    const maxAbs = Math.max(maxAbsU, maxAbsV);
    const span = maxAbs * 2;
    this.imageLayouts.set(name, {
      uSize: maxAbsU / maxAbs,
      vSize: maxAbsV / maxAbs,
      centerU: 0.5,
      centerV: 0.5,
      aspect: maxAbsU / maxAbsV,
    });
    for (const entry of entries) {
      const { mesh, raw } = entry;
      const position = mesh.geometry.attributes.position;
      this._rememberGeometryUv(mesh.geometry);
      const uvs = new Float32Array(position.count * 2);
      for (let i = 0; i < position.count; i += 1) {
        uvs[i * 2] = 0.5 + raw[i * 2] / span;
        uvs[i * 2 + 1] = 0.5 + raw[i * 2 + 1] / span;
      }
      mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    }
    return true;
  }

  _applyProjection(name, projection) {
    const meshes = this.meshesByName.get(name) || [];
    if (!meshes.length || !this.modelRoot) return;
    this.modelRoot.updateMatrixWorld(true);
    this.imageLayouts.delete(name);
    for (const mesh of meshes) {
      if (this.geometryOwners.get(mesh.geometry) === name) {
        this._restoreGeometryUv(mesh.geometry);
      }
    }
    const targets = [];
    for (const mesh of meshes) {
      if (this._claimGeometry(mesh, name)) targets.push(mesh);
    }
    if (!targets.length) return;
    let mode = this._resolveProjectionMode(targets, projection);
    if (mode === "uv") {
      const bounds = this._uvBounds(name);
      if (bounds) {
        const spanU = bounds.maxU - bounds.minU;
        const spanV = bounds.maxV - bounds.minV;
        if (spanU > 1e-6 && spanV > 1e-6) {
          this.imageLayouts.set(name, {
            uSize: spanU,
            vSize: spanV,
            centerU: (bounds.minU + bounds.maxU) / 2,
            centerV: (bounds.minV + bounds.maxV) / 2,
            aspect: spanU / spanV,
          });
        }
      }
      return;
    }
    if (mode === "dome") {
      if (this._applyDomeProjection(name, targets)) return;
      mode = "top";
    }

    const vertex = new THREE.Vector3();
    const box = this._worldBounds(targets);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const width = Math.max(size.x, 1e-6);
    const height = Math.max(size.y, 1e-6);
    const depth = Math.max(size.z, 1e-6);
    const surfaceWidth = mode === "top" ? width : mode === "front" ? width : depth;
    const surfaceHeight = mode === "top" ? depth : mode === "front" ? height : height;
    const side = Math.max(surfaceWidth, surfaceHeight);
    const uSize = surfaceWidth / side;
    const vSize = surfaceHeight / side;
    this.imageLayouts.set(name, {
      uSize,
      vSize,
      centerU: 0.5,
      centerV: 0.5,
      aspect: surfaceWidth / surfaceHeight,
    });

    for (const mesh of targets) {
      const position = mesh.geometry && mesh.geometry.attributes.position;
      if (!position) continue;
      this._rememberGeometryUv(mesh.geometry);
      const uvs = new Float32Array(position.count * 2);
      for (let i = 0; i < position.count; i += 1) {
        vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        let uNorm;
        let vNorm;
        if (mode === "top") {
          uNorm = (vertex.x - box.min.x) / width;
          vNorm = (box.max.z - vertex.z) / depth;
        } else if (mode === "front") {
          uNorm = (vertex.x - box.min.x) / width;
          vNorm = (vertex.y - box.min.y) / height;
        } else {
          uNorm = (box.max.z - vertex.z) / depth;
          vNorm = (vertex.y - box.min.y) / height;
        }
        uvs[i * 2] = 0.5 + (uNorm - 0.5) * uSize;
        uvs[i * 2 + 1] = 0.5 + (vNorm - 0.5) * vSize;
      }
      mesh.geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    }
  }

  _loadImage(url) {
    if (this.imageCache.has(url)) return Promise.resolve(this.imageCache.get(url));
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        this.imageCache.set(url, image);
        resolve(image);
      };
      image.onerror = () => reject(new Error("Impossible de charger l'image"));
      image.src = url;
    });
  }

  _createCanvasTexture(canvas) {
    const texture = new THREE.Texture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.matrixAutoUpdate = false;
    texture.needsUpdate = true;
    return texture;
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    window.removeEventListener("resize", this._onResize);
    this.clearModelElements();
    this._clearModel();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
