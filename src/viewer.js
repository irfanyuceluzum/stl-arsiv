// 3D önizleme ve küçük resim üretimi (three.js). Çok parçalı figürler tek geometride birleşir;
// çok büyük modeller seyreltilir (eski uygulamadaki gibi, kalan üçgenler büyütülerek yüzey kapalı görünür).
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { invoke } from "@tauri-apps/api/core";
import { stlListesi, stlSec, BUTCE } from "./rules.js";

export const UCGEN_HEDEF = 4_000_000;

/** STL baytlarından konum dizisi. `adim` > 1 ise her `adim` üçgenden yaklaşık biri alınır. */
export function stlPositions(buffer, adim = 1) {
  const boy = buffer.byteLength;
  const dv = new DataView(buffer);
  const n = boy >= 84 ? dv.getUint32(80, true) : 0;
  if (boy >= 84 && 84 + n * 50 === boy) {
    const out = new Float32Array(Math.ceil((n / adim) * 1.05 + 64) * 9);
    const buyut = adim > 1 ? Math.min(Math.sqrt(adim) * 1.6, 7) : 1;
    const esik = 1 / adim;
    let tohum = 1234567;
    const rastgele = () => {
      tohum ^= tohum << 13;
      tohum ^= tohum >>> 17;
      tohum ^= tohum << 5;
      return (tohum >>> 0) / 4294967296;
    };
    const v = new Float32Array(9);
    let o = 0;
    for (let i = 0; i < n; i++) {
      if (adim > 1 && rastgele() >= esik) continue;
      if (o + 9 > out.length) break;
      const b = 84 + i * 50 + 12;
      for (let j = 0; j < 9; j++) v[j] = dv.getFloat32(b + j * 4, true);
      if (buyut !== 1) {
        const cx = (v[0] + v[3] + v[6]) / 3,
          cy = (v[1] + v[4] + v[7]) / 3,
          cz = (v[2] + v[5] + v[8]) / 3;
        for (let j = 0; j < 9; j += 3) {
          v[j] = cx + (v[j] - cx) * buyut;
          v[j + 1] = cy + (v[j + 1] - cy) * buyut;
          v[j + 2] = cz + (v[j + 2] - cz) * buyut;
        }
      }
      out.set(v, o);
      o += 9;
    }
    return out.subarray(0, o);
  }
  if (boy > 300 * 1048576) return new Float32Array(0);
  const text = new TextDecoder().decode(buffer);
  const rx = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  const v = [];
  let m,
    k = 0;
  while ((m = rx.exec(text))) {
    if (Math.floor(k / 3) % adim === 0) v.push(+m[1], +m[2], +m[3]);
    k++;
  }
  return new Float32Array(v);
}

/** Tahmini üçgen sayısı (binary STL: (boyut-84)/50). */
const tahminiUcgen = (boyut) => Math.max(0, (boyut - 84) / 50);

/**
 * Figürün seçilen STL'lerini okuyup tek geometri yapar.
 * opts: { butce, ucgen, durum(metin), iptal() }
 */
export async function loadFigure(f, files, opts = {}) {
  const secilen = stlSec(stlListesi(f, files), opts.butce || BUTCE);
  if (!secilen.length) throw new Error("Bu figürde STL dosyası yok.");
  const toplamUcgen = secilen.reduce((t, x) => t + tahminiUcgen(x.boyut), 0);
  const adim = Math.max(1, Math.ceil(toplamUcgen / (opts.ucgen || UCGEN_HEDEF)));
  const parcalar = [];
  for (let i = 0; i < secilen.length; i++) {
    if (opts.iptal?.()) return null;
    opts.durum?.(`Okunuyor ${i + 1}/${secilen.length}: ${secilen[i].ad.split("/").pop()}`);
    const buf = await invoke("read_file", { id: f.id, inner: secilen[i].yol });
    parcalar.push(stlPositions(buf, adim));
  }
  const toplam = parcalar.reduce((t, p) => t + p.length, 0);
  if (!toplam) throw new Error("STL dosyaları okunamadı ya da boş.");
  const pos = new Float32Array(toplam);
  let o = 0;
  for (const p of parcalar) {
    pos.set(p, o);
    o += p.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  geo.userData = { parca: secilen.length, seyreltme: adim };
  return geo;
}

/** Hangi eksen yukarı: Y, Z'nin 1.6 katından uzun ve X'ten uzunsa Y; değilse Z. */
export function autoAxis(geo) {
  geo.computeBoundingBox();
  const s = new THREE.Vector3();
  geo.boundingBox.getSize(s);
  return s.y > s.z * 1.6 && s.y > s.x ? "y" : "z";
}

/** Geometriyi verilen eksen yukarı bakacak şekilde döndürülmüş, tabana oturtulmuş bir grup olarak hazırlar. */
function placed(geo, axis, material) {
  const mesh = new THREE.Mesh(geo, material);
  if (axis === "z") mesh.rotation.x = -Math.PI / 2;
  else if (axis === "x") mesh.rotation.z = Math.PI / 2;
  const group = new THREE.Group();
  group.add(mesh);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  const c = new THREE.Vector3();
  box.getCenter(c);
  mesh.position.set(-c.x, -box.min.y, -c.z);
  group.updateMatrixWorld(true);
  group.userData.axis = axis;
  group.userData.box = new THREE.Box3().setFromObject(group);
  return group;
}

function makeScene() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 1.5));
  for (const [x, y, z, i] of [
    [1, 1.6, 1.2, 2.0],
    [-1.2, 0.8, -1, 0.7],
    [0, -1, 0.5, 0.3],
  ]) {
    const l = new THREE.DirectionalLight(0xffffff, i);
    l.position.set(x, y, z);
    scene.add(l);
  }
  return scene;
}

const material = () => new THREE.MeshStandardMaterial({ color: 0xc4c8d0, roughness: 0.6, metalness: 0.05 });

function frame(camera, box, controls, rot = 0.38) {
  const size = new THREE.Vector3();
  box.getSize(size);
  const target = new THREE.Vector3(0, size.y / 2, 0);
  const r = size.length() / 2 || 1;
  const fov = (camera.fov * Math.PI) / 180;
  const dist = (r / Math.sin(fov / 2)) * (camera.aspect < 1 ? 1 / camera.aspect : 1) * 0.92;
  const dir = new THREE.Vector3(Math.sin(rot), 0.28, Math.cos(rot)).normalize();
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

// ---- Önizleme görseli (kart için) ----
let thumb = null;
export function renderPreview(geo, axis = autoAxis(geo), w = 480, h = 600) {
  if (!thumb) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    thumb = { renderer, scene: makeScene(), camera: new THREE.PerspectiveCamera(32, 1, 0.1, 1000), mat: material() };
  }
  const { renderer, scene, camera, mat } = thumb;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  const g = placed(geo, axis, mat);
  scene.add(g);
  frame(camera, g.userData.box, null, -0.38);
  renderer.setClearColor(0x000000, 0);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/png");
  scene.remove(g);
  return url;
}

// ---- Etkileşimli görüntüleyici ----
export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    this.scene = makeScene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.mat = material();
    this.group = null;
    this.grid = null;
    this.geo = null;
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
    const w = this.container.clientWidth || 1,
      h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  show(geo, axis = autoAxis(geo)) {
    if (this.geo && this.geo !== geo) this.geo.dispose();
    this.geo = geo;
    this.setAxis(axis);
  }

  get axis() {
    return this.group?.userData.axis;
  }

  setAxis(axis) {
    if (this.group) this.scene.remove(this.group);
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
    }
    this.group = placed(this.geo, axis, this.mat);
    this.scene.add(this.group);
    const size = new THREE.Vector3();
    this.group.userData.box.getSize(size);
    const r = Math.max(size.x, size.z) / 2 || 1;
    const step = r > 100 ? 50 : r > 20 ? 10 : 5; // mm ölçekli ızgara
    const span = Math.ceil((r * 3) / step) * step;
    this.grid = new THREE.GridHelper(span, span / step, 0x5b6475, 0x343a46);
    this.scene.add(this.grid);
    frame(this.camera, this.group.userData.box, this.controls);
  }

  /** Şu anki görünümden önizleme görseli. */
  snapshot(w = 480, h = 600) {
    const old = { w: this.container.clientWidth, h: this.container.clientHeight };
    this.grid.visible = false;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL("image/png");
    this.grid.visible = true;
    this.renderer.setSize(old.w, old.h);
    this.resize();
    return url;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.geo?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
