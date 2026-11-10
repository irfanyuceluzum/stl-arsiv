// 3D önizleme ve küçük resim üretimi (three.js)
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

const loader = new STLLoader();

export function parseStl(buffer) {
  const geo = loader.parse(buffer);
  // Arşivde gösterilen ölçüler: dosyanın kendi eksenlerinde, mm.
  geo.computeBoundingBox();
  const size = new THREE.Vector3();
  geo.boundingBox.getSize(size);
  geo.userData.dims = { dx: size.x, dy: size.y, dz: size.z, triangles: geo.getAttribute("position").count / 3 };
  // STL dosyaları genelde Z-yukarı; three.js Y-yukarı kullanır.
  geo.rotateX(-Math.PI / 2);
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  const c = new THREE.Vector3();
  box.getCenter(c);
  geo.translate(-c.x, -box.min.y, -c.z); // tabana oturt, ortala
  // Dosyadaki normaller çoğu zaman sıfır ya da hatalı; üçgenlerden yeniden hesapla.
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function makeScene() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(1, 1.6, 1.2);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9fc4ff, 0.8);
  rim.position.set(-1.2, 0.6, -1);
  scene.add(rim);
  return scene;
}

const material = () =>
  new THREE.MeshStandardMaterial({ color: 0xc8ccd4, roughness: 0.55, metalness: 0.08, flatShading: false });

function frame(camera, geo, controls) {
  const r = geo.boundingSphere.radius || 1;
  const h = geo.boundingBox.max.y - geo.boundingBox.min.y;
  const target = new THREE.Vector3(0, h / 2, 0);
  const dist = r / Math.sin((camera.fov * Math.PI) / 360) * 1.05;
  const dir = new THREE.Vector3(1, 0.75, 1.15).normalize();
  camera.position.copy(target).addScaledVector(dir, dist);
  camera.near = dist / 100;
  camera.far = dist * 100;
  camera.updateProjectionMatrix();
  camera.lookAt(target);
  if (controls) {
    controls.target.copy(target);
    controls.update();
  }
}

// ---- Küçük resim ----
let thumbCtx = null;
export function renderThumbnail(geo, size = 320) {
  if (!thumbCtx) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(size, size);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material());
    scene.add(mesh);
    thumbCtx = { renderer, scene, camera, mesh };
  }
  const { renderer, scene, camera, mesh } = thumbCtx;
  mesh.geometry = geo;
  frame(camera, geo);
  renderer.setClearColor(0x000000, 0);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/png");
  mesh.geometry = new THREE.BufferGeometry();
  return url;
}

// ---- Etkileşimli görüntüleyici ----
export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = makeScene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material());
    this.scene.add(this.mesh);
    this.grid = null;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();

    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  show(geo) {
    this.mesh.geometry.dispose();
    this.mesh.geometry = geo;
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
    }
    const r = geo.boundingSphere.radius || 1;
    const step = r > 100 ? 50 : r > 20 ? 10 : 5; // mm ölçekli ızgara
    const span = Math.ceil((r * 3) / step) * step;
    this.grid = new THREE.GridHelper(span, span / step, 0x5b6475, 0x343a46);
    this.scene.add(this.grid);
    frame(this.camera, geo, this.controls);
  }

  clear() {
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.BufferGeometry();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
