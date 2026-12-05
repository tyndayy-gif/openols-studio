import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

interface Surface3DProps {
  physMatrix: number[][];
  oriMatrix: number[][];
  xValues: number[];
  yValues: number[];
  xLabel: string;
  yLabel: string;
  zLabel: string;
  showOriWireframe: boolean;
}

function heatColor(norm: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.25) {
    const k = t / 0.25;
    return [0.08 * (1 - k) + 0.05 * k, 0.25 * (1 - k) + 0.72 * k, 0.92];
  }
  if (t < 0.5) {
    const k = (t - 0.25) / 0.25;
    return [0.05 * (1 - k) + 0.16 * k, 0.72 * (1 - k) + 0.86 * k, 0.92 * (1 - k) + 0.35 * k];
  }
  if (t < 0.75) {
    const k = (t - 0.5) / 0.25;
    return [0.16 * (1 - k) + 0.96 * k, 0.86 * (1 - k) + 0.68 * k, 0.35 * (1 - k) + 0.1 * k];
  }
  const k = (t - 0.75) / 0.25;
  return [0.96 * (1 - k) + 0.95 * k, 0.68 * (1 - k) + 0.18 * k, 0.1 * (1 - k) + 0.16 * k];
}

function canUseWebGL2(): boolean {
  try {
    const testCanvas = document.createElement('canvas');
    const gl2 = testCanvas.getContext('webgl2');
    return Boolean(gl2);
  } catch {
    return false;
  }
}

/**
 * Hardware-independent interactive 3D surface renderer on HTML5 2D Canvas.
 * Runs at 60 FPS on GPUs without WebGL2 (e.g. Intel HD D3D9Ex / RDP / VMs).
 */
const CanvasSurface3DFallback: React.FC<Surface3DProps> = ({
  physMatrix,
  oriMatrix,
  showOriWireframe,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const camRef = useRef({
    yaw: -0.68,
    pitch: 0.52,
    zoom: 1.0,
    panX: 0,
    panY: 18,
  });
  const dragRef = useRef<{
    active: boolean;
    mode: 'rotate' | 'pan';
    lastX: number;
    lastY: number;
  }>({ active: false, mode: 'rotate', lastX: 0, lastY: 0 });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const obs = new ResizeObserver(() => setTick((n) => n + 1));
    obs.observe(canvas);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rows = physMatrix.length;
    const cols = rows > 0 ? physMatrix[0].length : 0;
    if (rows === 0 || cols === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(280, canvas.clientWidth || 520);
    const h = Math.max(240, canvas.clientHeight || 380);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#090d14';
    ctx.fillRect(0, 0, w, h);

    let zMin = Infinity;
    let zMax = -Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v1 = physMatrix[r][c];
        const v2 = oriMatrix[r]?.[c] ?? v1;
        if (v1 < zMin) zMin = v1;
        if (v2 < zMin) zMin = v2;
        if (v1 > zMax) zMax = v1;
        if (v2 > zMax) zMax = v2;
      }
    }
    const zSpan = Math.max(1e-6, zMax - zMin);
    const maxHeight = 5.0;

    const { yaw, pitch, zoom, panX, panY } = camRef.current;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const scale = Math.min(w, h) * 0.068 * zoom;
    const cx = w * 0.5 + panX;
    const cy = h * 0.58 + panY;
    const camDist = 24;

    const project = (x: number, y: number, z: number): { sx: number; sy: number; depth: number } => {
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      const ry = y * cosP - rz * sinP;
      const depth = y * sinP + rz * cosP + camDist;
      const persp = camDist / Math.max(4, depth);
      return {
        sx: cx + rx * scale * persp,
        sy: cy - ry * scale * persp,
        depth,
      };
    };

    // Draw 3D base floor grid
    ctx.strokeStyle = '#1b2840';
    ctx.lineWidth = 1;
    const gridSteps = 8;
    for (let i = 0; i <= gridSteps; i++) {
      const g = (i / gridSteps - 0.5) * 10;
      const p1 = project(-5, 0, g);
      const p2 = project(5, 0, g);
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();

      const q1 = project(g, 0, -5);
      const q2 = project(g, 0, 5);
      ctx.beginPath();
      ctx.moveTo(q1.sx, q1.sy);
      ctx.lineTo(q2.sx, q2.sy);
      ctx.stroke();
    }

    const effRows = Math.max(2, rows);
    const effCols = Math.max(2, cols);

    const buildProjectedGrid = (mat: number[][]) => {
      const pts: { sx: number; sy: number; depth: number; norm: number }[][] = [];
      for (let r = 0; r < effRows; r++) {
        const srcR = Math.min(rows - 1, r);
        const wz = (r / (effRows - 1) - 0.5) * 10.0;
        const rowPts: { sx: number; sy: number; depth: number; norm: number }[] = [];
        for (let c = 0; c < effCols; c++) {
          const srcC = Math.min(cols - 1, c);
          const wx = (c / (effCols - 1) - 0.5) * 10.0;
          const val = mat[srcR]?.[srcC] ?? zMin;
          const norm = (val - zMin) / zSpan;
          const wy = 0.2 + norm * maxHeight;
          const pr = project(wx, wy, wz);
          rowPts.push({ ...pr, norm });
        }
        pts.push(rowPts);
      }
      return pts;
    };

    const modPts = buildProjectedGrid(physMatrix);
    const oriPts = showOriWireframe ? buildProjectedGrid(oriMatrix) : null;

    interface QuadItem {
      depth: number;
      r: number;
      c: number;
    }
    const quads: QuadItem[] = [];
    for (let r = 0; r < effRows - 1; r++) {
      for (let c = 0; c < effCols - 1; c++) {
        const avgDepth =
          (modPts[r][c].depth +
            modPts[r][c + 1].depth +
            modPts[r + 1][c + 1].depth +
            modPts[r + 1][c].depth) *
          0.25;
        quads.push({ depth: avgDepth, r, c });
      }
    }
    // Painter's algorithm: back-to-front
    quads.sort((a, b) => b.depth - a.depth);

    for (const q of quads) {
      const p00 = modPts[q.r][q.c];
      const p01 = modPts[q.r][q.c + 1];
      const p11 = modPts[q.r + 1][q.c + 1];
      const p10 = modPts[q.r + 1][q.c];

      const avgNorm = (p00.norm + p01.norm + p11.norm + p10.norm) * 0.25;
      const slopeShade = Math.max(0.72, Math.min(1.18, 0.95 + (p01.norm - p10.norm) * 0.35));
      const [cr, cg, cb] = heatColor(avgNorm);
      const rr = Math.min(255, Math.round(cr * 255 * slopeShade));
      const gg = Math.min(255, Math.round(cg * 255 * slopeShade));
      const bb = Math.min(255, Math.round(cb * 255 * slopeShade));

      ctx.fillStyle = `rgb(${rr}, ${gg}, ${bb})`;
      ctx.strokeStyle = 'rgba(11, 18, 32, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p00.sx, p00.sy);
      ctx.lineTo(p01.sx, p01.sy);
      ctx.lineTo(p11.sx, p11.sy);
      ctx.lineTo(p10.sx, p10.sy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Draw ORI stock wireframe overlay on top
    if (oriPts) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
      ctx.lineWidth = 1.25;
      for (let r = 0; r < effRows; r++) {
        ctx.beginPath();
        for (let c = 0; c < effCols; c++) {
          const p = oriPts[r][c];
          if (c === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.stroke();
      }
      for (let c = 0; c < effCols; c++) {
        ctx.beginPath();
        for (let r = 0; r < effRows; r++) {
          const p = oriPts[r][c];
          if (r === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.stroke();
      }
    }
  }, [physMatrix, oriMatrix, showOriWireframe, tick]);

  return (
    <canvas
      ref={canvasRef}
      className="surface3d-canvas"
      style={{ cursor: 'grab' }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        dragRef.current = {
          active: true,
          mode: e.button === 2 || e.shiftKey ? 'pan' : 'rotate',
          lastX: e.clientX,
          lastY: e.clientY,
        };
      }}
      onMouseMove={(e) => {
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.lastX;
        const dy = e.clientY - dragRef.current.lastY;
        dragRef.current.lastX = e.clientX;
        dragRef.current.lastY = e.clientY;
        if (dragRef.current.mode === 'rotate') {
          camRef.current.yaw += dx * 0.01;
          camRef.current.pitch = Math.max(-0.15, Math.min(1.42, camRef.current.pitch + dy * 0.008));
        } else {
          camRef.current.panX += dx;
          camRef.current.panY += dy;
        }
        setTick((n) => n + 1);
      }}
      onMouseUp={() => {
        dragRef.current.active = false;
      }}
      onMouseLeave={() => {
        dragRef.current.active = false;
      }}
      onWheel={(e) => {
        const factor = e.deltaY < 0 ? 1.1 : 0.91;
        camRef.current.zoom = Math.max(0.45, Math.min(2.8, camRef.current.zoom * factor));
        setTick((n) => n + 1);
      }}
    />
  );
};

export const Surface3D: React.FC<Surface3DProps> = (props) => {
  const { physMatrix, oriMatrix, xLabel, yLabel, zLabel, showOriWireframe } = props;
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [useFallback, setUseFallback] = useState<boolean>(() => !canUseWebGL2());

  useEffect(() => {
    if (useFallback) return;
    const container = mountRef.current;
    if (!container) return;

    const rows = physMatrix.length;
    const cols = rows > 0 ? physMatrix[0].length : 0;
    if (rows === 0 || cols === 0) return;

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(260, container.clientHeight);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setUseFallback(true);
      return;
    }

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x090d14);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 200);
    camera.position.set(11.5, 9.5, 13.5);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 1.8, 0);

    const grid = new THREE.GridHelper(12, 12, 0x26354d, 0x151e2e);
    scene.add(grid);

    const ambient = new THREE.AmbientLight(0xffffff, 0.85);
    scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.65);
    dirLight.position.set(8, 16, 10);
    scene.add(dirLight);

    let zMin = Infinity;
    let zMax = -Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v1 = physMatrix[r][c];
        const v2 = oriMatrix[r]?.[c] ?? v1;
        if (v1 < zMin) zMin = v1;
        if (v2 < zMin) zMin = v2;
        if (v1 > zMax) zMax = v1;
        if (v2 > zMax) zMax = v2;
      }
    }
    const zSpan = Math.max(1e-6, zMax - zMin);
    const maxHeight = 5.2;

    const buildSurfaceGeometry = (mat: number[][], isOri: boolean) => {
      const effRows = Math.max(2, rows);
      const effCols = Math.max(2, cols);
      const positions = new Float32Array(effRows * effCols * 3);
      const colors = new Float32Array(effRows * effCols * 3);
      const indices: number[] = [];

      for (let r = 0; r < effRows; r++) {
        const srcR = Math.min(rows - 1, r);
        const zCoord = (r / (effRows - 1) - 0.5) * 10.0;
        for (let c = 0; c < effCols; c++) {
          const srcC = Math.min(cols - 1, c);
          const xCoord = (c / (effCols - 1) - 0.5) * 10.0;
          const val = mat[srcR]?.[srcC] ?? zMin;
          const norm = (val - zMin) / zSpan;
          const yCoord = 0.25 + norm * maxHeight;

          const idx = (r * effCols + c) * 3;
          positions[idx] = xCoord;
          positions[idx + 1] = yCoord;
          positions[idx + 2] = zCoord;

          if (isOri) {
            colors[idx] = 0.22;
            colors[idx + 1] = 0.88;
            colors[idx + 2] = 0.98;
          } else {
            const [cr, cg, cb] = heatColor(norm);
            colors[idx] = cr;
            colors[idx + 1] = cg;
            colors[idx + 2] = cb;
          }
        }
      }

      for (let r = 0; r < effRows - 1; r++) {
        for (let c = 0; c < effCols - 1; c++) {
          const a = r * effCols + c;
          const b = r * effCols + (c + 1);
          const d = (r + 1) * effCols + c;
          const e = (r + 1) * effCols + (c + 1);
          indices.push(a, d, b);
          indices.push(b, d, e);
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.setIndex(indices);
      geom.computeVertexNormals();
      return geom;
    };

    const modGeom = buildSurfaceGeometry(physMatrix, false);
    const modMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.42,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const modMesh = new THREE.Mesh(modGeom, modMat);
    scene.add(modMesh);

    const modWireMat = new THREE.MeshBasicMaterial({
      color: 0x0b1220,
      wireframe: true,
      transparent: true,
      opacity: 0.45,
    });
    const modWire = new THREE.Mesh(modGeom, modWireMat);
    scene.add(modWire);

    let oriGeom: THREE.BufferGeometry | null = null;
    let oriMat: THREE.MeshBasicMaterial | null = null;
    if (showOriWireframe) {
      oriGeom = buildSurfaceGeometry(oriMatrix, true);
      oriMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        wireframe: true,
        transparent: true,
        opacity: 0.6,
      });
      const oriMesh = new THREE.Mesh(oriGeom, oriMat);
      scene.add(oriMesh);
    }

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      if (!container) return;
      const w = Math.max(240, container.clientWidth);
      const h = Math.max(220, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObs = new ResizeObserver(onResize);
    resizeObs.observe(container);
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(animId);
      resizeObs.disconnect();
      window.removeEventListener('resize', onResize);
      controls.dispose();
      modGeom.dispose();
      modMat.dispose();
      modWireMat.dispose();
      if (oriGeom) oriGeom.dispose();
      if (oriMat) oriMat.dispose();
      renderer.dispose();
    };
  }, [physMatrix, oriMatrix, showOriWireframe, useFallback]);

  return (
    <div className="surface3d-wrapper">
      {useFallback ? (
        <CanvasSurface3DFallback {...props} />
      ) : (
        <div ref={mountRef} className="surface3d-canvas" />
      )}
      <div className="surface3d-hud">
        <span className="hud-tag">X: {xLabel}</span>
        <span className="hud-tag">Y: {yLabel}</span>
        <span className="hud-tag">Z: {zLabel}</span>
        <span className="hud-hint">ЛКМ: вращение • Колесо: масштаб • ПКМ: панорама</span>
      </div>
    </div>
  );
};
