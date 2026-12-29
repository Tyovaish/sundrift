import { RESOURCES } from '../core/constants';
import type { ResourceId } from '../core/types';

export function getResourceIconSvg(id: ResourceId, size = 15): string {
  const color = RESOURCES[id]?.color ?? '#f2e7d3';
  const s = size;

  switch (id) {
    case 'silica':
      // Faceted hexagonal ore crystal
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <polygon points="12,2 20,7 19,17 12,22 5,17 4,7" fill="${color}33" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/>
        <polyline points="12,2 12,12 20,7" stroke="${color}" stroke-width="1.4" stroke-linejoin="round"/>
        <line x1="12" y1="12" x2="5" y2="17" stroke="${color}" stroke-width="1.3"/>
      </svg>`;

    case 'helium':
      // Twin orbital rings / fusion gas core
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(-32 12 12)" stroke="${color}" stroke-width="1.6"/>
        <ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(32 12 12)" stroke="${color}" stroke-width="1.6"/>
        <circle cx="12" cy="12" r="3.2" fill="${color}"/>
      </svg>`;

    case 'aether':
      // Radiant four-point star shard
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z" fill="${color}38" stroke="${color}" stroke-width="1.7" stroke-linejoin="round"/>
        <circle cx="12" cy="12" r="2.2" fill="${color}"/>
      </svg>`;

    case 'biospice':
      // Organic botanical leaf / spore pod
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <path d="M19 5C11 5 6 9.5 5 18.5C14 17.5 19 13 19 5Z" fill="${color}38" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M5.5 18.5C9 14.5 12.5 11.5 17 7.5" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>
        <circle cx="9.5" cy="9" r="1.4" fill="${color}"/>
      </svg>`;

    case 'alloys':
      // Stacked forged metal ingots
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <polygon points="7,7 17,7 19.5,12 4.5,12" fill="${color}44" stroke="${color}" stroke-width="1.7" stroke-linejoin="round"/>
        <polygon points="4,13.5 14,13.5 16,18.5 2,18.5" fill="${color}30" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
        <polygon points="11.5,13.5 20.5,13.5 22,18.5 10,18.5" fill="${color}55" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
      </svg>`;

    case 'relics':
      // Quantum octahedron / ring halo
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <polygon points="12,2.5 20.5,12 12,21.5 3.5,12" fill="${color}33" stroke="${color}" stroke-width="1.7" stroke-linejoin="round"/>
        <polygon points="12,6.5 16.5,12 12,17.5 7.5,12" fill="${color}66" stroke="${color}" stroke-width="1.2"/>
        <circle cx="12" cy="12" r="1.7" fill="#141722"/>
      </svg>`;

    case 'contraband':
      // Warning diamond crate
      return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
        <rect x="4" y="5" width="16" height="14" rx="3" fill="${color}33" stroke="${color}" stroke-width="1.8"/>
        <line x1="8" y1="9" x2="16" y2="15" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>
        <line x1="16" y1="9" x2="8" y2="15" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;
  }
}
