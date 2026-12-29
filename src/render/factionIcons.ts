import * as THREE from 'three';
import { FACTION_ICON_PRESETS } from '../core/constants';
import type { FactionIconId } from '../core/types';

/**
 * Returns a crisp inline SVG for one of the 4 preset faction icons.
 */
export function getFactionIconSvg(
  iconId: FactionIconId,
  color?: string,
  size = 24,
): string {
  const stroke = color ?? FACTION_ICON_PRESETS[iconId]?.color ?? '#e8a863';
  const common = `width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"`;

  switch (iconId) {
    case 'sunburst':
      return `<svg ${common}>
        <circle cx="16" cy="16" r="6" fill="${stroke}" />
        <path d="M16 3L18.2 9.2H13.8L16 3ZM16 29L13.8 22.8H18.2L16 29ZM3 16L9.2 13.8V18.2L3 16ZM29 16L22.8 18.2V13.8L29 16ZM6.8 6.8L12.1 10.1L10.1 12.1L6.8 6.8ZM25.2 25.2L19.9 21.9L21.9 19.9L25.2 25.2ZM25.2 6.8L21.9 12.1L19.9 10.1L25.2 6.8ZM6.8 25.2L10.1 19.9L12.1 21.9L6.8 25.2Z" fill="${stroke}"/>
        <circle cx="16" cy="16" r="2.6" fill="#141722" />
      </svg>`;

    case 'compass':
      return `<svg ${common}>
        <polygon points="16,3 20,12 29,16 20,20 16,29 12,20 3,16 12,12" fill="${stroke}" />
        <polygon points="16,8 18.2,13.8 24,16 18.2,18.2 16,24 13.8,18.2 8,16 13.8,13.8" fill="#141722" />
        <circle cx="16" cy="16" r="2.5" fill="${stroke}" />
      </svg>`;

    case 'anvil':
      return `<svg ${common}>
        <path d="M16 3L27 7.5V16.2C27 22.4 22.2 26.8 16 29C9.8 26.8 5 22.4 5 16.2V7.5L16 3Z" fill="${stroke}" />
        <path d="M16 7.5L22.5 10.3V16C22.5 19.9 19.6 22.8 16 24.4C12.4 22.8 9.5 19.9 9.5 16V10.3L16 7.5Z" fill="#141722" />
        <path d="M11.5 13.5H20.5L18.5 16.8H13.5L11.5 13.5ZM13.5 18.2H18.5L19.5 20.5H12.5L13.5 18.2Z" fill="${stroke}" />
      </svg>`;

    case 'phoenix':
      return `<svg ${common}>
        <path d="M16 5L19.5 11.5L28 9L23.5 16.5L27 20.5L19.5 19.8L16 27.5L12.5 19.8L5 20.5L8.5 16.5L4 9L12.5 11.5L16 5Z" fill="${stroke}" />
        <polygon points="16,10 18.2,15.5 16,21.5 13.8,15.5" fill="#141722" />
      </svg>`;
  }
}

/**
 * Draws one of the 4 preset faction icons directly onto a 2D Canvas context.
 */
export function drawFactionIconCanvas(
  ctx: CanvasRenderingContext2D,
  iconId: FactionIconId,
  cx: number,
  cy: number,
  radius: number,
  color?: string,
): void {
  const fill = color ?? FACTION_ICON_PRESETS[iconId]?.color ?? '#e8a863';
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = fill;
  ctx.strokeStyle = fill;

  if (iconId === 'sunburst') {
    const spikes = 8;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const a = (i * Math.PI) / spikes - Math.PI / 2;
      const r = i % 2 === 0 ? radius : radius * 0.52;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.24, 0, Math.PI * 2);
    ctx.fillStyle = '#141722';
    ctx.fill();
  } else if (iconId === 'compass') {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const r = i % 2 === 0 ? radius : radius * 0.34;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.26, 0, Math.PI * 2);
    ctx.fillStyle = '#141722';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.13, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  } else if (iconId === 'anvil') {
    // Shield crest
    ctx.beginPath();
    ctx.moveTo(0, -radius);
    ctx.lineTo(radius * 0.85, -radius * 0.62);
    ctx.lineTo(radius * 0.85, radius * 0.08);
    ctx.quadraticCurveTo(radius * 0.72, radius * 0.72, 0, radius);
    ctx.quadraticCurveTo(-radius * 0.72, radius * 0.72, -radius * 0.85, radius * 0.08);
    ctx.lineTo(-radius * 0.85, -radius * 0.62);
    ctx.closePath();
    ctx.fill();

    // Inner dark inset
    ctx.beginPath();
    const ir = radius * 0.56;
    ctx.moveTo(0, -ir);
    ctx.lineTo(ir * 0.82, -ir * 0.58);
    ctx.lineTo(ir * 0.82, ir * 0.1);
    ctx.quadraticCurveTo(ir * 0.68, ir * 0.68, 0, ir);
    ctx.quadraticCurveTo(-ir * 0.68, ir * 0.68, -ir * 0.82, ir * 0.1);
    ctx.lineTo(-ir * 0.82, -ir * 0.58);
    ctx.closePath();
    ctx.fillStyle = '#141722';
    ctx.fill();

    // Forge chevron
    ctx.fillStyle = fill;
    ctx.fillRect(-radius * 0.3, -radius * 0.18, radius * 0.6, radius * 0.22);
    ctx.fillRect(-radius * 0.2, radius * 0.14, radius * 0.4, radius * 0.2);
  } else {
    // phoenix wings
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.92);
    ctx.lineTo(radius * 0.28, -radius * 0.34);
    ctx.lineTo(radius * 0.98, -radius * 0.56);
    ctx.lineTo(radius * 0.62, radius * 0.06);
    ctx.lineTo(radius * 0.88, radius * 0.38);
    ctx.lineTo(radius * 0.28, radius * 0.3);
    ctx.lineTo(0, radius * 0.95);
    ctx.lineTo(-radius * 0.28, radius * 0.3);
    ctx.lineTo(-radius * 0.88, radius * 0.38);
    ctx.lineTo(-radius * 0.62, radius * 0.06);
    ctx.lineTo(-radius * 0.98, -radius * 0.56);
    ctx.lineTo(-radius * 0.28, -radius * 0.34);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.42);
    ctx.lineTo(radius * 0.18, 0);
    ctx.lineTo(0, radius * 0.48);
    ctx.lineTo(-radius * 0.18, 0);
    ctx.closePath();
    ctx.fillStyle = '#141722';
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Generates a circular Three.js badge texture with the player's custom faction icon
 * to render on or beside colonized planets.
 */
export function createFactionEmblemTexture(
  iconId: FactionIconId,
  color: string,
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;

  ctx.clearRect(0, 0, size, size);

  // Dark dusk crest backing disc
  ctx.beginPath();
  ctx.arc(half, half, half - 8, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20, 23, 34, 0.92)';
  ctx.fill();

  // Warm accent rim
  ctx.lineWidth = 6;
  ctx.strokeStyle = color;
  ctx.stroke();

  // Inner icon emblem
  drawFactionIconCanvas(ctx, iconId, half, half, half * 0.56, color);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
