import * as THREE from 'three';
import { COLONY_FOCUSES } from '../core/constants';
import type { ColonyFocus } from '../core/types';

/**
 * Crisp inline SVG icon for each colony specialization (Harvesting, Refining, Science, Manufacturing).
 */
export function getColonyFocusIconSvg(focus: ColonyFocus, size = 14): string {
  const color = COLONY_FOCUSES[focus]?.color ?? '#f2e7d3';
  const common = `width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;"`;

  switch (focus) {
    case 'harvesting':
      // Pickaxe / orbital drill icon
      return `<svg ${common}>
        <path d="M5 7C8.5 4.2 15.5 4.2 19 7L17.2 9.2C14.5 7.4 9.5 7.4 6.8 9.2L5 7Z" fill="${color}"/>
        <rect x="10.7" y="7" width="2.6" height="13.2" rx="1.2" fill="${color}"/>
        <circle cx="12" cy="7.5" r="2.2" fill="#141722" stroke="${color}" stroke-width="1.4"/>
      </svg>`;

    case 'refining':
      // Smelter flame / stacked alloy crucible icon
      return `<svg ${common}>
        <path d="M12 3.2C15.5 7 17.5 10 17.5 13.4C17.5 16.8 15 19.5 12 19.5C9 19.5 6.5 16.8 6.5 13.4C6.5 10 8.5 7 12 3.2Z" fill="${color}33" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M12 9.2C13.8 11.4 14.8 13.1 14.8 14.8C14.8 16.5 13.5 17.8 12 17.8C10.5 17.8 9.2 16.5 9.2 14.8C9.2 13.1 10.2 11.4 12 9.2Z" fill="${color}"/>
        <line x1="6" y1="21" x2="18" y2="21" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;

    case 'science':
      // Atomic orbital rings + quantum core
      return `<svg ${common}>
        <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-35 12 12)" stroke="${color}" stroke-width="1.7"/>
        <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(35 12 12)" stroke="${color}" stroke-width="1.7"/>
        <circle cx="12" cy="12" r="2.8" fill="${color}"/>
      </svg>`;

    case 'manufacturing':
      // Precision foundry gear
      return `<svg ${common}>
        <path d="M10.4 3.5H13.6L14.2 5.9C14.9 6.1 15.6 6.5 16.2 7L18.5 6.1L20.1 8.9L18.2 10.5C18.4 11.3 18.4 12.7 18.2 13.5L20.1 15.1L18.5 17.9L16.2 17C15.6 17.5 14.9 17.9 14.2 18.1L13.6 20.5H10.4L9.8 18.1C9.1 17.9 8.4 17.5 7.8 17L5.5 17.9L3.9 15.1L5.8 13.5C5.6 12.7 5.6 11.3 5.8 10.5L3.9 8.9L5.5 6.1L7.8 7C8.4 6.5 9.1 6.1 9.8 5.9L10.4 3.5Z" fill="${color}38" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
        <circle cx="12" cy="12" r="3" fill="#141722" stroke="${color}" stroke-width="1.8"/>
      </svg>`;
  }
}

/**
 * Generates a high-contrast circular Three.js badge texture for a colony's role
 * to render beside player-owned planets during flyby.
 */
export function createColonyFocusTexture(focus: ColonyFocus): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;
  const color = COLONY_FOCUSES[focus]?.color ?? '#f2e7d3';

  ctx.clearRect(0, 0, size, size);

  // Dark dusk backing disc
  ctx.beginPath();
  ctx.arc(half, half, half - 8, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(18, 22, 34, 0.94)';
  ctx.fill();

  // Focus-colored outer rim
  ctx.lineWidth = 6;
  ctx.strokeStyle = color;
  ctx.stroke();

  ctx.save();
  ctx.translate(half, half);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (focus === 'harvesting') {
    // Pickaxe head (curved top arc)
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(0, 12, 30, -Math.PI * 0.78, -Math.PI * 0.22);
    ctx.stroke();
    // Handle shaft
    ctx.fillRect(-4.5, -18, 9, 48);
    // Collar jewel
    ctx.beginPath();
    ctx.arc(0, -16, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = '#141722';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.stroke();
  } else if (focus === 'refining') {
    // Smelter flame / molten diamond
    ctx.beginPath();
    ctx.moveTo(0, -30);
    ctx.quadraticCurveTo(24, -6, 22, 12);
    ctx.quadraticCurveTo(20, 28, 0, 28);
    ctx.quadraticCurveTo(-20, 28, -22, 12);
    ctx.quadraticCurveTo(-24, -6, 0, -30);
    ctx.closePath();
    ctx.fillStyle = `${color}44`;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.stroke();

    // Inner bright flame core
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.quadraticCurveTo(11, 6, 9, 16);
    ctx.quadraticCurveTo(7, 23, 0, 23);
    ctx.quadraticCurveTo(-7, 23, -9, 16);
    ctx.quadraticCurveTo(-11, 6, 0, -8);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  } else if (focus === 'science') {
    // Twin tilted orbital rings + nucleus
    ctx.lineWidth = 5;
    ctx.save();
    ctx.rotate(-0.62);
    ctx.beginPath();
    ctx.ellipse(0, 0, 30, 13, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.rotate(0.62);
    ctx.beginPath();
    ctx.ellipse(0, 0, 30, 13, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Manufacturing precision gear
    const teeth = 8;
    const outerR = 30;
    const innerR = 21;
    ctx.beginPath();
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i * Math.PI) / teeth;
      const r = i % 2 === 0 ? outerR : innerR;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.fillStyle = '#141722';
    ctx.fill();
  }

  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
