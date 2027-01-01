import {
  getRingBoundaryRadius,
  RING_HAZARD_APPROACH_DIST,
  COLONY_FOCUSES,
  createPlayerFaction,
  EVENT_DIFFICULTY_META,
  FACTION_ICON_LIST,
  FACTION_ICON_PRESETS,
  getCargoUsed,
  getMaxSafeRing,
  getPlayerCargoUsed,
  getRequiredRingTech,
  getRingAtPosition,
  listCargoEntries,
  QUALITY_META,
  QUALITY_RANK,
  RARITY_META,
  RAW_RESOURCES,
  RESOURCES,
  TECH_BRANCH_META,
  TECH_TREE,
} from '../core/constants';
import type {
  CargoManifest,
  EnemyShip,
  FactionIconId,
  GameEvent,
  GameState,
  LootPopupEvent,
  OwnerFactionId,
  Planet,
  PlayerFaction,
  PlayerShip,
  ResearchBannerEvent,
  ResourceId,
  ResourceQuality,
  ShipPart,
  Station,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { getFactionIconSvg } from '../render/factionIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import {
  type CampaignDirective,
  getCampaignGuide,
  isDirectiveStillValid,
} from '../sim/campaignGuide';
import {
  getColonyDepositOrderedEntries,
  getColonyExtractOrderedEntries,
  getColonyOrbitNeedsStatus,
  getColonyStorageCap,
  getColonyVisualNeedsIcons,
  getDepositableCargoCount,
  getEffectiveHarvestQuality,
  getProbeCost,
} from '../sim/colonies';
import {
  getLocationById,
  getSellableCargoCount,
  getStationCargoPreview,
} from '../sim/economy';
import { compareParts, computeShipStats } from '../sim/lootGen';
import { getNearbyInteractableEvent } from '../sim/worldEvents';

export const ENEMY_TRACK_MAX_DIST = 750;
export const PLANET_APPROACH_NAME_DIST = 750;
export const PLANET_APPROACH_MAX_DIST = 1250;
const HUD_VIEW_HEIGHT = 1050;

export interface TrackedOffscreenEnemy {
  enemy: EnemyShip;
  dx: number;
  dy: number;
  dist: number;
  isScannerThreat: boolean;
}

export interface ApproachingDiscoveredPlanet {
  planet: Planet;
  dx: number;
  dy: number;
  dist: number;
  isHeadingToward: boolean;
  showName: boolean;
}

export function shouldClearTrackedWaypoint(
  player: Pick<PlayerShip, 'x' | 'y'>,
  location: Pick<Planet | Station, 'x' | 'y' | 'orbitRadius'>,
): boolean {
  const dist = Math.hypot(location.x - player.x, location.y - player.y);
  return dist <= location.orbitRadius + 55;
}

export function computeApproachingDiscoveredPlanets(
  planets: Planet[],
  player: Pick<PlayerShip, 'x' | 'y' | 'vx' | 'vy' | 'angle'>,
  viewportWidth: number,
  viewportHeight: number,
  excludeIds: Set<string> = new Set(),
  maxApproachDist = PLANET_APPROACH_MAX_DIST,
  maxIndicators = 2,
): ApproachingDiscoveredPlanet[] {
  const halfViewH = HUD_VIEW_HEIGHT * 0.5;
  const halfViewW = halfViewH * (viewportWidth / Math.max(1, viewportHeight));
  const speed = Math.hypot(player.vx, player.vy);
  const headX = speed > 15 ? player.vx / speed : Math.cos(player.angle);
  const headY = speed > 15 ? player.vy / speed : Math.sin(player.angle);

  const candidates: Array<ApproachingDiscoveredPlanet & { score: number }> = [];
  for (const planet of planets) {
    if (!planet.discovered) continue;
    if (excludeIds.has(planet.id)) continue;

    const dx = planet.x - player.x;
    const dy = planet.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= planet.orbitRadius + 55 || dist > maxApproachDist) continue;

    const isOnScreen =
      Math.abs(dx) <= halfViewW - 24 && Math.abs(dy) <= halfViewH - 24;
    if (isOnScreen) continue;

    const dot = (dx / dist) * headX + (dy / dist) * headY;
    const isHeadingToward = dot >= 0.25;
    // Prefer planets the player is flying toward, then nearest discovered planets
    const score = dist - (isHeadingToward ? 450 : 0);
    candidates.push({
      planet,
      dx,
      dy,
      dist,
      isHeadingToward,
      showName: dist <= PLANET_APPROACH_NAME_DIST,
      score,
    });
  }

  return candidates
    .sort((a, b) => a.score - b.score)
    .slice(0, maxIndicators)
    .map(({ planet, dx, dy, dist, isHeadingToward, showName }) => ({
      planet,
      dx,
      dy,
      dist,
      isHeadingToward,
      showName,
    }));
}

export function computeTrackedOffscreenEnemies(
  enemies: EnemyShip[],
  player: PlayerShip,
  viewportWidth: number,
  viewportHeight: number,
  trackedEnemyIds: Set<string>,
  maxTrackDist = ENEMY_TRACK_MAX_DIST,
  maxIndicators = 6,
): TrackedOffscreenEnemy[] {
  const halfViewH = HUD_VIEW_HEIGHT * 0.5;
  const halfViewW = halfViewH * (viewportWidth / Math.max(1, viewportHeight));
  const hasContraband = (player.cargo.contraband ?? 0) > 0;

  const eligibleIds = new Set<string>();
  const offscreenTracked: TrackedOffscreenEnemy[] = [];

  for (const enemy of enemies) {
    if (enemy.hp <= 0 || enemy.kind === 'defense_ship') continue;
    // Once an enemy breaks off pursuit and loses interest, drop its off-screen tracker
    if (enemy.aiState === 'returning') {
      trackedEnemyIds.delete(enemy.id);
      continue;
    }
    const isScannerThreat =
      enemy.disposition === 'friendly' &&
      Boolean(enemy.contrabandScanner) &&
      hasContraband;
    if (enemy.disposition !== 'hostile' && !isScannerThreat) continue;

    eligibleIds.add(enemy.id);

    const dx = enemy.x - player.x;
    const dy = enemy.y - player.y;
    const dist = Math.hypot(dx, dy);

    if (dist > maxTrackDist) {
      trackedEnemyIds.delete(enemy.id);
      continue;
    }

    const isOnScreen = Math.abs(dx) <= halfViewW && Math.abs(dy) <= halfViewH;
    if (isOnScreen) {
      trackedEnemyIds.add(enemy.id);
      continue;
    }

    if (dist > 1 && trackedEnemyIds.has(enemy.id)) {
      offscreenTracked.push({ enemy, dx, dy, dist, isScannerThreat });
    }
  }

  for (const id of trackedEnemyIds) {
    if (!eligibleIds.has(id)) {
      trackedEnemyIds.delete(id);
    }
  }

  return offscreenTracked.sort((a, b) => a.dist - b.dist).slice(0, maxIndicators);
}

export type SheetId = 'map' | 'dock' | 'system';

export interface HudCallbacks {
  onOpenSheet?: (sheet: SheetId, target?: string) => void;
  onToggleAudio?: () => boolean;
  onOpenMenu?: () => void;
  worldToScreen?: (worldX: number, worldY: number) => { x: number; y: number };
}

export interface StartScreenCallbacks {
  onNewGame: (faction: PlayerFaction) => void;
  onContinue: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

export interface CampaignMenuCallbacks {
  onResume: () => void;
  onSave: () => void;
  onNewCampaign: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  modeLabel: string;
}

export interface OrbitTarget {
  kind: 'planet' | 'station';
  id: string;
  inDockRange: boolean;
  planet?: Planet;
  station?: Station;
}

interface WaypointItem {
  key: string;
  x: number;
  y: number;
  label: string;
  glyph: string;
  kind: 'event' | 'escort' | 'raid' | 'cargo' | 'pin' | 'signal';
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function ownerLabel(owner: OwnerFactionId, factionName: string): string {
  if (owner === 'player') {
    return `${factionName.split(' ')[0].toUpperCase()} · COLONY`;
  }
  if (owner === 'bandit') return 'RAIDER HOLDOUT';
  return 'NEUTRAL';
}

function injectUiStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('sundrift-ui-kit')) return;

  const style = document.createElement('style');
  style.id = 'sundrift-ui-kit';
  style.textContent = `
    :where(.sd-stack) { display: flex; flex-direction: column; gap: 10px; }
    :where(.sd-row) { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    :where(.sd-between) { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    :where(.sd-card) {
      background: rgba(29, 34, 51, 0.9);
      border: 1px solid rgba(242, 231, 211, 0.14);
      border-radius: 14px;
      padding: 12px;
      color: #f2e7d3;
    }
    :where(.sd-card.alert) {
      border-color: rgba(212, 107, 84, 0.65);
      background: rgba(54, 28, 30, 0.85);
    }
    :where(.sd-card.sage) {
      border-color: rgba(126, 168, 142, 0.55);
    }
    :where(.sd-card.amber) {
      border-color: rgba(232, 168, 99, 0.55);
    }
    :where(.sd-title) { font-weight: 600; font-size: 14px; color: #f2e7d3; letter-spacing: 0.01em; }
    :where(.sd-sub) { font-size: 12px; color: #a9b0c2; line-height: 1.4; }
    :where(.sd-mono) { font-family: 'IBM Plex Mono', monospace; }
    :where(.sd-section-hdr) {
      font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em;
      color: #a9b0c2; margin: 6px 0 2px;
    }
    :where(.sd-tabs) {
      display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 6px;
      background: rgba(16, 19, 29, 0.8); padding: 4px; border-radius: 12px;
      border: 1px solid rgba(242, 231, 211, 0.1);
    }
    :where(.sd-tab) {
      min-height: 36px; border: none; border-radius: 9px; background: transparent;
      color: #a9b0c2; font-family: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
      padding: 6px 8px; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    }
    :where(.sd-tab.active) {
      background: rgba(232, 168, 99, 0.2); color: #f2e7d3;
      box-shadow: inset 0 0 0 1px rgba(232, 168, 99, 0.45);
    }
    :where(.orbit-res-row) {
      display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 2px;
    }
    :where(.orbit-res-chip) {
      display: inline-flex; align-items: center; gap: 3px;
      padding: 1px 5px; border-radius: 6px;
      background: rgba(16, 19, 29, 0.72);
      border: 1px solid rgba(242, 231, 211, 0.12);
      font-family: 'IBM Plex Mono', monospace; font-size: 10px; font-weight: 600; color: #f2e7d3;
    }
    :where(.sd-btn) {
      min-height: 38px; padding: 7px 12px; border-radius: 10px;
      border: 1px solid rgba(242, 231, 211, 0.2);
      background: rgba(38, 44, 64, 0.95); color: #f2e7d3;
      font-family: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      transition: transform 0.08s ease, opacity 0.15s ease;
    }
    :where(.sd-btn:active:not(:disabled)) { transform: scale(0.97); }
    :where(.sd-btn:disabled) { opacity: 0.42; cursor: not-allowed; }
    :where(.sd-btn.primary) {
      background: linear-gradient(135deg, #e8a863, #d46b54);
      border-color: rgba(242, 231, 211, 0.25); color: #141722;
    }
    :where(.sd-btn.sage) {
      background: rgba(126, 168, 142, 0.22);
      border-color: rgba(126, 168, 142, 0.6); color: #d9efe1;
    }
    :where(.sd-btn.amber) {
      background: rgba(232, 168, 99, 0.22);
      border-color: rgba(232, 168, 99, 0.6); color: #fce3c2;
    }
    :where(.sd-btn.danger) {
      background: rgba(212, 107, 84, 0.22);
      border-color: rgba(212, 107, 84, 0.6); color: #f9d1c7;
    }
    :where(.sd-btn.sm) { min-height: 32px; padding: 4px 9px; font-size: 11px; border-radius: 8px; }
    :where(.sd-btn.block) { width: 100%; }
    :where(.sd-badge) {
      display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px;
      font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase;
      background: rgba(242, 231, 211, 0.1); color: #f2e7d3;
      border: 1px solid rgba(242, 231, 211, 0.16);
    }
    :where(.sd-badge.amber) { background: rgba(232, 168, 99, 0.18); color: #e8a863; border-color: rgba(232, 168, 99, 0.45); }
    :where(.sd-badge.sage) { background: rgba(126, 168, 142, 0.18); color: #9bc4aa; border-color: rgba(126, 168, 142, 0.45); }
    :where(.sd-badge.terra) { background: rgba(212, 107, 84, 0.2); color: #f0957f; border-color: rgba(212, 107, 84, 0.5); }
    :where(.sd-badge.ice) { background: rgba(136, 183, 196, 0.18); color: #a7d2de; border-color: rgba(136, 183, 196, 0.45); }
    :where(.sd-bar-track), :where(.sd-bar) {
      height: 7px; width: 100%; border-radius: 999px; overflow: hidden;
      background: rgba(14, 17, 26, 0.85); border: 1px solid rgba(242, 231, 211, 0.1);
    }
    :where(.sd-bar-fill) { height: 100%; border-radius: 999px; transition: width 0.18s ease; }
    :where(.sd-bar-fill.amber) { background: #e8a863; }
    :where(.sd-bar-fill.sage) { background: #7ea88e; }
    :where(.sd-bar-fill.terra) { background: #d46b54; }
    :where(.sd-grid-2) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    :where(.sd-grid-4) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    :where(.sd-stat-box) {
      background: rgba(17, 20, 31, 0.75); border: 1px solid rgba(242, 231, 211, 0.1);
      border-radius: 10px; padding: 8px 10px;
    }
    :where(.sd-stat-k) { font-size: 10px; color: #a9b0c2; text-transform: uppercase; letter-spacing: 0.06em; }
    :where(.sd-stat-v) { font-family: 'IBM Plex Mono', monospace; font-size: 14px; font-weight: 600; color: #f2e7d3; margin-top: 2px; }
    :where(.sd-select), :where(.sd-input) {
      width: 100%; min-height: 38px; padding: 7px 11px; border-radius: 10px;
      background: #141722; color: #f2e7d3; border: 1px solid rgba(242, 231, 211, 0.22);
      font-family: inherit; font-size: 13px;
    }
    :where(.sd-input:focus) {
      outline: none; border-color: #e8a863;
      box-shadow: 0 0 0 2px rgba(232, 168, 99, 0.22);
    }
    :where(.sd-map-wrap) {
      position: relative; width: 100%; height: 290px; border-radius: 14px; overflow: hidden;
      border: 1px solid rgba(242, 231, 211, 0.16); background: #10131d; touch-action: none;
    }
    :where(.sd-map-canvas) { width: 100%; height: 100%; display: block; touch-action: none; }
    :where(.sd-map-controls) {
      position: absolute; right: 10px; bottom: 10px; display: flex; gap: 6px;
    }
    :where(.hud-banner-chip) {
      pointer-events: auto; display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 6px 10px; border-radius: 10px; font-size: 11px; font-weight: 600;
      border: 1px solid rgba(242, 231, 211, 0.2); background: rgba(20, 23, 34, 0.88);
      color: #f2e7d3; cursor: pointer; backdrop-filter: blur(6px);
    }
    :where(.hud-banner-chip.raid) {
      background: rgba(94, 34, 29, 0.9); border-color: rgba(212, 107, 84, 0.75); color: #ffd9cf;
    }
    :where(.hud-banner-chip.event) {
      background: rgba(41, 33, 24, 0.9); border-color: rgba(232, 168, 99, 0.6); color: #f6dfc0;
    }
    :where(.hud-banner-chip.escort) {
      background: rgba(24, 41, 34, 0.9); border-color: rgba(126, 168, 142, 0.65); color: #d5f2df;
    }
    :where(.hud-banner-chip.directive) {
      background: rgba(22, 28, 42, 0.88); border-color: rgba(136, 183, 196, 0.45); color: #e8eef5;
    }
    :where(.hud-banner-chip.directive-mini) {
      align-self: flex-start; padding: 3px 8px; font-size: 10px;
      background: rgba(20, 23, 34, 0.78); border-color: rgba(136, 183, 196, 0.35); color: #a7d2de;
    }
    :where(.sd-waypoint-pin) {
      position: absolute; top: 0; left: 0; pointer-events: none;
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 7px; border-radius: 999px; font-size: 10px; font-weight: 600;
      font-family: 'IBM Plex Mono', monospace; white-space: nowrap;
      background: rgba(20, 23, 34, 0.88); border: 1px solid rgba(242, 231, 211, 0.35);
      color: #f2e7d3; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
      transform-origin: center center;
    }
    :where(.sd-waypoint-pin.raid) { border-color: #d46b54; color: #ffb3a1; }
    :where(.sd-waypoint-pin.event) {
      border-color: #e8a863; color: #f6d5a3;
      background: rgba(34, 27, 20, 0.9); box-shadow: 0 0 10px rgba(232, 168, 99, 0.35);
    }
    :where(.sd-waypoint-pin.escort) {
      border-color: #7ea88e; color: #cbead6;
      background: rgba(20, 34, 28, 0.9); box-shadow: 0 0 10px rgba(126, 168, 142, 0.35);
    }
    :where(.sd-waypoint-pin.cargo) { border-color: #7ea88e; color: #b5dfc4; }
    :where(.sd-waypoint-pin.pin) { border-color: #88b7c4; color: #bce2ec; }
    :where(.sd-waypoint-pin.signal) {
      border-color: #88b7c4; border-style: dashed; color: #ccebf4;
      background: rgba(18, 30, 42, 0.9); box-shadow: 0 0 10px rgba(136, 183, 196, 0.35);
    }
    :where(.sd-enemy-edge-pin) {
      position: absolute; top: 0; left: 0; pointer-events: none;
      display: inline-flex; align-items: center; gap: 3px;
      padding: 2px 6px; border-radius: 999px; font-size: 9.5px; font-weight: 700;
      font-family: 'IBM Plex Mono', monospace; white-space: nowrap;
      background: rgba(28, 17, 21, 0.88); border: 1px solid rgba(212, 107, 84, 0.72);
      color: #ffb8a8; box-shadow: 0 3px 10px rgba(0, 0, 0, 0.48);
      transform-origin: center center;
    }
    :where(.sd-enemy-edge-pin.chasing) {
      background: rgba(74, 22, 22, 0.94);
      border-color: #ff6b52;
      color: #ffd7ce;
      box-shadow: 0 0 10px rgba(255, 107, 82, 0.55);
    }
    :where(.sd-enemy-edge-pin.heavy) {
      border-color: #e8a863;
      color: #ffe0b8;
    }
    :where(.sd-enemy-edge-pin.scanner) {
      background: rgba(38, 30, 18, 0.88);
      border-color: rgba(232, 168, 99, 0.78);
      color: #f6d5a3;
    }
    :where(.sd-toast) {
      background: rgba(20, 23, 34, 0.94); border: 1px solid rgba(242, 231, 211, 0.16);
      border-left: 3px solid #e8a863; border-radius: 10px; padding: 8px 11px;
      color: #f2e7d3; font-size: 12px; line-height: 1.35;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.4);
      opacity: 1; transform: translateY(0); transition: opacity 0.35s ease, transform 0.35s ease;
    }
    :where(.sd-toast.fade-out) { opacity: 0; transform: translateY(-6px); }
    :where(.sd-toast.kind-alert), :where(.sd-toast.kind-combat) { border-left-color: #d46b54; }
    :where(.sd-toast.kind-event), :where(.sd-toast.kind-colony) { border-left-color: #7ea88e; }
    :where(.sd-toast.kind-warp) { border-left-color: #88b7c4; }
    :where(.sd-icon-preset) {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 6px; padding: 12px 10px; border-radius: 14px;
      background: rgba(22, 26, 40, 0.9); border: 1.5px solid rgba(242, 231, 211, 0.15);
      color: #f2e7d3; cursor: pointer; text-align: center;
      transition: border-color 0.15s ease, background 0.15s ease, transform 0.08s ease;
    }
    :where(.sd-icon-preset:active) { transform: scale(0.97); }
    :where(.sd-icon-preset.selected) {
      background: rgba(34, 40, 60, 0.98);
      box-shadow: 0 0 0 1px currentColor;
    }
  `;
  document.head.appendChild(style);
}

export class HudView {
  private readonly valCredits = document.getElementById('val-credits');
  private readonly valConquest = document.getElementById('val-conquest');
  private readonly btnConquestPill = document.getElementById('btn-conquest-pill');

  private readonly hudTopEl = document.getElementById('hud-top');
  private readonly worldHudLayer = document.getElementById('world-hud-layer');
  private readonly bannerStack = document.getElementById('hud-banner-stack');
  private readonly orbitPill = document.getElementById('orbit-pill');
  private readonly orbitName = document.getElementById('orbit-name');
  private readonly orbitTag = document.getElementById('orbit-tag');
  private readonly orbitSub = document.getElementById('orbit-sub');
  private readonly orbitQuickTransfer = document.getElementById('orbit-quick-transfer');
  private readonly extractWrap = document.getElementById('extract-progress-wrap');
  private readonly extractBar = document.getElementById('extract-progress-bar');

  private readonly btnPrimary = document.getElementById('btn-context-primary') as HTMLButtonElement | null;
  private readonly lblPrimary = document.getElementById('lbl-context-primary');
  private readonly btnSecondary = document.getElementById('btn-context-secondary') as HTMLButtonElement | null;
  private readonly lblSecondary = document.getElementById('lbl-context-secondary');
  private readonly icoSecondary = this.btnSecondary?.querySelector('.thumb-btn-icon') ?? null;
  private readonly btnDeposit = document.getElementById('btn-context-deposit') as HTMLButtonElement | null;
  private readonly lblDeposit = document.getElementById('lbl-context-deposit');
  private readonly icoDeposit = this.btnDeposit?.querySelector('.thumb-btn-icon') ?? null;

  private readonly badgeNavTotal = document.getElementById('badge-nav-total');
  private readonly badgeShipQuick = document.getElementById('badge-ship-quick');

  private readonly waypointLayer = document.getElementById('waypoint-layer');
  private readonly lootPopupLayer = document.getElementById('loot-popup-layer');
  private readonly researchBannerLayer = document.getElementById('research-banner-layer');
  private readonly toastLayer = document.getElementById('toast-layer');
  private readonly modalOverlay = document.getElementById('modal-overlay');
  private readonly modalCard = document.getElementById('modal-card');

  private readonly btnMenu = document.getElementById('btn-system');

  private shipHudEl: HTMLDivElement | null = null;
  private shipBarShld: HTMLDivElement | null = null;
  private shipBarHull: HTMLDivElement | null = null;
  private shipBarFuel: HTMLDivElement | null = null;
  private shipFuelWaitEl: HTMLDivElement | null = null;
  private shipCargoEl: HTMLDivElement | null = null;
  private planetTagPool = new Map<string, { el: HTMLDivElement; sig: string }>();

  private destroyed = false;
  private lastHullPct = -1;
  private lastHullLow = false;
  private lastShieldPct = -1;
  private lastFuelPct = -1;
  private lastFuelCooldown = false;
  private lastFuelWaitText = '';
  private lastCredits = '';
  private lastInlineCargoSig = '';
  private lastConquest = '';
  private lastBannerSig = '';
  private lastOrbitSig = '';
  private lastQuickTransferSig = '';
  private lastExtractPct = -1;
  private lastExtractColor = '';
  private lastContextSig = '';
  private lastBadgesSig = '';

  private activeOrbit: OrbitTarget | null = null;
  private activeEscortEventId: string | null = null;
  private activeSalvageEventId: string | null = null;
  private secondaryActionMode: 'none' | 'probe' | 'extract' | 'escort_event' | 'salvage_event' = 'none';
  private depositActionMode: 'none' | 'deposit' | 'sell_all' = 'none';
  private latestState: GameState | null = null;
  private trackedLocationId: string | null = null;
  private pinnedDirective: CampaignDirective | null = null;
  private directiveCollapsed = false;
  private customFactionName = 'Solar Vanguard';
  private selectedStartIcon: FactionIconId = 'sunburst';
  private waypointPool = new Map<string, HTMLDivElement>();
  private trackedEnemyIds = new Set<string>();
  private dismissedRaidRoutes = new Set<string>();
  private seenInventoryPartIds = new Set<string>();
  private lootPopupStackCount = 0;
  private lastLootPopupTime = 0;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: HudCallbacks = {},
  ) {
    injectUiStyles();
    this.initInlineShipHud();
    this.bindEvents();
  }

  private initInlineShipHud(): void {
    if (!this.worldHudLayer) return;
    this.worldHudLayer.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'ship-inline-hud hidden';
    root.innerHTML = `
      <div class="ship-inline-bars">
        <div class="ship-micro-row"><span class="ship-micro-lbl shld">S</span><div class="ship-micro-track"><div class="ship-micro-fill shld" style="width:100%"></div></div></div>
        <div class="ship-micro-row"><span class="ship-micro-lbl hull">H</span><div class="ship-micro-track"><div class="ship-micro-fill hull" style="width:100%"></div></div></div>
        <div class="ship-micro-row"><span class="ship-micro-lbl fuel">F</span><div class="ship-micro-track"><div class="ship-micro-fill fuel" style="width:100%"></div></div></div>
      </div>
      <div class="ship-fuel-wait hidden"></div>
      <div class="ship-inline-cargo"></div>
    `;
    this.worldHudLayer.appendChild(root);
    this.shipHudEl = root;
    this.shipBarShld = root.querySelector<HTMLDivElement>('.ship-micro-fill.shld');
    this.shipBarHull = root.querySelector<HTMLDivElement>('.ship-micro-fill.hull');
    this.shipBarFuel = root.querySelector<HTMLDivElement>('.ship-micro-fill.fuel');
    this.shipFuelWaitEl = root.querySelector<HTMLDivElement>('.ship-fuel-wait');
    this.shipCargoEl = root.querySelector<HTMLDivElement>('.ship-inline-cargo');
  }

  /** Detach all persistent-DOM listeners so a stale HudView can never react to clicks. */
  destroy(): void {
    this.destroyed = true;
    if (this.worldHudLayer) {
      this.worldHudLayer.innerHTML = '';
    }
    this.planetTagPool.clear();
    const els: (HTMLElement | null)[] = [
      this.btnConquestPill, this.btnPrimary, this.orbitPill, this.btnSecondary,
      this.btnDeposit, this.bannerStack, this.btnMenu,
    ];
    for (const el of els) {
      if (el && el.parentNode) el.replaceWith(el.cloneNode(true));
    }
  }

  getUnseenInventoryCount(state: GameState): number {
    const player = state.players[state.localPlayerId];
    if (!player) return 0;
    const currentPartIds = new Set(player.inventory.map((p) => p.id));
    for (const seenId of this.seenInventoryPartIds) {
      if (!currentPartIds.has(seenId)) {
        this.seenInventoryPartIds.delete(seenId);
      }
    }
    return player.inventory.filter((p) => !this.seenInventoryPartIds.has(p.id)).length;
  }

  markShipInventoryViewed(state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;
    let changed = false;
    for (const part of player.inventory) {
      if (!this.seenInventoryPartIds.has(part.id)) {
        this.seenInventoryPartIds.add(part.id);
        changed = true;
      }
    }
    if (changed) {
      this.lastBadgesSig = '';
      this.updateNavBadges(state, player);
    }
  }

  private bindEvents(): void {
    this.btnConquestPill?.addEventListener('click', () => {
      this.callbacks.onOpenSheet?.('map', 'starmap');
    });

    this.btnPrimary?.addEventListener('click', () => {
      if (!this.activeOrbit || !this.activeOrbit.inDockRange) return;
      this.callbacks.onOpenSheet?.('dock', this.activeOrbit.id);
    });

    this.orbitPill?.addEventListener('click', (ev) => {
      const targetEl = ev.target as HTMLElement | null;
      const qtBtn = targetEl?.closest<HTMLButtonElement>('[data-qt-action]');
      if (qtBtn) {
        ev.stopPropagation();
        const state = this.latestState;
        const orbit = this.activeOrbit;
        if (!state || !orbit || !orbit.inDockRange || orbit.kind !== 'planet') return;
        const action = qtBtn.dataset.qtAction;
        const resId = qtBtn.dataset.qtRes as ResourceId | undefined;
        const rawQ = qtBtn.dataset.qtQ;
        const quality =
          rawQ === 'low' || rawQ === 'normal' || rawQ === 'high'
            ? (rawQ as ResourceQuality)
            : undefined;
        const amt = Number(qtBtn.dataset.qtAmt ?? '0');
        if (!resId || amt <= 0) return;

        if (action === 'extract') {
          this.transport.sendCommand({
            type: 'extract_colony_cargo',
            playerId: state.localPlayerId,
            planetId: orbit.id,
            resourceId: resId,
            quality,
            amount: amt,
          });
        } else if (action === 'deposit') {
          this.transport.sendCommand({
            type: 'deposit_colony_cargo',
            playerId: state.localPlayerId,
            planetId: orbit.id,
            resourceId: resId,
            quality,
            amount: amt,
          });
        }
        return;
      }

      if (!this.activeOrbit || !this.activeOrbit.inDockRange) return;
      this.callbacks.onOpenSheet?.('dock', this.activeOrbit.id);
    });

    this.btnSecondary?.addEventListener('click', () => {
      const state = this.latestState;
      if (!state) return;
      if (this.secondaryActionMode === 'escort_event' && this.activeEscortEventId) {
        this.transport.sendCommand({
          type: 'start_escort',
          playerId: state.localPlayerId,
          eventId: this.activeEscortEventId,
        });
        return;
      }
      if (this.secondaryActionMode === 'salvage_event' && this.activeSalvageEventId) {
        this.transport.sendCommand({
          type: 'start_salvage',
          playerId: state.localPlayerId,
          eventId: this.activeSalvageEventId,
        });
        return;
      }
      const orbit = this.activeOrbit;
      if (!orbit || orbit.kind !== 'planet' || !orbit.inDockRange) return;
      if (this.secondaryActionMode === 'probe') {
        this.transport.sendCommand({
          type: 'launch_probe',
          playerId: state.localPlayerId,
          planetId: orbit.id,
        });
      } else if (this.secondaryActionMode === 'extract') {
        this.transport.sendCommand({
          type: 'toggle_extraction',
          playerId: state.localPlayerId,
          planetId: orbit.id,
        });
      }
    });

    this.btnDeposit?.addEventListener('click', () => {
      const state = this.latestState;
      const orbit = this.activeOrbit;
      if (!state || !orbit || !orbit.inDockRange) return;
      if (this.depositActionMode === 'deposit' && orbit.kind === 'planet') {
        this.transport.sendCommand({
          type: 'toggle_deposit',
          playerId: state.localPlayerId,
          planetId: orbit.id,
        });
      } else if (this.depositActionMode === 'sell_all' && orbit.kind === 'station') {
        this.transport.sendCommand({
          type: 'toggle_station_sell',
          playerId: state.localPlayerId,
          stationId: orbit.id,
        });
      }
    });

    this.bannerStack?.addEventListener('click', (ev) => {
      if (this.destroyed) return;
      const dismissBtn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-dismiss-raid]',
      );
      if (dismissBtn) {
        ev.stopPropagation();
        const routeId = dismissBtn.dataset.dismissRaid;
        if (routeId) {
          this.dismissedRaidRoutes.add(routeId);
          this.lastBannerSig = '';
          const state = this.latestState;
          const player = state?.players[state.localPlayerId];
          if (state && player) {
            this.updateBanners(state, player);
          }
        }
        return;
      }

      const untrackBtn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-untrack-directive]',
      );
      if (untrackBtn) {
        ev.stopPropagation();
        this.untrackDirective();
        return;
      }

      const toggleDirBtn = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-toggle-directive]',
      );
      if (toggleDirBtn) {
        ev.stopPropagation();
        this.directiveCollapsed = !this.directiveCollapsed;
        this.lastBannerSig = '';
        const state = this.latestState;
        const player = state?.players[state.localPlayerId];
        if (state && player) {
          this.updateBanners(state, player);
        }
        return;
      }

      const directiveEl = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-directive-action]',
      );
      if (directiveEl) {
        ev.stopPropagation();
        const action = directiveEl.dataset.directiveAction;
        const locId = directiveEl.dataset.directiveTarget;
        const state = this.latestState;
        if (action === 'waypoint' && locId && state) {
          if (this.activeOrbit?.id === locId && this.activeOrbit.inDockRange) {
            this.callbacks.onOpenSheet?.('dock', locId);
          } else {
            const activeDir = this.pinnedDirective ?? getCampaignGuide(state).nextDirective;
            this.pinDirective({ ...activeDir, targetLocationId: locId });
          }
        } else if (action === 'open_routes') {
          this.callbacks.onOpenSheet?.('map', 'routes');
        } else if (action === 'open_tech') {
          this.callbacks.onOpenSheet?.('map', 'tech');
        } else if (action === 'waypoint') {
          // no state yet: ignore rather than opening the hub
        } else if (action === 'open_events') {
          this.callbacks.onOpenSheet?.('map', 'starmap');
        } else {
          this.callbacks.onOpenSheet?.('map', 'starmap');
        }
        return;
      }

      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(
        '[data-banner-sheet]',
      );
      if (!target) return;
      const sheet = target.dataset.bannerSheet as SheetId | undefined;
      const subTarget = target.dataset.bannerTarget;
      if (sheet) {
        this.callbacks.onOpenSheet?.(sheet, subTarget);
      }
    });

    if (this.callbacks.onOpenMenu && this.btnMenu) {
      this.btnMenu.addEventListener('click', () => {
        this.callbacks.onOpenMenu?.();
      });
    }
  }

  setTrackedLocationId(locationId: string | null): void {
    this.trackedLocationId = locationId;
  }

  getTrackedLocationId(): string | null {
    return this.trackedLocationId;
  }

  getPinnedDirective(): CampaignDirective | null {
    return this.pinnedDirective;
  }

  pinDirective(directive: CampaignDirective): void {
    this.pinnedDirective = { ...directive };
    if (directive.targetLocationId) {
      this.trackedLocationId = directive.targetLocationId;
    }
    // Automatically close/collapse the guide banner once tracking is engaged
    this.directiveCollapsed = true;
    this.lastBannerSig = '';
    const state = this.latestState;
    const player = state?.players[state.localPlayerId];
    if (state && player) {
      this.updateBanners(state, player);
    }
  }

  untrackDirective(): void {
    this.pinnedDirective = null;
    this.trackedLocationId = null;
    // Re-open guide banner so a new objective can pop up immediately
    this.directiveCollapsed = false;
    this.lastBannerSig = '';
    const state = this.latestState;
    const player = state?.players[state.localPlayerId];
    if (state && player) {
      this.updateBanners(state, player);
    }
  }

  getActiveEscortEventId(): string | null {
    return this.activeEscortEventId;
  }

  getActiveSalvageEventId(): string | null {
    return this.activeSalvageEventId;
  }

  getNearestOrbitLocation(state: GameState): OrbitTarget | null {
    const player = state.players[state.localPlayerId];
    if (!player) return null;

    let best: OrbitTarget | null = null;
    let bestDist = Infinity;

    for (const planet of state.planets) {
      const d = Math.hypot(player.x - planet.x, player.y - planet.y);
      if (d <= planet.orbitRadius * 1.45 && d < bestDist) {
        bestDist = d;
        best = {
          kind: 'planet',
          id: planet.id,
          inDockRange: d <= planet.orbitRadius + 30,
          planet,
        };
      }
    }

    for (const station of state.stations) {
      const d = Math.hypot(player.x - station.x, player.y - station.y);
      if (d <= station.orbitRadius * 1.45 && d < bestDist) {
        bestDist = d;
        best = {
          kind: 'station',
          id: station.id,
          inDockRange: d <= station.orbitRadius + 30,
          station,
        };
      }
    }

    return best;
  }

  update(state: GameState): void {
    this.latestState = state;
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const stats = computeShipStats(player, state.unlockedTechs);
    const cargoUsed = getPlayerCargoUsed(player);

    const crText = `${Math.floor(player.credits)}`;
    if (this.valCredits && crText !== this.lastCredits) {
      this.valCredits.textContent = crText;
      this.lastCredits = crText;
    }
    const ownedPlanets = state.planets.filter((p) => p.owner === 'player').length;
    const conquestText = `${ownedPlanets}/${state.planets.length}`;
    if (this.valConquest && conquestText !== this.lastConquest) {
      this.valConquest.textContent = conquestText;
      this.lastConquest = conquestText;
    }

    this.updateBanners(state, player);

    this.activeOrbit = this.getNearestOrbitLocation(state);
    this.updateOrbitAndContext(state, player, this.activeOrbit, stats.cargoCapacity, cargoUsed);
    this.updateWorldHud(state, player, stats, cargoUsed);

    this.updateNavBadges(state, player);
    this.updateWaypoints(state, player, cargoUsed, stats.cargoCapacity);
  }

  private hideOrbitQuickTransfer(): void {
    if (this.lastQuickTransferSig !== 'none') {
      if (this.orbitQuickTransfer) {
        this.orbitQuickTransfer.innerHTML = '';
        this.orbitQuickTransfer.classList.add('hidden');
      }
      this.lastQuickTransferSig = 'none';
    }
  }

  private updateOrbitQuickTransfer(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
    inDockRange: boolean,
    cargoUsed: number,
    cargoCapacity: number,
    stockTotal: number,
    storageCap: number,
  ): void {
    if (!this.orbitQuickTransfer || !inDockRange || planet.owner !== 'player') {
      this.hideOrbitQuickTransfer();
      return;
    }

    const extractItems = getColonyExtractOrderedEntries(planet);
    const depositItems = getColonyDepositOrderedEntries(state, planet, player.cargo);
    if (extractItems.length === 0 && depositItems.length === 0) {
      this.hideOrbitQuickTransfer();
      return;
    }

    const shipFree = Math.max(0, cargoCapacity - cargoUsed);
    const vaultFree = Math.max(0, storageCap - stockTotal);

    const sig = `${planet.id}:sf${shipFree}:vf${vaultFree}|E:${extractItems.map((e) => `${e.id}:${e.quality ?? ''}:${e.amount}:${e.isPrimary ? 1 : 0}`).join(',')}|D:${depositItems.map((e) => `${e.id}:${e.quality ?? ''}:${e.amount}:${e.isPrimary ? 1 : 0}`).join(',')}`;
    if (sig === this.lastQuickTransferSig) return;
    this.lastQuickTransferSig = sig;

    const rows: string[] = [];

    if (extractItems.length > 0) {
      const btns = extractItems
        .map((e) => {
          const qMeta = e.quality ? QUALITY_META[e.quality] : null;
          const qTag = qMeta
            ? `<span style="color:${esc(qMeta.color)};font-size:8.5px;">${esc(qMeta.short)}</span>`
            : '';
          const transferAmt = Math.min(e.amount, Math.max(1, shipFree));
          const disabled = shipFree <= 0 ? 'disabled' : '';
          const cls = e.isPrimary ? 'orbit-qt-btn primary-take' : 'orbit-qt-btn';
          const title = e.isPrimary
            ? `Extract produced ${RESOURCES[e.id].name} (${transferAmt})`
            : `Extract ${RESOURCES[e.id].name} (${transferAmt})`;
          return `<button type="button" class="${cls}" data-qt-action="extract" data-qt-res="${esc(e.id)}" data-qt-q="${esc(e.quality ?? '')}" data-qt-amt="${e.amount}" title="${esc(title)}" ${disabled}>${getResourceIconSvg(e.id, 12)}<span>${e.amount}</span>${qTag}</button>`;
        })
        .join('');
      rows.push(
        `<div class="orbit-qt-row"><span class="orbit-qt-lbl take" title="Extract from Planet (Outputs first)">TAKE ↓</span>${btns}</div>`,
      );
    }

    if (depositItems.length > 0) {
      const btns = depositItems
        .map((e) => {
          const qMeta = e.quality ? QUALITY_META[e.quality] : null;
          const qTag = qMeta
            ? `<span style="color:${esc(qMeta.color)};font-size:8.5px;">${esc(qMeta.short)}</span>`
            : '';
          const transferAmt = Math.min(e.amount, Math.max(1, vaultFree));
          const disabled = vaultFree <= 0 ? 'disabled' : '';
          const cls = e.isPrimary ? 'orbit-qt-btn primary-give' : 'orbit-qt-btn';
          const title = e.isPrimary
            ? `Deposit needed ${RESOURCES[e.id].name} (${transferAmt})`
            : `Deposit ${RESOURCES[e.id].name} (${transferAmt})`;
          return `<button type="button" class="${cls}" data-qt-action="deposit" data-qt-res="${esc(e.id)}" data-qt-q="${esc(e.quality ?? '')}" data-qt-amt="${e.amount}" title="${esc(title)}" ${disabled}>${getResourceIconSvg(e.id, 12)}<span>${e.amount}</span>${qTag}</button>`;
        })
        .join('');
      rows.push(
        `<div class="orbit-qt-row"><span class="orbit-qt-lbl give" title="Deposit to Planet (Needs first)">GIVE ↑</span>${btns}</div>`,
      );
    }

    this.orbitQuickTransfer.innerHTML = rows.join('');
    this.orbitQuickTransfer.classList.remove('hidden');
  }

  private updateWorldHud(
    state: GameState,
    player: PlayerShip,
    stats: ReturnType<typeof computeShipStats>,
    cargoUsed: number,
  ): void {
    if (!this.worldHudLayer) return;
    const project = this.callbacks.worldToScreen;
    if (!project) return;

    const layerW = this.worldHudLayer.clientWidth || 390;
    const layerH = this.worldHudLayer.clientHeight || 760;

    // 1. Inline Ship Vitals (Shield, Hull, Fuel + Boost Cooldown) & Cargo Icons
    if (this.shipHudEl) {
      if (!player.alive) {
        this.shipHudEl.classList.add('hidden');
      } else {
        this.shipHudEl.classList.remove('hidden');

        const shieldPct = clamp(
          Math.round((player.shield / Math.max(1, stats.maxShield)) * 100),
          0,
          100,
        );
        if (this.shipBarShld && shieldPct !== this.lastShieldPct) {
          this.shipBarShld.style.width = `${shieldPct}%`;
          this.lastShieldPct = shieldPct;
        }

        const hullPct = clamp(
          Math.round((player.hp / Math.max(1, stats.maxHp)) * 100),
          0,
          100,
        );
        const hullLow = hullPct <= 30;
        if (this.shipBarHull) {
          if (hullPct !== this.lastHullPct) {
            this.shipBarHull.style.width = `${hullPct}%`;
            this.lastHullPct = hullPct;
          }
          if (hullLow !== this.lastHullLow) {
            this.shipBarHull.classList.toggle('low', hullLow);
            this.lastHullLow = hullLow;
          }
        }

        const fuelPct = clamp(
          Math.round((player.fuel / Math.max(1, stats.fuelMax)) * 100),
          0,
          100,
        );
        const boostCd = player.boostCooldown ?? 0;
        const inCooldown = boostCd > 0.04;
        if (this.shipBarFuel) {
          if (fuelPct !== this.lastFuelPct) {
            this.shipBarFuel.style.width = `${fuelPct}%`;
            this.lastFuelPct = fuelPct;
          }
          if (inCooldown !== this.lastFuelCooldown) {
            this.shipBarFuel.classList.toggle('cooldown', inCooldown);
            this.lastFuelCooldown = inCooldown;
          }
        }

        if (this.shipFuelWaitEl) {
          const waitText = inCooldown ? `BOOST ${boostCd.toFixed(1)}s` : '';
          if (waitText !== this.lastFuelWaitText) {
            this.shipFuelWaitEl.textContent = waitText;
            this.shipFuelWaitEl.classList.toggle('hidden', !inCooldown);
            this.lastFuelWaitText = waitText;
          }
        }

        if (this.shipCargoEl) {
          const entries = listCargoEntries(player.cargo);
          const invCount = player.inventory.length;
          const cargoSig = `${cargoUsed}/${stats.cargoCapacity}|${entries.map((e) => `${e.id}:${e.quality ?? ''}:${e.amount}`).join(',')}|g:${invCount}`;
          if (cargoSig !== this.lastInlineCargoSig) {
            this.lastInlineCargoSig = cargoSig;
            const isFull = cargoUsed >= stats.cargoCapacity;
            const chips: string[] = [
              `<span class="ship-cargo-cap ${isFull ? 'full' : ''}">${cargoUsed}/${stats.cargoCapacity}</span>`,
            ];
            for (const e of entries.slice(0, 5)) {
              const meta = RESOURCES[e.id];
              const qMeta = e.quality ? QUALITY_META[e.quality] : null;
              const borderCol = qMeta ? qMeta.color : meta.color;
              const qDot = qMeta
                ? `<span style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span>`
                : '';
              chips.push(
                `<span class="ship-cargo-mini" style="border-color:${esc(borderCol)}66;">${getResourceIconSvg(e.id, 10)}<span style="color:${esc(meta.color)};">${e.amount}</span>${qDot}</span>`,
              );
            }
            if (entries.length > 5) {
              chips.push(`<span class="ship-cargo-mini">+${entries.length - 5}</span>`);
            }
            if (invCount > 0) {
              chips.push(
                `<span class="ship-cargo-mini" style="border-color:rgba(232,168,99,0.55);color:#f6dfc0;">★${invCount}</span>`,
              );
            }
            this.shipCargoEl.innerHTML = chips.join('');
          }
        }

        const shipScreen = project(player.x, player.y);
        const sx = clamp(Math.round(shipScreen.x), 74, Math.max(74, layerW - 74));
        const sy = clamp(Math.round(shipScreen.y + 26), 54, Math.max(54, layerH - 96));
        this.shipHudEl.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, 0)`;
      }
    }

    // 2. World-Anchored Planet Status Tags (Name, Needs/Outputs as Icons, Current Inventory as Icons)
    const halfViewH = HUD_VIEW_HEIGHT * 0.5;
    const halfViewW = halfViewH * (layerW / Math.max(1, layerH));
    const activePlanetIds = new Set<string>();

    for (const planet of state.planets) {
      if (!planet.discovered) continue;
      const dx = Math.abs(planet.x - player.x);
      const dy = Math.abs(planet.y - player.y);
      if (dx > halfViewW + planet.radius + 90 || dy > halfViewH + planet.radius + 90) {
        continue;
      }

      const anchorScreen = project(planet.x, planet.y - planet.radius - 10);
      if (
        anchorScreen.x < -80 ||
        anchorScreen.x > layerW + 80 ||
        anchorScreen.y < 36 ||
        anchorScreen.y > layerH + 40
      ) {
        continue;
      }

      activePlanetIds.add(planet.id);
      let entry = this.planetTagPool.get(planet.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'planet-world-tag';
        this.worldHudLayer.appendChild(el);
        entry = { el, sig: '' };
        this.planetTagPool.set(planet.id, entry);
      }

      const stockTotal = getCargoUsed(planet.stockpile);
      const storageCap = getColonyStorageCap(state, planet);
      const isFull = planet.owner === 'player' && stockTotal >= storageCap;
      const orderedStock =
        planet.owner === 'player'
          ? getColonyExtractOrderedEntries(planet)
          : listCargoEntries(planet.stockpile);

      let needsInfo =
        planet.owner === 'player' ? getColonyVisualNeedsIcons(state, planet) : null;
      const needsInput = Boolean(needsInfo && needsInfo.mode === 'need');

      const sig = `${planet.owner}:${planet.probed ? 1 : 0}:${planet.focus}:${planet.colonyTier}:${Math.round(planet.defenseHp)}:${stockTotal}/${storageCap}:${needsInfo ? `${needsInfo.mode}:${needsInfo.icons.join(',')}:${needsInfo.shortText}` : ''}:${orderedStock.map((e) => `${e.id}:${e.quality ?? ''}:${e.amount}`).join(',')}:${(planet.harvestResources ?? []).join(',')}`;

      if (entry.sig !== sig) {
        entry.sig = sig;
        const ownerCls =
          planet.owner === 'player'
            ? `player${needsInput ? ' needs-input' : ''}`
            : planet.owner === 'bandit'
              ? 'bandit'
              : 'neutral';
        entry.el.className = `planet-world-tag ${ownerCls}`;

        const roleIcon =
          planet.owner === 'player'
            ? getColonyFocusIconSvg(planet.focus, 11)
            : planet.owner === 'bandit'
              ? `<span style="color:#f0957f;font-size:10px;">☠</span>`
              : '';
        const lvlBadge =
          planet.owner === 'player'
            ? `<span class="planet-tag-lvl">L${planet.colonyTier}</span>`
            : !planet.probed
              ? `<span class="planet-tag-lvl">?</span>`
              : '';

        const pills: string[] = [];

        if (!planet.probed) {
          pills.push(`<span class="planet-tag-pill">◎ Probe</span>`);
        } else if (planet.owner === 'player' && needsInfo) {
          const iconHtml = needsInfo.icons
            .map((id) => getResourceIconSvg(id, 11))
            .join('');
          if (needsInfo.mode === 'need') {
            pills.push(
              `<span class="planet-tag-pill need" title="Colony Needs"><span>⚠</span>${iconHtml}${needsInfo.shortText ? `<span>${esc(needsInfo.shortText)}</span>` : ''}</span>`,
            );
          } else if (needsInfo.mode === 'produce') {
            pills.push(
              `<span class="planet-tag-pill produce" title="Producing"><span>→</span>${iconHtml}${needsInfo.shortText ? `<span>${esc(needsInfo.shortText)}</span>` : ''}</span>`,
            );
          } else {
            pills.push(
              `<span class="planet-tag-pill" title="Manufacturing">${iconHtml}<span>${esc(needsInfo.shortText)}</span></span>`,
            );
          }

          for (const st of orderedStock.slice(0, 3)) {
            const qCol = st.quality ? QUALITY_META[st.quality].color : RESOURCES[st.id].color;
            pills.push(
              `<span class="planet-tag-pill" style="border-color:${esc(qCol)}55;">${getResourceIconSvg(st.id, 11)}<span>${st.amount}</span></span>`,
            );
          }
          if (orderedStock.length > 3) {
            pills.push(`<span class="planet-tag-pill">+${orderedStock.length - 3}</span>`);
          }
          pills.push(
            `<span class="planet-tag-pill ${isFull ? 'full' : ''}">${stockTotal}/${storageCap}</span>`,
          );
        } else {
          // Neutral or Raider probed planet: show top 2 natural deposits as icons
          const topDeps = [...RAW_RESOURCES]
            .sort(
              (a, b) =>
                planet.deposits[b].ratePerSec +
                QUALITY_RANK[planet.deposits[b].quality] * 0.12 -
                (planet.deposits[a].ratePerSec +
                  QUALITY_RANK[planet.deposits[a].quality] * 0.12),
            )
            .slice(0, 2);
          for (const r of topDeps) {
            const dep = planet.deposits[r];
            const qMeta = QUALITY_META[dep.quality];
            pills.push(
              `<span class="planet-tag-pill" style="border-color:${esc(qMeta.color)}55;">${getResourceIconSvg(r, 11)}<span style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span></span>`,
            );
          }
          if (planet.owner === 'bandit' && planet.defenseHp > 0) {
            pills.push(
              `<span class="planet-tag-pill full">⛨${Math.round(planet.defenseHp)}</span>`,
            );
          }
        }

        entry.el.innerHTML = `
          <div class="planet-tag-hdr">${roleIcon}<span class="planet-tag-name">${esc(planet.name)}</span>${lvlBadge}</div>
          <div class="planet-tag-icons">${pills.join('')}</div>
        `;
      }

      // If planet sits low near the bottom orbit pill, flip tag above the planet disc
      let tx = clamp(Math.round(anchorScreen.x), 76, Math.max(76, layerW - 76));
      let ty = Math.round(anchorScreen.y);
      let flipAbove = false;
      const bottomClearance = this.activeOrbit ? 148 : 84;
      if (ty > layerH - bottomClearance) {
        const topAnchor = project(planet.x, planet.y + planet.radius + 10);
        ty = Math.max(52, Math.round(topAnchor.y));
        flipAbove = true;
      }
      entry.el.style.transform = flipAbove
        ? `translate3d(${tx}px, ${ty}px, 0) translate(-50%, -100%)`
        : `translate3d(${tx}px, ${ty}px, 0) translate(-50%, 0)`;
    }

    for (const [id, entry] of this.planetTagPool.entries()) {
      if (!activePlanetIds.has(id)) {
        entry.el.remove();
        this.planetTagPool.delete(id);
      }
    }
  }

  private updateBanners(state: GameState, player: PlayerShip): void {
    if (!this.bannerStack) return;
    const disruptedRoutes = state.routes.filter(
      (r) => r.ownerId === player.id && r.disrupted,
    );

    // Clear dismissed IDs once those routes recover so future raids show again
    const disruptedSet = new Set(disruptedRoutes.map((r) => r.id));
    for (const id of this.dismissedRaidRoutes) {
      if (!disruptedSet.has(id)) {
        this.dismissedRaidRoutes.delete(id);
      }
    }

    const visibleRaids = disruptedRoutes.filter(
      (r) => !this.dismissedRaidRoutes.has(r.id),
    );

    // Check Ring Hazard status
    const currentRing = getRingAtPosition(player.x, player.y);
    const maxSafeRing = getMaxSafeRing(state.unlockedTechs);
    const inRingHazard = currentRing > maxSafeRing;
    const boundaryR = getRingBoundaryRadius(maxSafeRing, state.worldRadius);
    const rFromOrigin = Math.hypot(player.x, player.y);
    const toBoundary = boundaryR - rFromOrigin;
    const nearBoundary =
      !inRingHazard && maxSafeRing < 4 && toBoundary > 0 && toBoundary <= RING_HAZARD_APPROACH_DIST;
    const overBoundary = inRingHazard ? Math.max(0, rFromOrigin - boundaryR) : 0;
    const hazardTechId = inRingHazard ? getRequiredRingTech(currentRing) : null;
    const hazardTechName = hazardTechId
      ? (TECH_TREE.find((t) => t.id === hazardTechId)?.name ?? `Ring ${currentRing} Shielding`)
      : `Ring ${currentRing} Shielding`;

    // Validate pinned guide directive: auto-unpin if completed so next objective can surface
    if (this.pinnedDirective && !isDirectiveStillValid(state, this.pinnedDirective)) {
      this.pinnedDirective = null;
      this.directiveCollapsed = false;
    }

    const liveEvents = (state.worldEvents ?? []).filter(
      (ev) => ev.phase === 'uninvestigated' || ev.phase === 'active',
    );
    const activeEscort = liveEvents.find(
      (ev) => ev.phase === 'active' && ev.kind === 'escort_convoy' && ev.escortStarted,
    );
    const trackedEvent = activeEscort ?? liveEvents.find((ev) => ev.tracked);
    const guide = trackedEvent ? null : getCampaignGuide(state);
    const activeDirective = this.pinnedDirective ?? guide?.nextDirective ?? null;

    let eventProgKey = '';
    if (trackedEvent) {
      if (trackedEvent.kind === 'escort_convoy' && trackedEvent.escortStarted) {
        const dest = trackedEvent.destLocationId
          ? getLocationById(state, trackedEvent.destLocationId)
          : undefined;
        const ship = trackedEvent.escortShipId
          ? state.enemies.find((e) => e.id === trackedEvent.escortShipId)
          : undefined;
        const startDist = Math.max(1, trackedEvent.escortStartDist ?? 1);
        const remDist = dest && ship ? Math.hypot(dest.x - ship.x, dest.y - ship.y) : startDist;
        const pct = clamp(Math.round((1 - remDist / startDist) * 100), 0, 100);
        eventProgKey = `esc:${pct}`;
      } else if (trackedEvent.kind === 'debris_field') {
        eventProgKey = `sal:${Math.round((trackedEvent.salvageProgress ?? 0) * 100)}:${trackedEvent.salvageStarted ? 1 : 0}`;
      }
    }

    const dirSig = this.directiveCollapsed
      ? this.pinnedDirective
        ? `collapsed:pin:${this.pinnedDirective.id}`
        : 'collapsed'
      : trackedEvent
        ? `ev:${trackedEvent.id}:${trackedEvent.phase}:${eventProgKey}`
        : activeDirective
          ? `d:${activeDirective.id}:${activeDirective.headline}:${activeDirective.ctaLabel}:${this.pinnedDirective ? 1 : 0}`
          : 'none';

    const sig = `${inRingHazard ? `haz:${currentRing}:${overBoundary > 120 ? 'deep' : 'grace'}` : nearBoundary ? `near:${Math.round(toBoundary / 20)}` : 'safe'}||${visibleRaids.map((r) => r.id).join(',')}||${dirSig}`;
    if (sig === this.lastBannerSig) return;
    this.lastBannerSig = sig;

    const chips: string[] = [];

    if (inRingHazard) {
      chips.push(
        `<div class="hud-banner-chip hazard" role="alert" data-banner-sheet="map" data-banner-target="tech">` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;">` +
            `<span style="flex-shrink:0;">☢ ${overBoundary > 120 ? 'TAKING DAMAGE' : 'TURN BACK'} · RING ${currentRing}</span>` +
            `<span style="font-size:10px;opacity:0.92;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${overBoundary > 120 ? 'Fly back inward' : `Need ${esc(hazardTechName)}`}</span>` +
          `</div>` +
          `<span style="font-size:10px;flex-shrink:0;">TECH ▸</span>` +
        `</div>`,
      );
    }

    if (nearBoundary) {
      chips.push(
        `<div class="hud-banner-chip caution" role="status">` +
          `<span>⚠ RING EDGE · ${Math.round(toBoundary)}m</span>` +
          `<span style="font-size:10px;opacity:0.92;">Needs ${esc(getRequiredRingTech(maxSafeRing + 1) ? (TECH_TREE.find((t) => t.id === getRequiredRingTech(maxSafeRing + 1))?.name ?? 'Ring Drive') : 'Ring Drive')}</span>` +
        `</div>`,
      );
    }

    for (const route of visibleRaids) {
      const fromName = getLocationById(state, route.fromPlanetId)?.name ?? 'Colony';
      const toName = getLocationById(state, route.toPlanetId)?.name ?? 'Target';
      const resIcon = getResourceIconSvg(route.resourceId, 12);
      chips.push(
        `<div class="hud-banner-chip raid" role="button" tabindex="0" data-banner-sheet="map" data-banner-target="routes">` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;">` +
            `<span style="flex-shrink:0;">⚠ RAIDER</span>` +
            `<span class="sd-raid-route-tag">${resIcon}<span>${esc(fromName)} → ${esc(toName)}</span></span>` +
          `</div>` +
          `<div style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">` +
            `<span style="font-size:10px;opacity:0.9;">ROUTES ▸</span>` +
            `<button type="button" class="sd-banner-dismiss" data-dismiss-raid="${esc(route.id)}" aria-label="Dismiss raider alert" title="Dismiss">✕</button>` +
          `</div>` +
        `</div>`,
      );
    }

    if (this.directiveCollapsed) {
      if (this.pinnedDirective) {
        const shortPin =
          this.pinnedDirective.headline.length > 26
            ? `${this.pinnedDirective.headline.slice(0, 25)}…`
            : this.pinnedDirective.headline;
        chips.push(
          `<div class="hud-banner-chip directive-mini" style="display:inline-flex;align-items:center;gap:6px;max-width:100%;">` +
            `<button type="button" data-toggle-directive="1" style="background:none;border:none;color:inherit;font:inherit;padding:0;cursor:pointer;display:inline-flex;align-items:center;gap:4px;min-width:0;">` +
              `<span>✦ ${esc(shortPin)}</span>` +
            `</button>` +
            `<button type="button" class="sd-banner-dismiss wide" data-untrack-directive="1" aria-label="Untrack objective" title="Untrack objective">Untrack ✕</button>` +
          `</div>`,
        );
      } else {
        chips.push(
          `<button type="button" class="hud-banner-chip directive-mini" data-toggle-directive="1" title="Show Campaign Objective">` +
            `<span>✦ GUIDE ▸</span>` +
          `</button>`,
        );
      }
    } else if (trackedEvent) {
      let headline = `? INVESTIGATE · Ring ${trackedEvent.ring}`;
      let chipClass = 'event';
      if (trackedEvent.phase === 'active') {
        if (trackedEvent.kind === 'escort_convoy') {
          chipClass = 'escort';
          const destName = trackedEvent.destLocationId
            ? (getLocationById(state, trackedEvent.destLocationId)?.name ?? 'Port')
            : 'Port';
          if (trackedEvent.escortStarted) {
            const pctStr = eventProgKey.startsWith('esc:') ? ` · ${eventProgKey.slice(4)}%` : '';
            headline = `⛨ ESCORT · ${trackedEvent.escortShipName ?? 'Convoy'} → ${destName}${pctStr}`;
          } else {
            headline = `⛨ DISTRESS · ${trackedEvent.escortShipName ?? 'Convoy'} (Fly Close & ESCORT)`;
          }
        } else if (trackedEvent.kind === 'named_raider') {
          headline = `☠ BOUNTY · ${trackedEvent.raiderName ?? trackedEvent.title}`;
        } else {
          const pct = Math.round((trackedEvent.salvageProgress ?? 0) * 100);
          headline = trackedEvent.salvageStarted
            ? `◈ SALVAGE · ${trackedEvent.title} (${pct}%)`
            : `◈ SALVAGE · ${trackedEvent.title} (Fly Close & EXTRACT)`;
        }
      }
      chips.push(
        `<div class="hud-banner-chip ${chipClass}" role="button" tabindex="0" data-directive-action="open_events">` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;">` +
            `<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(headline)}</span>` +
          `</div>` +
          `<div style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">` +
            `<span style="font-size:10px;opacity:0.9;">EVENTS ▸</span>` +
            `<button type="button" class="sd-banner-dismiss" data-toggle-directive="1" aria-label="Minimize objective" title="Minimize">−</button>` +
          `</div>` +
        `</div>`,
      );
    } else if (activeDirective) {
      const dir = activeDirective;
      const isPinned = Boolean(this.pinnedDirective);
      const roman = ['I', 'II', 'III', 'IV'][Math.max(0, Math.min(3, dir.act - 1))] ?? 'I';
      const targetAttr = dir.targetLocationId
        ? ` data-directive-target="${esc(dir.targetLocationId)}"`
        : '';
      const ringAttr = dir.targetRing !== undefined ? ` data-directive-ring="${dir.targetRing}"` : '';
      chips.push(
        `<div class="hud-banner-chip directive" role="button" tabindex="0" data-directive-action="${esc(dir.actionKind)}"${targetAttr}${ringAttr}>` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;">` +
            `<span style="color:#88b7c4;flex-shrink:0;">✦ ${roman}</span>` +
            `<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(dir.headline)}</span>` +
          `</div>` +
          `<div style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">` +
            `${
              isPinned
                ? `<button type="button" class="sd-banner-dismiss wide" data-untrack-directive="1" aria-label="Untrack objective" style="color:#f0957f;">Untrack ✕</button>`
                : `<span style="font-size:10px;color:#e8a863;">${esc(dir.ctaLabel)} ▸</span>`
            }` +
            `<button type="button" class="sd-banner-dismiss" data-toggle-directive="1" aria-label="Minimize objective" title="Minimize">−</button>` +
          `</div>` +
        `</div>`,
      );
    }

    this.bannerStack.innerHTML = chips.join('');
  }

  private updateOrbitAndContext(
    state: GameState,
    player: PlayerShip,
    orbit: OrbitTarget | null,
    cargoCapacity: number,
    cargoUsed: number,
  ): void {
    if (!orbit) {
      this.hideOrbitQuickTransfer();
      const nearbyEv = getNearbyInteractableEvent(state, player);
      if (nearbyEv && nearbyEv.inInteractRange) {
        const ev = nearbyEv.event;
        const diffMeta = EVENT_DIFFICULTY_META[ev.difficulty ?? 'low'];
        if (ev.kind === 'escort_convoy' && !ev.escortStarted) {
          const destName = ev.destLocationId
            ? (getLocationById(state, ev.destLocationId)?.name ?? 'Port')
            : 'Port';
          const relicTxt = ev.rewardRelics > 0 ? ` +${ev.rewardRelics} QRL` : '';
          const subHtml = `Escort to <strong>${esc(destName)}</strong> · <span style="color:#e8a863;">+${ev.rewardCredits} CR${relicTxt}</span>`;
          const evOrbitSig = `ev_esc:${ev.id}:${destName}:${ev.difficulty}`;
          if (evOrbitSig !== this.lastOrbitSig) {
            this.orbitPill?.classList.remove('hidden');
            this.orbitPill?.classList.remove('dockable');
            if (this.orbitName) {
              this.orbitName.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;color:#9bc4aa;"><span>⛨</span><span>${esc(ev.escortShipName ?? 'Stranded Convoy')}</span></span>`;
            }
            if (this.orbitTag) {
              this.orbitTag.innerHTML = `<span style="color:${esc(diffMeta.color)};">${esc(diffMeta.short)}</span> · DISTRESS R${ev.ring}`;
            }
            if (this.orbitSub) this.orbitSub.innerHTML = subHtml;
            this.extractWrap?.classList.add('hidden');
            this.lastOrbitSig = evOrbitSig;
          }

          const ctxSig = `ev_esc:${ev.id}`;
          this.activeEscortEventId = ev.id;
          this.activeSalvageEventId = null;
          if (ctxSig !== this.lastContextSig) {
            this.secondaryActionMode = 'escort_event';
            this.depositActionMode = 'none';
            this.btnPrimary?.classList.add('hidden');
            this.btnDeposit?.classList.add('hidden');
            this.btnSecondary?.classList.remove('hidden');
            if (this.icoSecondary) this.icoSecondary.textContent = '⛨';
            if (this.lblSecondary) this.lblSecondary.textContent = 'ESCORT';
            this.lastContextSig = ctxSig;
          }
          return;
        }

        if (ev.kind === 'debris_field') {
          const started = Boolean(ev.salvageStarted);
          const pct = clamp(Math.round((ev.salvageProgress ?? 0) * 100), 0, 100);
          const relicTxt = ev.rewardRelics > 0 ? ` +${ev.rewardRelics} QRL` : '';
          const gearTxt = ev.rewardPartRarity ? ` +${RARITY_META[ev.rewardPartRarity].name} Gear` : '';
          const subHtml = !started
            ? `Tap <strong>EXTRACT</strong> to deploy salvage beam · <span style="color:#e8a863;">+${ev.rewardCredits} CR${relicTxt}${gearTxt}</span>`
            : ev.trapTriggered
              ? `<span style="color:#f0957f;font-weight:600;">Scavenger Ambush!</span> Stay inside ring (${pct}%)`
              : `Salvage beam locked · Hold orbit (${pct}%)`;
          const evOrbitSig = `ev_deb:${ev.id}:${started ? 1 : 0}:${pct}:${ev.trapTriggered ? 1 : 0}:${ev.difficulty}`;
          if (evOrbitSig !== this.lastOrbitSig) {
            this.orbitPill?.classList.remove('hidden');
            this.orbitPill?.classList.remove('dockable');
            if (this.orbitName) {
              this.orbitName.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;color:#e8a863;"><span>◈</span><span>${esc(ev.title)}</span></span>`;
            }
            if (this.orbitTag) {
              this.orbitTag.innerHTML = started
                ? `SALVAGING · ${pct}%`
                : `<span style="color:${esc(diffMeta.color)};">${esc(diffMeta.short)}</span> · SALVAGE R${ev.ring}`;
            }
            if (this.orbitSub) this.orbitSub.innerHTML = subHtml;
            if (started) {
              this.extractWrap?.classList.remove('hidden');
            } else {
              this.extractWrap?.classList.add('hidden');
            }
            this.lastOrbitSig = evOrbitSig;
          }
          if (started && this.extractBar) {
            if (pct !== this.lastExtractPct) {
              this.extractBar.style.width = `${pct}%`;
              this.lastExtractPct = pct;
            }
            if (this.lastExtractColor !== '#e8a863') {
              this.extractBar.style.background = '#e8a863';
              this.lastExtractColor = '#e8a863';
            }
          }

          this.activeEscortEventId = null;
          if (!started) {
            this.activeSalvageEventId = ev.id;
            const ctxSig = `ev_sal:${ev.id}`;
            if (ctxSig !== this.lastContextSig) {
              this.secondaryActionMode = 'salvage_event';
              this.depositActionMode = 'none';
              this.btnPrimary?.classList.add('hidden');
              this.btnDeposit?.classList.add('hidden');
              this.btnSecondary?.classList.remove('hidden');
              if (this.icoSecondary) this.icoSecondary.textContent = '◈';
              if (this.lblSecondary) this.lblSecondary.textContent = 'EXTRACT';
              this.lastContextSig = ctxSig;
            }
          } else {
            this.activeSalvageEventId = null;
            if (this.lastContextSig !== 'none') {
              this.btnPrimary?.classList.add('hidden');
              this.btnSecondary?.classList.add('hidden');
              this.btnDeposit?.classList.add('hidden');
              this.secondaryActionMode = 'none';
              this.depositActionMode = 'none';
              this.lastContextSig = 'none';
            }
          }
          return;
        }
      }

      this.activeEscortEventId = null;
      this.activeSalvageEventId = null;
      if (this.lastOrbitSig !== 'none') {
        this.orbitPill?.classList.add('hidden');
        this.orbitPill?.classList.remove('dockable');
        this.extractWrap?.classList.add('hidden');
        this.lastOrbitSig = 'none';
      }
      if (this.lastContextSig !== 'none') {
        this.btnPrimary?.classList.add('hidden');
        this.btnSecondary?.classList.add('hidden');
        this.btnDeposit?.classList.add('hidden');
        this.secondaryActionMode = 'none';
        this.depositActionMode = 'none';
        this.lastContextSig = 'none';
      }
      return;
    }

    this.activeEscortEventId = null;
    this.activeSalvageEventId = null;

    if (orbit.kind === 'planet' && orbit.planet) {
      const p = orbit.planet;
      const isBanditSiege = p.owner === 'bandit' && p.defenseHp > 0;
      const stockTotal = getCargoUsed(p.stockpile);
      const storageCap = getColonyStorageCap(state, p);
      const stockEntries =
        p.owner === 'player'
          ? getColonyExtractOrderedEntries(p)
          : listCargoEntries(p.stockpile);
      const isFull = stockTotal >= storageCap;
      const isExtracting = player.extractingPlanetId === p.id;
      const isDepositing = player.depositingPlanetId === p.id;
      const depositableCount = getDepositableCargoCount(player);

      const tagText = p.probed
        ? p.owner === 'player'
          ? `${COLONY_FOCUSES[p.focus].short.toUpperCase()} LV${p.colonyTier}${isFull ? ' · FULL' : ''}`
          : ownerLabel(p.owner, state.playerFaction.name)
        : `${ownerLabel(p.owner, state.playerFaction.name)} · UNPROBED`;

      const tagHtml =
        p.probed && p.owner === 'player'
          ? `${getColonyFocusIconSvg(p.focus, 12)}<span>${esc(tagText)}</span>`
          : esc(tagText);

      const defLvl = p.defenseLevel ?? 0;
      const defChip =
        defLvl > 0
          ? `<span class="orbit-res-chip" style="color:#a7d2de;border-color:rgba(136,183,196,0.35);">DEF ${defLvl}</span>`
          : '';

      // Bottom-center orbit bar: planet stats (storage, defenses, resource chips, extraction/deposit)
      let subHtml = '';
      if (isBanditSiege) {
        subHtml = `Raider Defense HP: ${Math.round(p.defenseHp)} / ${Math.round(p.maxDefenseHp)}`;
      } else if (!p.probed) {
        subHtml = `Unprobed · Launch Probe (${getProbeCost()} CR) or Dock`;
      } else if (p.owner === 'player') {
        const orbitNeed = getColonyOrbitNeedsStatus(state, p);
        const needChip = orbitNeed
          ? orbitNeed.isMissingInput
            ? `<span class="orbit-res-chip" style="color:#fce3c2;border-color:rgba(232,168,99,0.55);background:rgba(232,168,99,0.16);">${esc(orbitNeed.label)}</span>`
            : `<span class="orbit-res-chip" style="color:#b5dfc4;border-color:rgba(126,168,142,0.45);">${esc(orbitNeed.label)}</span>`
          : '';

        if (stockEntries.length > 0) {
          const chips = stockEntries
            .slice(0, needChip ? 2 : 3)
            .map((e) => {
              const qMeta = e.quality ? QUALITY_META[e.quality] : null;
              const qTag = qMeta
                ? `<span style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span>`
                : '';
              return `<span class="orbit-res-chip">${getResourceIconSvg(e.id, 12)}<span>${e.amount}</span>${qTag}</span>`;
            })
            .join('');
          const statusPrefix = isDepositing
            ? `<span style="color:#e8a863;font-weight:600;">Depositing…</span>`
            : isExtracting
              ? `<span style="color:#7ea88e;font-weight:600;">Extracting…</span>`
              : `<span style="color:#a9b0c2;">${stockTotal}/${storageCap}</span>`;
          subHtml = `<div class="orbit-res-row">${statusPrefix}${needChip}${defChip}${chips}</div>`;
        } else {
          const activeList = p.harvestResources ?? [];
          const statusPrefix = isDepositing
            ? `<span style="color:#e8a863;font-weight:600;">Depositing…</span>${needChip}`
            : p.focus === 'harvesting'
              ? activeList.length > 0
                ? activeList
                    .map((r) => {
                      const effQ = getEffectiveHarvestQuality(p, r);
                      const qMeta = QUALITY_META[effQ];
                      return `<span class="orbit-res-chip">${getResourceIconSvg(r, 12)}<span style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span></span>`;
                    })
                    .join('')
                : `<span style="color:#e8a863;">Select harvest ore</span>`
              : needChip || `<span>${esc(COLONY_FOCUSES[p.focus].name)}</span>`;
          subHtml = `<div class="orbit-res-row">${statusPrefix}${defChip}<span style="color:#a9b0c2;">0/${storageCap}</span></div>`;
        }
      } else {
        const primary = p.harvestResources?.[0] ?? 'silica';
        const bestDep = p.deposits[primary];
        const qMeta = QUALITY_META[bestDep.quality];
        subHtml = `<div class="orbit-res-row"><span class="orbit-res-chip">${getResourceIconSvg(primary, 12)}<span>${bestDep.ratePerSec.toFixed(2)}/s</span><span style="color:${esc(qMeta.color)};">${esc(qMeta.short)} · ${Math.round(bestDep.purityRating * 100)}%</span></span><span>Dock to colonize</span></div>`;
      }

      const orbitSig = `p:${p.id}:${tagText}:${p.focus}:${subHtml}:${isBanditSiege ? 1 : 0}:${stockTotal}:${storageCap}:${p.owner}:${isExtracting ? 1 : 0}:${isDepositing ? 1 : 0}:${orbit.inDockRange ? 1 : 0}`;
      if (orbitSig !== this.lastOrbitSig) {
        this.orbitPill?.classList.remove('hidden');
        this.orbitPill?.classList.toggle('dockable', orbit.inDockRange);
        if (this.orbitName) {
          this.orbitName.innerHTML =
            p.owner === 'player'
              ? `<span style="display:inline-flex;align-items:center;gap:5px;">${getFactionIconSvg(state.playerFaction.iconId, state.playerFaction.color, 14)}<span>${esc(p.name)}</span></span>`
              : `<span style="display:inline-flex;align-items:center;gap:5px;"><span>${esc(p.name)}</span></span>`;
        }
        if (this.orbitTag) this.orbitTag.innerHTML = tagHtml;
        if (this.orbitSub) this.orbitSub.innerHTML = subHtml;
        if (isBanditSiege || p.owner === 'player') {
          this.extractWrap?.classList.remove('hidden');
        } else {
          this.extractWrap?.classList.add('hidden');
        }
        this.lastOrbitSig = orbitSig;
      }

      if (isBanditSiege || p.owner === 'player') {
        const pct = isBanditSiege
          ? clamp(Math.round((p.defenseHp / Math.max(1, p.maxDefenseHp)) * 100), 0, 100)
          : clamp(Math.round((stockTotal / Math.max(1, storageCap)) * 100), 0, 100);
        const color = isBanditSiege
          ? '#d46b54'
          : isDepositing
            ? '#e8a863'
            : isExtracting
              ? '#88b7c4'
              : isFull
                ? '#e8a863'
                : '#7ea88e';
        if (this.extractBar) {
          if (pct !== this.lastExtractPct) {
            this.extractBar.style.width = `${pct}%`;
            this.lastExtractPct = pct;
          }
          if (color !== this.lastExtractColor) {
            this.extractBar.style.background = color;
            this.lastExtractColor = color;
          }
        }
      }

      // Context buttons only active when inside dock range
      const wantSecondary: 'none' | 'probe' | 'extract' = !orbit.inDockRange
        ? 'none'
        : !p.probed
          ? 'probe'
          : p.owner === 'player' && (stockTotal > 0 || isExtracting)
            ? 'extract'
            : 'none';
      const wantDeposit: 'none' | 'deposit' =
        orbit.inDockRange &&
        p.owner === 'player' &&
        ((depositableCount > 0 && stockTotal < storageCap) || isDepositing)
          ? 'deposit'
          : 'none';

      const ctxSig = `p:${orbit.inDockRange ? 1 : 0}:${wantSecondary}:${isExtracting ? 1 : 0}:${wantDeposit}:${isDepositing ? 1 : 0}`;
      if (ctxSig !== this.lastContextSig) {
        this.secondaryActionMode = wantSecondary;
        this.depositActionMode = wantDeposit;
        if (orbit.inDockRange) {
          this.btnPrimary?.classList.remove('hidden');
          if (this.lblPrimary) this.lblPrimary.textContent = 'DOCK';
        } else {
          this.btnPrimary?.classList.add('hidden');
        }

        if (wantSecondary === 'probe') {
          this.btnSecondary?.classList.remove('hidden');
          if (this.icoSecondary) this.icoSecondary.textContent = '◎';
          if (this.lblSecondary) this.lblSecondary.textContent = 'PROBE';
        } else if (wantSecondary === 'extract') {
          this.btnSecondary?.classList.remove('hidden');
          if (this.icoSecondary) this.icoSecondary.textContent = isExtracting ? '■' : '↓';
          if (this.lblSecondary) this.lblSecondary.textContent = isExtracting ? 'STOP' : 'EXTRACT';
        } else {
          this.btnSecondary?.classList.add('hidden');
        }

        if (wantDeposit === 'deposit') {
          this.btnDeposit?.classList.remove('hidden');
          if (this.icoDeposit) this.icoDeposit.textContent = isDepositing ? '■' : '↑';
          if (this.lblDeposit) this.lblDeposit.textContent = isDepositing ? 'STOP' : 'DEPOSIT';
        } else {
          this.btnDeposit?.classList.add('hidden');
        }

        this.lastContextSig = ctxSig;
      }
      this.updateOrbitQuickTransfer(
        state,
        player,
        p,
        orbit.inDockRange,
        cargoUsed,
        cargoCapacity,
        stockTotal,
        storageCap,
      );
      return;
    }

    if (orbit.kind === 'station' && orbit.station) {
      this.hideOrbitQuickTransfer();
      const s = orbit.station;
      const tag = s.isBlackMarket ? 'BLACK MARKET' : 'TRADE STATION';
      const preview = getStationCargoPreview(state, s, player);
      const isSelling = player.sellingStationId === s.id;
      const sellableCount = getSellableCargoCount(player);

      let subHtml = '';
      if (isSelling || preview.items.length > 0 || preview.relicsHeld > 0 || player.inventory.length > 0) {
        const chips: string[] = [];
        if (isSelling) {
          chips.push(`<span style="color:#e8a863;font-weight:600;">Selling… (${sellableCount} left)</span>`);
        } else if (preview.totalSellValue > 0) {
          chips.push(`<span style="color:#e8a863;font-weight:600;">Sell: ${preview.totalSellValue} CR</span>`);
        }
        for (const it of preview.items.slice(0, 2)) {
          chips.push(
            `<span class="orbit-res-chip">${getResourceIconSvg(it.id, 12)}<span>${it.unitPrice}CR</span></span>`,
          );
        }
        if (preview.relicsHeld > 0) {
          chips.push(
            `<span class="orbit-res-chip">${getResourceIconSvg('relics', 12)}<span>+${preview.relicCreditValue} CR</span></span>`,
          );
        }
        if (player.inventory.length > 0) {
          chips.push(`<span class="orbit-res-chip">${player.inventory.length} Gear</span>`);
        }
        subHtml = `<div class="orbit-res-row">${chips.join('')}</div>`;
      } else {
        subHtml = `Buy/Sell Base & Alloys · Sell Gear · QRL → CR`;
      }

      const orbitSig = `s:${s.id}:${tag}:${subHtml}:${orbit.inDockRange ? 1 : 0}:${isSelling ? 1 : 0}:${sellableCount}`;
      if (orbitSig !== this.lastOrbitSig) {
        this.orbitPill?.classList.remove('hidden');
        this.orbitPill?.classList.toggle('dockable', orbit.inDockRange);
        if (this.orbitName) this.orbitName.textContent = s.name;
        if (this.orbitTag) this.orbitTag.textContent = tag;
        if (this.orbitSub) this.orbitSub.innerHTML = subHtml;
        if (isSelling) {
          this.extractWrap?.classList.remove('hidden');
        } else {
          this.extractWrap?.classList.add('hidden');
        }
        this.lastOrbitSig = orbitSig;
      }

      if (isSelling && this.extractBar) {
        const pct = clamp(
          Math.max(10, Math.round((sellableCount / Math.max(1, cargoCapacity)) * 100)),
          0,
          100,
        );
        if (pct !== this.lastExtractPct) {
          this.extractBar.style.width = `${pct}%`;
          this.lastExtractPct = pct;
        }
        if (this.lastExtractColor !== '#e8a863') {
          this.extractBar.style.background = '#e8a863';
          this.lastExtractColor = '#e8a863';
        }
      }

      const wantSell: 'none' | 'sell_all' =
        orbit.inDockRange && (sellableCount > 0 || isSelling) ? 'sell_all' : 'none';
      const ctxSig = `s:${orbit.inDockRange ? 1 : 0}:${wantSell}:${isSelling ? 1 : 0}`;
      if (ctxSig !== this.lastContextSig) {
        this.secondaryActionMode = 'none';
        this.depositActionMode = wantSell;
        if (orbit.inDockRange) {
          this.btnPrimary?.classList.remove('hidden');
          if (this.lblPrimary) this.lblPrimary.textContent = 'DOCK';
        } else {
          this.btnPrimary?.classList.add('hidden');
        }
        this.btnSecondary?.classList.add('hidden');

        if (wantSell === 'sell_all') {
          this.btnDeposit?.classList.remove('hidden');
          if (this.icoDeposit) this.icoDeposit.textContent = isSelling ? '■' : '↑';
          if (this.lblDeposit) this.lblDeposit.textContent = isSelling ? 'STOP' : 'SELL ALL';
        } else {
          this.btnDeposit?.classList.add('hidden');
        }

        this.lastContextSig = ctxSig;
      }
    }
  }

  private countShipUpgrades(player: PlayerShip): number {
    let upgrades = 0;
    for (const candidate of player.inventory) {
      const slots = player.loadout[candidate.slot] ?? [];
      const hasBetter = slots.some(
        (equipped) => compareParts(candidate, equipped).verdict === 'better',
      );
      if (hasBetter) upgrades += 1;
    }
    return upgrades;
  }

  private updateNavBadges(state: GameState, player: PlayerShip): void {
    const raided = state.routes.filter(
      (r) => r.ownerId === player.id && r.disrupted,
    ).length;
    const liveEvents = (state.worldEvents ?? []).filter(
      (ev) => ev.phase === 'uninvestigated' || ev.phase === 'active',
    );
    const activeEvents = liveEvents.filter((ev) => ev.phase === 'active').length;
    const unseenInvCount = this.getUnseenInventoryCount(state);
    const upgradeCount = this.countShipUpgrades(player);

    const sig = `${raided}:${liveEvents.length}:${activeEvents}:${unseenInvCount}:${upgradeCount}`;
    if (sig === this.lastBadgesSig) return;
    this.lastBadgesSig = sig;

    if (this.badgeShipQuick) {
      if (upgradeCount > 0) {
        this.badgeShipQuick.textContent = `▲${upgradeCount}`;
        this.badgeShipQuick.style.background = '#7ea88e';
        this.badgeShipQuick.style.color = '#141722';
        this.badgeShipQuick.classList.remove('hidden');
      } else if (unseenInvCount > 0) {
        this.badgeShipQuick.textContent = String(unseenInvCount);
        this.badgeShipQuick.style.background = '#e8a863';
        this.badgeShipQuick.style.color = '#141722';
        this.badgeShipQuick.classList.remove('hidden');
      } else {
        this.badgeShipQuick.textContent = '';
        this.badgeShipQuick.classList.add('hidden');
      }
    }

    if (this.badgeNavTotal) {
      if (raided > 0) {
        this.badgeNavTotal.textContent = String(raided);
        this.badgeNavTotal.style.background = '#d46b54';
        this.badgeNavTotal.style.color = '#141722';
        this.badgeNavTotal.classList.remove('hidden');
      } else if (activeEvents > 0) {
        this.badgeNavTotal.textContent = String(liveEvents.length);
        this.badgeNavTotal.style.background = '#7ea88e';
        this.badgeNavTotal.style.color = '#141722';
        this.badgeNavTotal.classList.remove('hidden');
      } else if (liveEvents.length > 0) {
        this.badgeNavTotal.textContent = String(liveEvents.length);
        this.badgeNavTotal.style.background = '#e8a863';
        this.badgeNavTotal.style.color = '#141722';
        this.badgeNavTotal.classList.remove('hidden');
      } else {
        this.badgeNavTotal.textContent = '';
        this.badgeNavTotal.classList.add('hidden');
      }
    }
  }

  private updateWaypoints(
    state: GameState,
    player: PlayerShip,
    _cargoUsed: number,
    _cargoCapacity: number,
  ): void {
    if (!this.waypointLayer) return;

    const items: WaypointItem[] = [];
    const pinnedPlanetIds = new Set<string>();

    // 1. Live Frontier Random Events (tracked events always + up to 2 nearby within 1800u)
    const liveEvents = (state.worldEvents ?? [])
      .filter((ev) => ev.phase === 'uninvestigated' || ev.phase === 'active')
      .map((ev) => {
        let tx = ev.x;
        let ty = ev.y;
        if (ev.phase === 'active' && (ev.escortShipId || ev.raiderShipId)) {
          const ship = state.enemies.find(
            (e) => e.id === (ev.escortShipId ?? ev.raiderShipId) && e.hp > 0,
          );
          if (ship) {
            tx = ship.x;
            ty = ship.y;
          }
        }
        return { ev, tx, ty, dist: Math.hypot(tx - player.x, ty - player.y) };
      })
      .sort((a, b) => {
        if (a.ev.tracked !== b.ev.tracked) return a.ev.tracked ? -1 : 1;
        return a.dist - b.dist;
      });

    let nonTrackedShown = 0;
    for (const { ev, tx, ty, dist } of liveEvents) {
      const show = ev.tracked || (ev.phase === 'active' && ev.escortStarted) || (dist <= 1800 && nonTrackedShown < 2);
      if (!show) continue;
      if (!ev.tracked) nonTrackedShown += 1;

      if (ev.phase === 'uninvestigated') {
        items.push({
          key: `ev-${ev.id}`,
          x: tx,
          y: ty,
          label: `INVESTIGATE R${ev.ring}`,
          glyph: '?',
          kind: 'event',
        });
      } else if (ev.kind === 'named_raider') {
        items.push({
          key: `ev-${ev.id}`,
          x: tx,
          y: ty,
          label: ev.raiderName ?? 'RAIDER',
          glyph: '☠',
          kind: 'raid',
        });
      } else if (ev.kind === 'debris_field') {
        items.push({
          key: `ev-${ev.id}`,
          x: tx,
          y: ty,
          label: 'SALVAGE',
          glyph: '◈',
          kind: 'event',
        });
      } else if (ev.kind === 'escort_convoy') {
        items.push({
          key: `ev-${ev.id}`,
          x: tx,
          y: ty,
          label: ev.escortStarted ? (ev.escortShipName ?? 'CONVOY') : 'ESCORT',
          glyph: '⛨',
          kind: 'escort',
        });
        if (ev.escortStarted && ev.destLocationId) {
          const dest = getLocationById(state, ev.destLocationId);
          if (dest) {
            if ('biome' in dest) pinnedPlanetIds.add(dest.id);
            items.push({
              key: `ev-dest-${ev.id}`,
              x: dest.x,
              y: dest.y,
              label: `DEST · ${dest.name}`,
              glyph: '⛨',
              kind: 'escort',
            });
          }
        }
      }
    }

    // 2. Disrupted routes
    for (const r of state.routes) {
      if (r.ownerId !== player.id || !r.disrupted) continue;
      const raidEnemy = state.enemies.find((e) => e.routeRaidId === r.id);
      if (raidEnemy) {
        items.push({
          key: `raid-${r.id}`,
          x: raidEnemy.x,
          y: raidEnemy.y,
          label: 'RAID',
          glyph: '⚠',
          kind: 'raid',
        });
      } else {
        const fromLoc =
          state.planets.find((p) => p.id === r.fromPlanetId) ??
          state.stations.find((s) => s.id === r.fromPlanetId);
        const toLoc =
          state.planets.find((p) => p.id === r.toPlanetId) ??
          state.stations.find((s) => s.id === r.toPlanetId);
        if (fromLoc && toLoc) {
          items.push({
            key: `raid-${r.id}`,
            x: (fromLoc.x + toLoc.x) * 0.5,
            y: (fromLoc.y + toLoc.y) * 0.5,
            label: 'RAID',
            glyph: '⚠',
            kind: 'raid',
          });
        }
      }
    }

    // 3. Optional map / guide waypoint pin — auto-clears once the ship reaches the waypoint
    if (this.trackedLocationId) {
      const loc =
        state.planets.find((p) => p.id === this.trackedLocationId) ??
        state.stations.find((s) => s.id === this.trackedLocationId);
      if (!loc || shouldClearTrackedWaypoint(player, loc)) {
        this.trackedLocationId = null;
      } else {
        if ('biome' in loc) {
          pinnedPlanetIds.add(loc.id);
        }
        items.push({
          key: 'pin',
          x: loc.x,
          y: loc.y,
          label: loc.discovered ? loc.name : `UNCHARTED · R${loc.ring}`,
          glyph: loc.discovered ? '◎' : '?',
          kind: loc.discovered ? 'pin' : 'signal',
        });
      }
    }

    // 4. Nearby undiscovered planets (? mystery edge tags within 1400u)
    const nearbyUncharted = state.planets
      .filter((p) => !p.discovered && !pinnedPlanetIds.has(p.id))
      .map((p) => ({ p, dist: Math.hypot(p.x - player.x, p.y - player.y) }))
      .filter((e) => e.dist >= 260 && e.dist <= 1400)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 2);

    for (const { p } of nearbyUncharted) {
      items.push({
        key: `unk-${p.id}`,
        x: p.x,
        y: p.y,
        label: `R${p.ring}`,
        glyph: '?',
        kind: 'signal',
      });
    }

    const w = this.waypointLayer.clientWidth || 390;
    const h = this.waypointLayer.clientHeight || 760;
    const cx = w * 0.5;
    const cy = h * 0.5;

    // Dynamically measure #hud-top height so edge tags clear the slim top bar & active banners
    let dynamicHudBottom = 64;
    if (this.hudTopEl && !this.hudTopEl.classList.contains('hidden')) {
      const layerRect = this.waypointLayer.getBoundingClientRect();
      const topRect = this.hudTopEl.getBoundingClientRect();
      if (topRect.height > 0) {
        dynamicHudBottom = Math.max(64, topRect.bottom - layerRect.top);
      }
    }
    const padX = 70;
    const padTop = clamp(Math.ceil(dynamicHudBottom + 18), 82, Math.max(150, h * 0.45));
    const padBottom = 116;

    const activeKeys = new Set<string>();

    for (const item of items) {
      const dx = item.x - player.x;
      const dy = item.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 260) continue;

      activeKeys.add(item.key);
      let el = this.waypointPool.get(item.key);
      const pinClass = `sd-waypoint-pin ${item.kind}`;
      if (!el) {
        el = document.createElement('div');
        el.className = pinClass;
        const arrow = document.createElement('span');
        arrow.className = 'sd-wp-arrow';
        arrow.style.display = 'inline-block';
        arrow.textContent = '➤';
        const text = document.createElement('span');
        text.className = 'sd-wp-text';
        el.appendChild(arrow);
        el.appendChild(text);
        this.waypointLayer.appendChild(el);
        this.waypointPool.set(item.key, el);
      } else if (el.className !== pinClass) {
        el.className = pinClass;
      }

      const ux = dx / dist;
      const screenUy = -dy / dist;
      const maxRight = w - padX - cx;
      const maxLeft = cx - padX;
      const maxDown = h - padBottom - cy;
      const maxUp = Math.max(24, cy - padTop);

      let t = Infinity;
      if (ux > 0.001) t = Math.min(t, maxRight / ux);
      else if (ux < -0.001) t = Math.min(t, -maxLeft / ux);
      if (screenUy > 0.001) t = Math.min(t, maxDown / screenUy);
      else if (screenUy < -0.001) t = Math.min(t, -maxUp / screenUy);

      const px = clamp(cx + ux * t, padX, w - padX);
      const py = clamp(cy + screenUy * t, padTop, h - padBottom);
      const distLabel = dist >= 1000 ? `${(dist / 1000).toFixed(1)}k` : `${Math.round(dist)}`;
      const deg = (Math.atan2(screenUy, ux) * 180) / Math.PI;

      const arrowEl = el.firstElementChild as HTMLElement | null;
      const textEl = el.lastElementChild as HTMLElement | null;
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (textEl) {
        textEl.textContent = `${item.glyph} ${distLabel}`;
      }
      el.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -50%)`;
    }

    // 5. Off-screen enemy threat indicators
    const nearbyOffscreenEnemies = computeTrackedOffscreenEnemies(
      state.enemies,
      player,
      w,
      h,
      this.trackedEnemyIds,
      ENEMY_TRACK_MAX_DIST,
      6,
    );

    const ePadX = 34;
    const ePadTop = clamp(Math.ceil(dynamicHudBottom + 12), 104, Math.max(150, h * 0.45));
    const ePadBottom = 94;
    const eMaxRight = w - ePadX - cx;
    const eMaxLeft = cx - ePadX;
    const eMaxDown = h - ePadBottom - cy;
    const eMaxUp = Math.max(24, cy - ePadTop);

    for (const { enemy, dx, dy, dist, isScannerThreat } of nearbyOffscreenEnemies) {
      const key = `enemy-${enemy.id}`;
      activeKeys.add(key);

      const isHeavy = enemy.enemyClass === 'dreadnought' || enemy.kind === 'bounty';
      const variantClass = isScannerThreat
        ? 'sd-enemy-edge-pin scanner'
        : enemy.aiState === 'chasing'
          ? 'sd-enemy-edge-pin chasing'
          : isHeavy
            ? 'sd-enemy-edge-pin heavy'
            : 'sd-enemy-edge-pin';

      let el = this.waypointPool.get(key);
      if (!el) {
        el = document.createElement('div');
        const arrow = document.createElement('span');
        arrow.className = 'sd-wp-arrow';
        arrow.style.display = 'inline-block';
        arrow.textContent = '➤';
        const text = document.createElement('span');
        text.className = 'sd-wp-text';
        el.appendChild(arrow);
        el.appendChild(text);
        this.waypointLayer.appendChild(el);
        this.waypointPool.set(key, el);
      }
      if (el.className !== variantClass) {
        el.className = variantClass;
      }

      const ux = dx / dist;
      const screenUy = -dy / dist;

      let t = Infinity;
      if (ux > 0.001) t = Math.min(t, eMaxRight / ux);
      else if (ux < -0.001) t = Math.min(t, -eMaxLeft / ux);
      if (screenUy > 0.001) t = Math.min(t, eMaxDown / screenUy);
      else if (screenUy < -0.001) t = Math.min(t, -eMaxUp / screenUy);

      const px = clamp(cx + ux * t, ePadX, w - ePadX);
      const py = clamp(cy + screenUy * t, ePadTop, h - ePadBottom);
      const deg = (Math.atan2(screenUy, ux) * 180) / Math.PI;
      const distLabel = `${Math.round(dist)}`;
      const glyph = isScannerThreat
        ? '◈'
        : isHeavy
          ? '◆'
          : enemy.enemyClass === 'pack'
            ? '▲'
            : enemy.enemyClass === 'scout'
              ? '▸'
              : '•';

      const arrowEl = el.firstElementChild as HTMLElement | null;
      const textEl = el.lastElementChild as HTMLElement | null;
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (textEl) {
        textEl.textContent = `${glyph}${distLabel}`;
      }

      const proximityAlpha =
        enemy.aiState === 'chasing'
          ? 1
          : clamp(1.08 - (dist / ENEMY_TRACK_MAX_DIST) * 0.52, 0.55, 0.96);
      el.style.opacity = proximityAlpha.toFixed(2);
      el.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -50%)`;
    }

    // 6. Approaching discovered planet indicators (direction, alliance, and colony role)
    const approachingPlanets = computeApproachingDiscoveredPlanets(
      state.planets,
      player,
      w,
      h,
      pinnedPlanetIds,
      PLANET_APPROACH_MAX_DIST,
      2,
    );

    const pPadX = 46;
    const pPadTop = padTop;
    const pPadBottom = 114;
    const pMaxRight = w - pPadX - cx;
    const pMaxLeft = cx - pPadX;
    const pMaxDown = h - pPadBottom - cy;
    const pMaxUp = Math.max(24, cy - pPadTop);
    const pf = state.playerFaction;

    for (const { planet, dx, dy, dist, isHeadingToward } of approachingPlanets) {
      const key = `approach-${planet.id}`;
      activeKeys.add(key);

      const ownerCls =
        planet.owner === 'player'
          ? 'player'
          : planet.owner === 'bandit'
            ? 'bandit'
            : 'neutral';
      const variantClass = `sd-planet-approach-pin ${ownerCls}`;

      let el = this.waypointPool.get(key);
      if (!el) {
        el = document.createElement('div');
        const arrow = document.createElement('span');
        arrow.className = 'sd-wp-arrow';
        arrow.style.display = 'inline-block';
        arrow.textContent = '➤';
        const body = document.createElement('span');
        body.className = 'sd-wp-body';
        body.style.display = 'inline-flex';
        body.style.alignItems = 'center';
        body.style.gap = '4px';
        el.appendChild(arrow);
        el.appendChild(body);
        this.waypointLayer.appendChild(el);
        this.waypointPool.set(key, el);
      }
      if (el.className !== variantClass) {
        el.className = variantClass;
      }

      const ux = dx / dist;
      const screenUy = -dy / dist;

      let t = Infinity;
      if (ux > 0.001) t = Math.min(t, pMaxRight / ux);
      else if (ux < -0.001) t = Math.min(t, -pMaxLeft / ux);
      if (screenUy > 0.001) t = Math.min(t, pMaxDown / screenUy);
      else if (screenUy < -0.001) t = Math.min(t, -pMaxUp / screenUy);

      const px = clamp(cx + ux * t, pPadX, w - pPadX);
      const py = clamp(cy + screenUy * t, pPadTop, h - pPadBottom);
      const deg = (Math.atan2(screenUy, ux) * 180) / Math.PI;
      const distLabel = dist >= 1000 ? `${(dist / 1000).toFixed(1)}k` : `${Math.round(dist)}`;
      const allianceHtml =
        planet.owner === 'player'
          ? getFactionIconSvg(pf.iconId, pf.color, 11)
          : planet.owner === 'bandit'
            ? `<span style="color:#f0957f;">☠</span>`
            : `<span style="color:#a9b0c2;">○</span>`;

      let roleHtml = '';
      if (planet.owner === 'player') {
        const focusMeta = COLONY_FOCUSES[planet.focus];
        roleHtml = `<span style="display:inline-flex;align-items:center;color:${esc(focusMeta.color)};">${getColonyFocusIconSvg(planet.focus, 11)}</span>`;
      }

      if (planet.owner === 'player') {
        el.style.borderColor = `${COLONY_FOCUSES[planet.focus].color}b8`;
      } else {
        el.style.borderColor = '';
      }

      const nameHtml = '';
      const contentSig = `${planet.owner}:${planet.focus}:${planet.probed ? 1 : 0}:compact:${distLabel}`;
      const arrowEl = el.firstElementChild as HTMLElement | null;
      const bodyEl = el.lastElementChild as HTMLElement | null;
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (bodyEl && el.dataset.contentSig !== contentSig) {
        el.dataset.contentSig = contentSig;
        bodyEl.innerHTML = `${allianceHtml}${nameHtml}${roleHtml}<span style="opacity:0.78;">${esc(distLabel)}</span>`;
      }

      const alpha = isHeadingToward
        ? 0.96
        : clamp(0.92 - (dist / PLANET_APPROACH_MAX_DIST) * 0.35, 0.58, 0.88);
      el.style.opacity = alpha.toFixed(2);
      el.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -50%)`;
    }

    for (const [key, el] of this.waypointPool.entries()) {
      if (!activeKeys.has(key)) {
        el.remove();
        this.waypointPool.delete(key);
      }
    }
  }

  showToast(ev: GameEvent): void {
    if (!this.toastLayer || !ev.text) return;

    while (this.toastLayer.children.length >= 1) {
      this.toastLayer.firstElementChild?.remove();
    }

    const toast = document.createElement('div');
    toast.className = `sd-toast kind-${ev.kind}`;
    toast.textContent = ev.text;
    this.toastLayer.appendChild(toast);

    window.setTimeout(() => {
      toast.classList.add('fade-out');
      window.setTimeout(() => {
        toast.remove();
      }, 320);
    }, 2200);
  }

  showLootPopup(popup: LootPopupEvent, screenX: number, screenY: number): void {
    if (!this.lootPopupLayer) return;

    const now = performance.now();
    if (now - this.lastLootPopupTime < 650) {
      this.lootPopupStackCount = (this.lootPopupStackCount + 1) % 6;
    } else {
      this.lootPopupStackCount = 0;
    }
    this.lastLootPopupTime = now;

    const w = this.lootPopupLayer.clientWidth || 390;
    const h = this.lootPopupLayer.clientHeight || 760;
    const xOffset = (this.lootPopupStackCount % 2 === 0 ? 1 : -1) * (this.lootPopupStackCount * 9);
    const yOffset = 28 + this.lootPopupStackCount * 22;
    const px = clamp(screenX + xOffset, 58, w - 58);
    const py = clamp(screenY - yOffset, 108, h - 108);

    const el = document.createElement('div');
    el.className = 'sd-loot-popup';
    el.style.left = `${Math.round(px)}px`;
    el.style.top = `${Math.round(py)}px`;

    if (popup.kind === 'credits') {
      el.style.borderColor = 'rgba(232, 168, 99, 0.72)';
      el.innerHTML =
        `<span style="color:#e8a863;">◈</span>` +
        `<span style="color:#fce3c2;">+${Math.round(popup.amount ?? 0)} CR</span>`;
    } else if (popup.kind === 'resource' && popup.resourceId) {
      const meta = RESOURCES[popup.resourceId];
      const qMeta = popup.quality ? QUALITY_META[popup.quality] : null;
      el.style.borderColor = `${qMeta ? qMeta.color : meta.color}aa`;
      const qBadge = qMeta
        ? `<span class="sd-loot-popup-q" style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span>`
        : '';
      el.innerHTML =
        `${getResourceIconSvg(popup.resourceId, 14)}` +
        `<span style="color:${esc(meta.color)};">+${popup.amount ?? 1}</span>` +
        qBadge;
    } else {
      const rarity = popup.rarity ? RARITY_META[popup.rarity] : RARITY_META.common;
      el.style.borderColor = `${rarity.color}bb`;
      const shortName =
        popup.partName && popup.partName.length > 16
          ? `${popup.partName.slice(0, 15)}…`
          : (popup.partName ?? 'Equipment');
      el.innerHTML =
        `<span style="color:${esc(rarity.color)};">★</span>` +
        `<span style="color:${esc(rarity.color)};">+${popup.amount ?? 1} ${esc(shortName)}</span>` +
        `<span class="sd-loot-popup-q" style="color:${esc(rarity.color)};">${esc(rarity.name)}</span>`;
    }

    this.lootPopupLayer.appendChild(el);
    window.setTimeout(() => {
      el.remove();
    }, 1400);
  }

  showResearchBanner(info: ResearchBannerEvent): void {
    if (!this.researchBannerLayer) return;

    // Keep at most 2 banners visible so the screen never fills up
    while (this.researchBannerLayer.children.length >= 2) {
      this.researchBannerLayer.firstElementChild?.remove();
    }

    const branchMeta = TECH_BRANCH_META[info.branch];
    const banner = document.createElement('div');
    banner.className = 'sd-research-banner';
    banner.style.borderColor = `${branchMeta.color}cc`;
    banner.setAttribute('role', 'status');
    banner.innerHTML = `
      <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
        <div style="flex-shrink:0;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:10px;background:rgba(136,183,196,0.16);border:1px solid ${esc(branchMeta.color)}88;">
          ${getColonyFocusIconSvg('science', 18)}
        </div>
        <div style="min-width:0;">
          <div class="sd-research-banner-kicker" style="color:${esc(branchMeta.color)};">★ Research Complete · ${esc(branchMeta.short)}</div>
          <div class="sd-research-banner-title">${esc(info.name)}</div>
          <div class="sd-research-banner-sub">${esc(info.description)}</div>
        </div>
      </div>
      <button type="button" class="sd-banner-dismiss" aria-label="Dismiss research banner" title="Dismiss">✕</button>
    `;

    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      banner.classList.add('fade-out');
      window.setTimeout(() => {
        banner.remove();
      }, 310);
    };

    const dismissBtn = banner.querySelector<HTMLButtonElement>('.sd-banner-dismiss');
    dismissBtn?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      dismiss();
    });

    banner.addEventListener('click', () => {
      dismiss();
      this.callbacks.onOpenSheet?.('map', 'tech');
    });

    this.researchBannerLayer.appendChild(banner);
    window.setTimeout(dismiss, 7000);
  }

  showStartScreen(hasSave: boolean, callbacks: StartScreenCallbacks): void {
    if (!this.modalOverlay || !this.modalCard) return;

    const iconCards = FACTION_ICON_LIST.map((iconId) => {
      const preset = FACTION_ICON_PRESETS[iconId];
      const selected = this.selectedStartIcon === iconId;
      return `
        <button type="button" class="sd-icon-preset ${selected ? 'selected' : ''}" data-pick-icon="${esc(iconId)}" style="color:${esc(preset.color)};border-color:${selected ? preset.color : 'rgba(242,231,211,0.16)'};">
          ${getFactionIconSvg(iconId, preset.color, 34)}
          <div class="sd-title" style="font-size:12px;color:${esc(preset.color)};">${esc(preset.label)}</div>
          <div class="sd-sub" style="font-size:10px;">${esc(preset.tagline)}</div>
        </button>
      `;
    }).join('');

    const activePreset = FACTION_ICON_PRESETS[this.selectedStartIcon];

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div style="text-align:center;padding:4px 0 2px;">
          <div class="sd-badge amber" style="margin-bottom:6px;">WARM DUSK FRONTIER</div>
          <h1 style="margin:0;font-size:28px;letter-spacing:0.14em;color:#f2e7d3;">SUNDRIFT</h1>
          <p class="sd-sub" style="margin:4px 0 0;">Found Your Faction · Colonize · Manufacture · Conquer</p>
        </div>

        <div class="sd-card">
          <label class="sd-stat-k" for="start-faction-name">Create Your Faction Name</label>
          <input id="start-faction-name" class="sd-input" type="text" maxlength="24" value="${esc(this.customFactionName)}" placeholder="Enter faction name..." style="margin-top:6px;" />
        </div>

        <div class="sd-section-hdr" style="margin:0;">Select Faction Icon (Shown on Colonized Worlds)</div>
        <div class="sd-grid-2" id="start-icon-grid">${iconCards}</div>

        <div class="sd-stack" style="margin-top:4px;">
          <button type="button" id="btn-start-new" class="sd-btn primary block">
            ${getFactionIconSvg(this.selectedStartIcon, '#141722', 18)}
            <span>Launch Frontier (${esc(this.customFactionName.trim() || 'Solar Vanguard')})</span>
          </button>
          ${
            hasSave
              ? `<button type="button" id="btn-start-continue" class="sd-btn sage block">Continue Saved Campaign</button>`
              : ''
          }
          ${
            callbacks.canInstallPwa && callbacks.onInstallPwa
              ? `<button type="button" id="btn-start-pwa" class="sd-btn block">Install SUNDRIFT App (PWA)</button>`
              : ''
          }
        </div>
        <div class="sd-sub" style="text-align:center;font-size:11px;color:${esc(activePreset.color)};">
          Emblem: ${esc(activePreset.label)} · Sell resources at Trade Space Stations
        </div>
      </div>
    `;

    this.modalOverlay.classList.remove('hidden');

    const nameInput = this.modalCard.querySelector<HTMLInputElement>('#start-faction-name');
    const launchBtnSpan = this.modalCard.querySelector<HTMLSpanElement>('#btn-start-new span');
    nameInput?.addEventListener('input', () => {
      this.customFactionName = nameInput.value;
      if (launchBtnSpan) {
        launchBtnSpan.textContent = `Launch Frontier (${this.customFactionName.trim() || 'Solar Vanguard'})`;
      }
    });

    const iconGrid = this.modalCard.querySelector('#start-icon-grid');
    iconGrid?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-pick-icon]');
      if (!btn) return;
      const iconId = btn.dataset.pickIcon as FactionIconId | undefined;
      if (!iconId || !(iconId in FACTION_ICON_PRESETS)) return;
      this.selectedStartIcon = iconId;
      this.showStartScreen(hasSave, callbacks);
    });

    this.modalCard.querySelector('#btn-start-new')?.addEventListener('click', () => {
      const faction = createPlayerFaction(this.customFactionName, this.selectedStartIcon);
      this.hideModal();
      callbacks.onNewGame(faction);
    });

    this.modalCard.querySelector('#btn-start-continue')?.addEventListener('click', () => {
      this.hideModal();
      callbacks.onContinue();
    });

    this.modalCard.querySelector('#btn-start-pwa')?.addEventListener('click', () => {
      callbacks.onInstallPwa?.();
    });
  }

  showCampaignMenu(callbacks: CampaignMenuCallbacks): void {
    if (!this.modalOverlay || !this.modalCard) return;

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div class="sd-between">
          <div>
            <div class="sd-section-hdr" style="margin:0;">Campaign Systems</div>
            <h2 style="margin:2px 0 0;font-size:20px;color:#f2e7d3;">SUNDRIFT</h2>
          </div>
          <span class="sd-badge amber">${esc(callbacks.modeLabel)}</span>
        </div>

        <div class="sd-stack">
          <button type="button" id="btn-menu-resume" class="sd-btn primary block">Resume Flight</button>
          <button type="button" id="btn-menu-save" class="sd-btn sage block">Save Campaign</button>
          <button type="button" id="btn-menu-new" class="sd-btn danger block">New Campaign</button>
          ${
            callbacks.canInstallPwa
              ? `<button type="button" id="btn-menu-pwa" class="sd-btn block">Install SUNDRIFT (PWA)</button>`
              : ''
          }
        </div>
      </div>
    `;

    this.modalOverlay.classList.remove('hidden');

    this.modalCard.querySelector('#btn-menu-resume')?.addEventListener('click', () => {
      this.hideModal();
      callbacks.onResume();
    });
    this.modalCard.querySelector('#btn-menu-save')?.addEventListener('click', () => {
      callbacks.onSave();
    });
    this.modalCard.querySelector('#btn-menu-new')?.addEventListener('click', () => {
      this.hideModal();
      callbacks.onNewCampaign();
    });
    this.modalCard.querySelector('#btn-menu-pwa')?.addEventListener('click', () => {
      callbacks.onInstallPwa();
    });
  }

  showDeathModal(
    lostCargo: CargoManifest | null,
    lostEquipment: ShipPart[],
    onContinue: () => void,
  ): void {
    if (!this.modalOverlay || !this.modalCard) return;

    const lostRows: string[] = [];
    if (lostCargo) {
      for (const entry of listCargoEntries(lostCargo)) {
        const meta = RESOURCES[entry.id];
        const qTag = entry.quality ? ` [${QUALITY_META[entry.quality].label}]` : '';
        lostRows.push(
          `<div class="sd-between" style="padding:4px 0;border-bottom:1px solid rgba(242,231,211,0.08);">
            <span style="font-size:12px;color:${esc(meta.color)};">${esc(meta.name)}${esc(qTag)}</span>
            <span class="sd-mono" style="font-size:12px;color:#f0957f;">-${entry.amount}</span>
          </div>`,
        );
      }
    }

    const equipmentRows = lostEquipment.map((part) => {
      const rarity = RARITY_META[part.rarity] ?? RARITY_META.common;
      return `<div class="sd-between" style="padding:4px 0;border-bottom:1px solid rgba(242,231,211,0.08);">
        <span style="font-size:12px;color:${esc(rarity.color)};">${esc(part.name)}</span>
        <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
      </div>`;
    });

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div style="text-align:center;">
          <span class="sd-badge terra">HULL BREACHED</span>
          <h2 style="margin:8px 0 4px;font-size:21px;color:#f2e7d3;">Emergency Escape Pod</h2>
          <p class="sd-sub" style="margin:0;">
            Your ship was recovered by friendly beacon tugs. Credits and colonies remain intact, pursuing enemies were cleared, and ship equipment was reset to Mk.1 starter gear.
          </p>
        </div>

        <div class="sd-card alert">
          <div class="sd-title" style="margin-bottom:6px;">Cargo Lost in Drift</div>
          ${
            lostRows.length > 0
              ? lostRows.join('')
              : `<div class="sd-sub">Cargo hold was empty — no resources lost.</div>`
          }
        </div>

        <div class="sd-card alert">
          <div class="sd-title" style="margin-bottom:6px;">Equipment Lost (Reset to Mk.1 Starter)</div>
          ${
            equipmentRows.length > 0
              ? equipmentRows.join('')
              : `<div class="sd-sub">Only starter equipment fitted — no upgraded gear lost.</div>`
          }
        </div>

        <button type="button" id="btn-death-continue" class="sd-btn primary block">
          Respawn at Friendly World
        </button>
      </div>
    `;

    this.modalOverlay.classList.remove('hidden');

    this.modalCard.querySelector('#btn-death-continue')?.addEventListener('click', () => {
      const state = this.latestState;
      if (state) {
        this.transport.sendCommand({
          type: 'dismiss_death',
          playerId: state.localPlayerId,
        });
      }
      this.hideModal();
      onContinue();
    });
  }

  showVictoryModal(
    player: PlayerShip,
    playerFaction: PlayerFaction,
    elapsed: number,
    routesCount: number,
    onContinueEndless: () => void,
    onNewCampaign: () => void,
  ): void {
    if (!this.modalOverlay || !this.modalCard) return;

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div style="text-align:center;">
          <div style="display:flex;justify-content:center;margin-bottom:6px;">
            ${getFactionIconSvg(playerFaction.iconId, playerFaction.color, 44)}
          </div>
          <span class="sd-badge amber">SECTOR UNIFIED</span>
          <h2 style="margin:8px 0 4px;font-size:22px;color:${esc(playerFaction.color)};">${esc(playerFaction.name)} Victory</h2>
        </div>

        <div class="sd-card amber">
          <p class="sd-sub" style="margin:0;color:#f2e7d3;font-size:13px;line-height:1.5;">
            Every world across all four frontier rings now flies the crest of ${esc(playerFaction.name)}. Harvesters, refineries, quantum labs, and defense squadrons hum in unison under a lasting golden dusk.
          </p>
        </div>

        <div class="sd-grid-2">
          <div class="sd-stat-box">
            <div class="sd-stat-k">Campaign Time</div>
            <div class="sd-stat-v">${esc(formatDuration(elapsed))}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Credits Earned</div>
            <div class="sd-stat-v">${Math.round(player.stats.creditsEarned)} CR</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Enemies Defeated</div>
            <div class="sd-stat-v">${player.stats.enemiesDestroyed}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Bounties Claimed</div>
            <div class="sd-stat-v">${player.stats.bountiesClaimed}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Worlds Colonized</div>
            <div class="sd-stat-v">${player.stats.planetsColonized}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Active Routes</div>
            <div class="sd-stat-v">${routesCount}</div>
          </div>
        </div>

        <div class="sd-stack">
          <button type="button" id="btn-victory-endless" class="sd-btn primary block">
            Continue Endless Drift
          </button>
          <button type="button" id="btn-victory-new" class="sd-btn block">
            Start New Campaign
          </button>
        </div>
      </div>
    `;

    this.modalOverlay.classList.remove('hidden');

    this.modalCard.querySelector('#btn-victory-endless')?.addEventListener('click', () => {
      const state = this.latestState;
      if (state) {
        this.transport.sendCommand({
          type: 'dismiss_victory',
          playerId: state.localPlayerId,
        });
      }
      this.hideModal();
      onContinueEndless();
    });

    this.modalCard.querySelector('#btn-victory-new')?.addEventListener('click', () => {
      this.hideModal();
      onNewCampaign();
    });
  }

  hideModal(): void {
    this.modalOverlay?.classList.add('hidden');
    if (this.modalCard) {
      this.modalCard.innerHTML = '';
    }
  }
}
