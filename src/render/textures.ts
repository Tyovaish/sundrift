import * as THREE from 'three';
import { BIOME_PALETTES } from '../core/constants';
import { SeededRng } from '../core/rng';
import type { BiomeType } from '../core/types';

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Generates a warm painterly lo-fi surface texture for a planet biome.
 */
export function createPlanetTexture(biome: BiomeType, seed: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRng(seed);
  const palette = BIOME_PALETTES[biome];

  // Base gradient
  const baseGrad = ctx.createLinearGradient(0, 0, size, size);
  baseGrad.addColorStop(0, palette.primary);
  baseGrad.addColorStop(0.55, palette.secondary);
  baseGrad.addColorStop(1, palette.primary);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, size);

  if (biome === 'amber_gas') {
    // Flowing horizontal sunset gas bands
    const bandCount = 14;
    for (let i = 0; i < bandCount; i++) {
      const y = (i / bandCount) * size + rng.range(-8, 8);
      const h = rng.range(10, 30);
      const color = i % 3 === 0 ? palette.accent : i % 2 === 0 ? palette.primary : palette.secondary;
      const g = ctx.createLinearGradient(0, y - h * 0.5, 0, y + h * 0.5);
      g.addColorStop(0, rgba(color, 0));
      g.addColorStop(0.5, rgba(color, rng.range(0.32, 0.65)));
      g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, y - h * 0.5, size, h);
    }

    // Subtle wavy jetstreams
    for (let i = 0; i < 6; i++) {
      const baseY = rng.range(24, size - 24);
      const amp = rng.range(4, 12);
      const freq = rng.range(0.02, 0.05);
      const phase = rng.range(0, Math.PI * 2);
      ctx.beginPath();
      for (let x = 0; x <= size; x += 8) {
        const yy = baseY + Math.sin(x * freq + phase) * amp;
        if (x === 0) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.strokeStyle = rgba(palette.accent, rng.range(0.18, 0.38));
      ctx.lineWidth = rng.range(2, 5);
      ctx.stroke();
    }

    // Storm ovals
    const storms = rng.int(1, 3);
    for (let i = 0; i < storms; i++) {
      const sx = rng.range(40, size - 40);
      const sy = rng.range(45, size - 45);
      const rx = rng.range(14, 28);
      const ry = rx * rng.range(0.45, 0.65);
      const sg = ctx.createRadialGradient(sx, sy, 2, sx, sy, rx);
      sg.addColorStop(0, rgba(palette.accent, 0.72));
      sg.addColorStop(0.6, rgba(palette.primary, 0.45));
      sg.addColorStop(1, rgba(palette.secondary, 0));
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, rng.range(-0.2, 0.2), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (biome === 'terracotta') {
    // Dusty canyon mesas & dune sweeps
    for (let i = 0; i < 18; i++) {
      const cx = rng.range(0, size);
      const cy = rng.range(0, size);
      const rx = rng.range(20, 64);
      const ry = rng.range(12, 34);
      const col = rng.next() > 0.45 ? palette.secondary : palette.accent;
      ctx.fillStyle = rgba(col, rng.range(0.18, 0.38));
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rng.range(-0.6, 0.6), 0, Math.PI * 2);
      ctx.fill();
    }

    // Wind-carved ridge lines
    for (let i = 0; i < 8; i++) {
      const y0 = rng.range(15, size - 15);
      ctx.beginPath();
      ctx.moveTo(0, y0);
      ctx.bezierCurveTo(
        size * 0.33,
        y0 + rng.range(-25, 25),
        size * 0.66,
        y0 + rng.range(-25, 25),
        size,
        y0 + rng.range(-15, 15)
      );
      ctx.strokeStyle = rgba(palette.accent, rng.range(0.16, 0.3));
      ctx.lineWidth = rng.range(2, 5);
      ctx.stroke();
    }

    // Craters with sunlit rims
    for (let i = 0; i < 10; i++) {
      const cx = rng.range(20, size - 20);
      const cy = rng.range(20, size - 20);
      const r = rng.range(6, 18);
      ctx.fillStyle = rgba(palette.secondary, 0.48);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgba(palette.accent, 0.42);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx - 1.5, cy - 1.5, r, Math.PI * 0.75, Math.PI * 1.85);
      ctx.stroke();
    }
  } else if (biome === 'sage_bio') {
    // Soft mossy archipelagos & oceans
    ctx.fillStyle = rgba(palette.secondary, 0.55);
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 20; i++) {
      const cx = rng.range(10, size - 10);
      const cy = rng.range(10, size - 10);
      const rx = rng.range(18, 52);
      const ry = rng.range(14, 42);
      const cg = ctx.createRadialGradient(cx, cy, 2, cx, cy, Math.max(rx, ry));
      cg.addColorStop(0, rgba(palette.accent, 0.55));
      cg.addColorStop(0.55, rgba(palette.primary, 0.52));
      cg.addColorStop(1, rgba(palette.secondary, 0));
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rng.range(0, Math.PI), 0, Math.PI * 2);
      ctx.fill();
    }

    // Warm cream cloud wisps
    for (let i = 0; i < 9; i++) {
      const y = rng.range(15, size - 15);
      const x = rng.range(0, size * 0.4);
      const w = rng.range(60, 150);
      ctx.strokeStyle = rgba('#f2e7d3', rng.range(0.16, 0.34));
      ctx.lineWidth = rng.range(3, 8);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + w * 0.5, y + rng.range(-16, 16), x + w, y + rng.range(-8, 8));
      ctx.stroke();
    }
  } else if (biome === 'dusk_ice') {
    // Glacial shelves & frost rifts
    for (let i = 0; i < 16; i++) {
      const cx = rng.range(0, size);
      const cy = rng.range(0, size);
      const r = rng.range(24, 65);
      const ig = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
      ig.addColorStop(0, rgba(palette.accent, 0.48));
      ig.addColorStop(0.7, rgba(palette.primary, 0.3));
      ig.addColorStop(1, rgba(palette.secondary, 0));
      ctx.fillStyle = ig;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Criss-crossing glacial fracture lines
    for (let i = 0; i < 14; i++) {
      let px = rng.range(0, size);
      let py = rng.range(0, size);
      ctx.beginPath();
      ctx.moveTo(px, py);
      for (let s = 0; s < 4; s++) {
        px += rng.range(-40, 40);
        py += rng.range(-30, 30);
        ctx.lineTo(px, py);
      }
      ctx.strokeStyle = rng.next() > 0.35 ? rgba(palette.accent, 0.42) : rgba(palette.secondary, 0.55);
      ctx.lineWidth = rng.range(1, 2.5);
      ctx.stroke();
    }
  } else {
    // basalt: volcanic dark plains, craters & ember fissures
    for (let i = 0; i < 16; i++) {
      const cx = rng.range(0, size);
      const cy = rng.range(0, size);
      const r = rng.range(16, 48);
      ctx.fillStyle = rgba(rng.next() > 0.5 ? palette.secondary : palette.primary, rng.range(0.3, 0.55));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing terracotta magma fissures
    for (let i = 0; i < 9; i++) {
      let px = rng.range(20, size - 20);
      let py = rng.range(20, size - 20);
      ctx.beginPath();
      ctx.moveTo(px, py);
      for (let s = 0; s < 5; s++) {
        px += rng.range(-28, 28);
        py += rng.range(-28, 28);
        ctx.lineTo(px, py);
      }
      ctx.strokeStyle = rgba(palette.accent, rng.range(0.42, 0.72));
      ctx.lineWidth = rng.range(1.2, 2.6);
      ctx.stroke();
    }

    // Impact craters
    for (let i = 0; i < 12; i++) {
      const cx = rng.range(15, size - 15);
      const cy = rng.range(15, size - 15);
      const r = rng.range(5, 16);
      ctx.fillStyle = rgba('#262127', 0.55);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgba(palette.accent, 0.25);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  // Subtle paper / lo-fi film grain pass
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const grain = (rng.next() - 0.5) * 16;
    data[i] = Math.max(0, Math.min(255, data[i] + grain));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + grain * 0.9));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + grain * 0.8));
  }
  ctx.putImageData(imgData, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Radial soft warm glow sprite for thrusters, halos, beacons, and stars.
 */
export function createSoftGlowTexture(colorHex: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;

  const { r, g, b } = hexToRgb(colorHex);
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(255, 246, 230, 0.98)`);
  grad.addColorStop(0.2, `rgba(${r}, ${g}, ${b}, 0.85)`);
  grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.32)`);
  grad.addColorStop(0.8, `rgba(${r}, ${g}, ${b}, 0.08)`);
  grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Soft circular bokeh star dot texture for parallax starfields.
 */
export function createStarFieldTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 250, 240, 1)');
  grad.addColorStop(0.32, 'rgba(248, 232, 206, 0.85)');
  grad.addColorStop(0.6, 'rgba(240, 210, 170, 0.24)');
  grad.addColorStop(1, 'rgba(240, 210, 170, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Warm dusk amber/terracotta/indigo nebula cloud wisps.
 */
export function createNebulaTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRng(90421);

  ctx.clearRect(0, 0, size, size);

  const cloudColors = [
    '#e8a863', // warm sunset amber
    '#d46b54', // dusty terracotta
    '#7a525e', // dusk plum-rose
    '#2f3b54', // slate indigo
    '#6e8c7e', // muted sage mist
  ];

  // Large atmospheric puffs kept comfortably away from canvas borders to avoid hard seams
  for (let i = 0; i < 28; i++) {
    const cx = rng.range(size * 0.16, size * 0.84);
    const cy = rng.range(size * 0.16, size * 0.84);
    const radius = rng.range(60, 155);
    const color = cloudColors[i % cloudColors.length];
    const alpha = i % 5 === 3 ? rng.range(0.09, 0.16) : rng.range(0.045, 0.11);

    const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.55, rgba(color, alpha * 0.45));
    g.addColorStop(1, rgba(color, 0));

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft curved dusk wisps
  for (let i = 0; i < 12; i++) {
    const x0 = rng.range(size * 0.2, size * 0.8);
    const y0 = rng.range(size * 0.2, size * 0.8);
    const angle = rng.range(0, Math.PI * 2);
    const len = rng.range(70, 150);
    const x1 = x0 + Math.cos(angle) * len;
    const y1 = y0 + Math.sin(angle) * len;
    const col = i % 2 === 0 ? '#e8a863' : '#d46b54';

    ctx.strokeStyle = rgba(col, 0.055);
    ctx.lineWidth = rng.range(16, 36);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(
      (x0 + x1) * 0.5 + rng.range(-30, 30),
      (y0 + y1) * 0.5 + rng.range(-30, 30),
      x1,
      y1
    );
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
