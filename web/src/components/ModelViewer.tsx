"use client";
// Client-side 3D preview (three.js). Shows the file exactly as uploaded; reports its size in mm.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { ThreeMFLoader } from "three/examples/jsm/loaders/3MFLoader.js";

export type Dims = [number, number, number];

function parse(buffer: ArrayBuffer, type: string): THREE.Object3D {
  if (type === "stl") {
    const geom = new STLLoader().parse(buffer);
    geom.computeVertexNormals();
    return new THREE.Mesh(geom);
  }
  if (type === "obj") return new OBJLoader().parse(new TextDecoder().decode(buffer));
  if (type === "3mf") return new ThreeMFLoader().parse(buffer);
  throw new Error(`can't preview .${type}`);
}

export default function ModelViewer({
  data, fileType, onDims, height = 320,
}: { data: ArrayBuffer | null; fileType: string; onDims?: (d: Dims) => void; height?: number }) {
  const mount = useRef<HTMLDivElement>(null);
  const message = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = mount.current;
    if (!el || !data) return;
    let object: THREE.Object3D;
    try {
      object = parse(data, fileType);
      if (message.current) message.current.textContent = "";
    } catch (e) {
      // Shown without React state: a preview failure doesn't stop the upload.
      if (message.current) message.current.textContent = `No preview: ${e instanceof Error ? e.message : "unreadable"}`;
      return;
    }
    const material = new THREE.MeshStandardMaterial({ color: 0x3b82f6, metalness: 0.1, roughness: 0.6 });
    object.traverse((o) => {
      if (o instanceof THREE.Mesh && fileType !== "3mf") o.material = material;
    });
    // Slicers use Z-up; three.js uses Y-up.
    object.rotation.x = -Math.PI / 2;
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    // Report in model axes (X, Y, Z) = three (x, z, y) after the rotation.
    onDims?.([size.x, size.z, size.y]);
    const center = box.getCenter(new THREE.Vector3());
    object.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf8fafc);
    scene.add(object);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 2, 1.5);
    scene.add(sun);
    const radius = Math.max(size.x, size.y, size.z, 1);
    const grid = new THREE.GridHelper(radius * 2, 10, 0xcbd5e1, 0xe2e8f0);
    scene.add(grid);

    const camera = new THREE.PerspectiveCamera(40, el.clientWidth / height, radius / 100, radius * 100);
    camera.position.set(radius * 1.4, radius * 1.1, radius * 1.6);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, height);
    el.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, size.y / 2, 0);
    controls.update();

    let frame = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(loop);
    };
    loop();
    const onResize = () => {
      camera.aspect = el.clientWidth / height;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, height);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
      material.dispose();
      object.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      el.removeChild(renderer.domElement);
    };
  }, [data, fileType, height, onDims]);

  return (
    <div className="relative w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-50" style={{ height }}>
      <div ref={mount} className="h-full w-full" />
      {!data && <div className="absolute inset-0 grid place-items-center text-sm text-slate-500">Loading preview…</div>}
      <div ref={message} className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-slate-500 empty:hidden" />
    </div>
  );
}
