import {
  COLONY_FOCUSES,
  FACTIONS,
  RARITY_META,
  RESOURCES,
  RESOURCE_LIST,
} from '../core/constants';
import type {
  EnemyShip,
  FactionId,
  GameEvent,
  GameState,
  OwnerFactionId,
  Planet,
  PlayerShip,
  ResourceId,
  ShipPart,
  Station,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getProbeCost } from '../sim/colonies';
import { computeShipStats, getCargoUsed } from '../sim/lootGen';

export const ENEMY_TRACK_MAX_DIST = 750;
const HUD_VIEW_HEIGHT = 1050;

export interface TrackedOffscreenEnemy {
  enemy: EnemyShip;
  dx: number;
  dy: number;
  dist: number;
  isScannerThreat: boolean;
}

/**
 * Tracks enemy ships ONLY after they have entered the visible screen, and keeps
 * showing off-screen edge indicators for them up to `maxTrackDist` (default 750).
 * Once an enemy moves past `maxTrackDist` or is destroyed/no longer hostile,
 * tracking drops until it comes back on screen.
 */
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
    if (enemy.hp <= 0) continue;
    const isScannerThreat =
      enemy.disposition === 'friendly' && Boolean(enemy.contrabandScanner) && hasContraband;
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

export type SheetId = 'map' | 'ship' | 'routes' | 'tech' | 'quests' | 'dock';

export interface HudCallbacks {
  onOpenSheet?: (sheet: SheetId, locationId?: string) => void;
  onToggleAudio?: () => boolean;
  onOpenMenu?: () => void;
}

export interface StartScreenCallbacks {
  onNewGame: (faction: FactionId) => void;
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
  planet?: Planet;
  station?: Station;
}

interface WaypointItem {
  key: string;
  x: number;
  y: number;
  label: string;
  glyph: string;
  kind: 'quest' | 'raid' | 'cargo' | 'pin';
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

function ownerLabel(owner: OwnerFactionId, playerFaction: FactionId): string {
  if (owner === playerFaction && owner in FACTIONS) {
    return `${FACTIONS[owner as FactionId].name.split(' ')[0].toUpperCase()} · YOU`;
  }
  if (owner in FACTIONS) {
    return FACTIONS[owner as FactionId].name.split(' ')[0].toUpperCase();
  }
  if (owner === 'bandit') return 'RAIDER';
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
      padding: 6px 8px;
    }
    :where(.sd-tab.active) {
      background: rgba(232, 168, 99, 0.2); color: #f2e7d3;
      box-shadow: inset 0 0 0 1px rgba(232, 168, 99, 0.45);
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
    :where(.sd-bar-track) {
      height: 7px; width: 100%; border-radius: 999px; overflow: hidden;
      background: rgba(14, 17, 26, 0.85); border: 1px solid rgba(242, 231, 211, 0.1);
    }
    :where(.sd-bar-fill) { height: 100%; border-radius: 999px; transition: width 0.18s ease; }
    :where(.sd-grid-2) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    :where(.sd-grid-4) { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    :where(.sd-stat-box) {
      background: rgba(17, 20, 31, 0.75); border: 1px solid rgba(242, 231, 211, 0.1);
      border-radius: 10px; padding: 8px 10px;
    }
    :where(.sd-stat-k) { font-size: 10px; color: #a9b0c2; text-transform: uppercase; letter-spacing: 0.06em; }
    :where(.sd-stat-v) { font-family: 'IBM Plex Mono', monospace; font-size: 14px; font-weight: 600; color: #f2e7d3; margin-top: 2px; }
    :where(.sd-select) {
      width: 100%; min-height: 38px; padding: 6px 10px; border-radius: 10px;
      background: #141722; color: #f2e7d3; border: 1px solid rgba(242, 231, 211, 0.2);
      font-family: inherit; font-size: 12px;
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
    :where(.hud-banner-chip.quest) {
      background: rgba(29, 39, 46, 0.88); border-color: rgba(232, 168, 99, 0.55); color: #f6dfc0;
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
    :where(.sd-waypoint-pin.quest) { border-color: #e8a863; color: #f5ce9b; }
    :where(.sd-waypoint-pin.cargo) { border-color: #7ea88e; color: #b5dfc4; }
    :where(.sd-waypoint-pin.pin) { border-color: #88b7c4; color: #bce2ec; }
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
    :where(.sd-toast.kind-quest), :where(.sd-toast.kind-colony) { border-left-color: #7ea88e; }
    :where(.sd-toast.kind-warp) { border-left-color: #88b7c4; }
    :where(.sd-faction-card) {
      text-align: left; width: 100%; border-radius: 14px; padding: 11px 12px;
      background: rgba(22, 26, 40, 0.9); border: 1px solid rgba(242, 231, 211, 0.15);
      color: #f2e7d3; cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease;
    }
    :where(.sd-faction-card.selected) {
      background: rgba(34, 39, 58, 0.98);
      box-shadow: 0 0 0 1px currentColor;
    }
  `;
  document.head.appendChild(style);
}

export class HudView {
  private readonly barHull = document.getElementById('bar-hull');
  private readonly barShield = document.getElementById('bar-shield');
  private readonly valHull = document.getElementById('val-hull');
  private readonly barFuel = document.getElementById('bar-fuel');
  private readonly valFuel = document.getElementById('val-fuel');
  private readonly valCredits = document.getElementById('val-credits');
  private readonly valRp = document.getElementById('val-rp');
  private readonly valCargo = document.getElementById('val-cargo');
  private readonly valConquest = document.getElementById('val-conquest');

  private readonly bannerStack = document.getElementById('hud-banner-stack');
  private readonly orbitPill = document.getElementById('orbit-pill');
  private readonly orbitName = document.getElementById('orbit-name');
  private readonly orbitTag = document.getElementById('orbit-tag');
  private readonly orbitSub = document.getElementById('orbit-sub');
  private readonly extractWrap = document.getElementById('extract-progress-wrap');
  private readonly extractBar = document.getElementById('extract-progress-bar');

  private readonly btnPrimary = document.getElementById('btn-context-primary') as HTMLButtonElement | null;
  private readonly lblPrimary = document.getElementById('lbl-context-primary');
  private readonly btnSecondary = document.getElementById('btn-context-secondary') as HTMLButtonElement | null;
  private readonly lblSecondary = document.getElementById('lbl-context-secondary');

  private readonly badgeShip = document.getElementById('badge-ship');
  private readonly badgeRoutes = document.getElementById('badge-routes');
  private readonly badgeQuests = document.getElementById('badge-quests');

  private readonly waypointLayer = document.getElementById('waypoint-layer');
  private readonly toastLayer = document.getElementById('toast-layer');
  private readonly modalOverlay = document.getElementById('modal-overlay');
  private readonly modalCard = document.getElementById('modal-card');

  private readonly btnAudio = document.getElementById('btn-audio');
  private readonly btnMenu = document.getElementById('btn-menu');

  private lastHullPct = -1;
  private lastShieldPct = -1;
  private lastHullText = '';
  private lastFuelPct = -1;
  private lastFuelText = '';
  private lastCredits = '';
  private lastRp = '';
  private lastCargo = '';
  private lastConquest = '';
  private lastBannerSig = '';
  private lastOrbitSig = '';
  private lastExtractPct = -1;
  private lastExtractColor = '';
  private lastContextSig = '';
  private lastBadgesSig = '';

  private activeOrbit: OrbitTarget | null = null;
  private latestState: GameState | null = null;
  private trackedLocationId: string | null = null;
  private selectedStartFaction: FactionId = 'solstice';
  private waypointPool = new Map<string, HTMLDivElement>();
  private trackedEnemyIds = new Set<string>();

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: HudCallbacks = {},
  ) {
    injectUiStyles();
    this.bindEvents();
  }

  private bindEvents(): void {
    this.btnPrimary?.addEventListener('click', () => {
      if (!this.activeOrbit) return;
      this.callbacks.onOpenSheet?.('dock', this.activeOrbit.id);
    });

    this.btnSecondary?.addEventListener('click', () => {
      const state = this.latestState;
      const orbit = this.activeOrbit;
      if (!state || !orbit || orbit.kind !== 'planet') return;
      this.transport.sendCommand({
        type: 'launch_probe',
        playerId: state.localPlayerId,
        planetId: orbit.id,
      });
    });

    this.bannerStack?.addEventListener('click', (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-banner-sheet]');
      if (!target) return;
      const sheet = target.dataset.bannerSheet as SheetId | undefined;
      if (sheet) {
        this.callbacks.onOpenSheet?.(sheet);
      }
    });

    if (this.callbacks.onToggleAudio && this.btnAudio) {
      this.btnAudio.addEventListener('click', () => {
        const enabled = this.callbacks.onToggleAudio?.();
        if (this.btnAudio && enabled !== undefined) {
          this.btnAudio.textContent = enabled ? '♪' : '♪̸';
          this.btnAudio.style.opacity = enabled ? '1' : '0.55';
        }
      });
    }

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

  getNearestOrbitLocation(state: GameState): OrbitTarget | null {
    const player = state.players[state.localPlayerId];
    if (!player) return null;

    let best: OrbitTarget | null = null;
    let bestDist = Infinity;

    for (const planet of state.planets) {
      const d = Math.hypot(player.x - planet.x, player.y - planet.y);
      if (d <= planet.orbitRadius && d < bestDist) {
        bestDist = d;
        best = { kind: 'planet', id: planet.id, planet };
      }
    }

    for (const station of state.stations) {
      const d = Math.hypot(player.x - station.x, player.y - station.y);
      if (d <= station.orbitRadius && d < bestDist) {
        bestDist = d;
        best = { kind: 'station', id: station.id, station };
      }
    }

    return best;
  }

  update(state: GameState): void {
    this.latestState = state;
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const stats = computeShipStats(player, state.unlockedTechs);
    const cargoUsed = getCargoUsed(player.cargo);

    // Hull & Shield bars
    const hullPct = clamp(Math.round((player.hp / Math.max(1, stats.maxHp)) * 100), 0, 100);
    const shieldPct = clamp(
      Math.round((player.shield / Math.max(1, stats.maxShield)) * 100),
      0,
      100,
    );
    const hullText = `${Math.max(0, Math.round(player.hp))}`;
    if (this.barHull && hullPct !== this.lastHullPct) {
      this.barHull.style.width = `${hullPct}%`;
      this.lastHullPct = hullPct;
    }
    if (this.barShield && shieldPct !== this.lastShieldPct) {
      this.barShield.style.width = `${shieldPct}%`;
      this.lastShieldPct = shieldPct;
    }
    if (this.valHull && hullText !== this.lastHullText) {
      this.valHull.textContent = hullText;
      this.lastHullText = hullText;
    }

    // Fuel bar
    const fuelPct = clamp(Math.round((player.fuel / Math.max(1, stats.fuelMax)) * 100), 0, 100);
    const fuelText = `${Math.max(0, Math.round(player.fuel))}`;
    if (this.barFuel && fuelPct !== this.lastFuelPct) {
      this.barFuel.style.width = `${fuelPct}%`;
      this.lastFuelPct = fuelPct;
    }
    if (this.valFuel && fuelText !== this.lastFuelText) {
      this.valFuel.textContent = fuelText;
      this.lastFuelText = fuelText;
    }

    // Telemetry numbers
    const crText = `${Math.floor(player.credits)}`;
    if (this.valCredits && crText !== this.lastCredits) {
      this.valCredits.textContent = crText;
      this.lastCredits = crText;
    }
    const rpText = `${Math.floor(player.researchPoints)}`;
    if (this.valRp && rpText !== this.lastRp) {
      this.valRp.textContent = rpText;
      this.lastRp = rpText;
    }
    const cargoText = `${cargoUsed}/${stats.cargoCapacity}`;
    if (this.valCargo && cargoText !== this.lastCargo) {
      this.valCargo.textContent = cargoText;
      this.lastCargo = cargoText;
    }
    const ownedPlanets = state.planets.filter((p) => p.owner === player.faction).length;
    const conquestText = `${ownedPlanets}/${state.planets.length}`;
    if (this.valConquest && conquestText !== this.lastConquest) {
      this.valConquest.textContent = conquestText;
      this.lastConquest = conquestText;
    }

    // Banners (disrupted routes + tracked quest)
    this.updateBanners(state, player);

    // Orbit pill + right-thumb buttons
    this.activeOrbit = this.getNearestOrbitLocation(state);
    this.updateOrbitAndContext(player, this.activeOrbit);

    // Nav badges
    this.updateNavBadges(state, player);

    // Screen-edge waypoints
    this.updateWaypoints(state, player, cargoUsed, stats.cargoCapacity);
  }

  private updateBanners(state: GameState, player: PlayerShip): void {
    if (!this.bannerStack) return;
    const disruptedRoutes = state.routes.filter((r) => r.ownerId === player.id && r.disrupted);

    const sig = disruptedRoutes.map((r) => r.id).join(',');
    if (sig === this.lastBannerSig) return;
    this.lastBannerSig = sig;

    const chips: string[] = [];
    if (disruptedRoutes.length > 0) {
      const count = disruptedRoutes.length;
      chips.push(
        `<button type="button" class="hud-banner-chip raid" data-banner-sheet="routes">` +
          `<span>⚠ ${count} ROUTE${count > 1 ? 'S' : ''} DISRUPTED BY RAIDERS</span>` +
          `<span>ROUTES ▸</span>` +
          `</button>`,
      );
    }
    this.bannerStack.innerHTML = chips.join('');
  }

  private updateOrbitAndContext(player: PlayerShip, orbit: OrbitTarget | null): void {
    if (!orbit) {
      if (this.lastOrbitSig !== 'none') {
        this.orbitPill?.classList.add('hidden');
        this.extractWrap?.classList.add('hidden');
        this.lastOrbitSig = 'none';
      }
      if (this.lastContextSig !== 'none') {
        this.btnPrimary?.classList.add('hidden');
        this.btnSecondary?.classList.add('hidden');
        this.lastContextSig = 'none';
      }
      return;
    }

    if (orbit.kind === 'planet' && orbit.planet) {
      const p = orbit.planet;
      const isExtracting = player.extractingPlanetId === p.id;
      const isRivalSiege = p.owner !== 'neutral' && p.owner !== player.faction && p.defenseHp > 0;
      const stockTotal = RESOURCE_LIST.reduce((sum, r) => sum + (p.stockpile[r] ?? 0), 0);

      const tag = p.probed
        ? `${ownerLabel(p.owner, player.faction)} · ${COLONY_FOCUSES[p.focus].short.toUpperCase()}`
        : `${ownerLabel(p.owner, player.faction)} · UNPROBED`;

      let sub = '';
      if (isExtracting) {
        sub = `Drive-by pickup active... · Stockpile: ${stockTotal} units`;
      } else if (isRivalSiege) {
        sub = `Defense HP: ${Math.round(p.defenseHp)} / ${Math.round(p.maxDefenseHp)}`;
      } else if (!p.probed) {
        const probeCost = getProbeCost(player.faction);
        sub = `Launch Probe (${probeCost} CR) or Dock`;
      } else if (p.owner === player.faction) {
        sub = `Colony Tier ${p.colonyTier} · Stockpile: ${stockTotal} units`;
      } else {
        sub = 'Probed — Dock to colonize for resource extraction';
      }

      const orbitSig = `p:${p.id}:${tag}:${sub}:${isExtracting ? 1 : 0}:${isRivalSiege ? 1 : 0}`;
      if (orbitSig !== this.lastOrbitSig) {
        this.orbitPill?.classList.remove('hidden');
        if (this.orbitName) this.orbitName.textContent = p.name;
        if (this.orbitTag) this.orbitTag.textContent = tag;
        if (this.orbitSub) this.orbitSub.textContent = sub;
        if (isExtracting || isRivalSiege) {
          this.extractWrap?.classList.remove('hidden');
        } else {
          this.extractWrap?.classList.add('hidden');
        }
        this.lastOrbitSig = orbitSig;
      }

      if (isExtracting || isRivalSiege) {
        const pct = isExtracting
          ? clamp(Math.round(player.extractAccumulator * 100), 0, 100)
          : clamp(Math.round((p.defenseHp / Math.max(1, p.maxDefenseHp)) * 100), 0, 100);
        const color = isRivalSiege ? '#d46b54' : '#7ea88e';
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

      const ctxSig = p.probed ? 'probed' : 'unprobed';
      if (ctxSig !== this.lastContextSig) {
        this.btnPrimary?.classList.remove('hidden');
        if (this.lblPrimary) this.lblPrimary.textContent = 'DOCK';
        if (!p.probed) {
          this.btnSecondary?.classList.remove('hidden');
          if (this.lblSecondary) this.lblSecondary.textContent = 'PROBE';
        } else {
          this.btnSecondary?.classList.add('hidden');
        }
        this.lastContextSig = ctxSig;
      }
      return;
    }

    if (orbit.kind === 'station' && orbit.station) {
      const s = orbit.station;
      const tag = s.isBlackMarket ? 'BLACK MARKET' : 'STATION';
      const sub = s.isBlackMarket
        ? 'Contraband & salvage hub — Dock to trade'
        : 'Trade port & hull repair — Dock';
      const orbitSig = `s:${s.id}:${tag}`;
      if (orbitSig !== this.lastOrbitSig) {
        this.orbitPill?.classList.remove('hidden');
        if (this.orbitName) this.orbitName.textContent = s.name;
        if (this.orbitTag) this.orbitTag.textContent = tag;
        if (this.orbitSub) this.orbitSub.textContent = sub;
        this.extractWrap?.classList.add('hidden');
        this.lastOrbitSig = orbitSig;
      }

      if (this.lastContextSig !== 'station') {
        this.btnPrimary?.classList.remove('hidden');
        if (this.lblPrimary) this.lblPrimary.textContent = 'DOCK';
        this.btnSecondary?.classList.add('hidden');
        this.lastContextSig = 'station';
      }
    }
  }

  private updateNavBadges(state: GameState, player: PlayerShip): void {
    const raided = state.routes.filter((r) => r.ownerId === player.id && r.disrupted).length;
    const activeQuests = state.quests.filter((q) => q.accepted && !q.completed).length;
    const invCount = player.inventory.length;
    const sig = `${raided}:${activeQuests}:${invCount}`;
    if (sig === this.lastBadgesSig) return;
    this.lastBadgesSig = sig;

    if (this.badgeRoutes) {
      this.badgeRoutes.textContent = raided > 0 ? String(raided) : '';
      this.badgeRoutes.classList.toggle('hidden', raided <= 0);
    }
    if (this.badgeQuests) {
      this.badgeQuests.textContent = activeQuests > 0 ? String(activeQuests) : '';
      this.badgeQuests.classList.toggle('hidden', activeQuests <= 0);
    }
    if (this.badgeShip) {
      this.badgeShip.textContent = invCount > 0 ? String(invCount) : '';
      this.badgeShip.classList.toggle('hidden', invCount <= 0);
    }
  }

  private updateWaypoints(
    state: GameState,
    player: PlayerShip,
    cargoUsed: number,
    cargoCapacity: number,
  ): void {
    if (!this.waypointLayer) return;

    const items: WaypointItem[] = [];

    // 1. Tracked quest target
    const tracked = state.quests.find((q) => q.accepted && !q.completed && q.tracked);
    if (tracked) {
      let tx: number | undefined;
      let ty: number | undefined;
      let label = tracked.title;
      if (tracked.kind === 'bounty') {
        const enemy = state.enemies.find((e) => e.bountyQuestId === tracked.id);
        if (enemy) {
          tx = enemy.x;
          ty = enemy.y;
          label = enemy.name;
        }
      }
      if (tx === undefined || ty === undefined) {
        const p = state.planets.find((pl) => pl.id === tracked.targetPlanetId);
        const s = state.stations.find((st) => st.id === tracked.targetPlanetId);
        if (p) {
          tx = p.x;
          ty = p.y;
          label = p.name;
        } else if (s) {
          tx = s.x;
          ty = s.y;
          label = s.name;
        }
      }
      if (tx !== undefined && ty !== undefined) {
        items.push({ key: 'quest', x: tx, y: ty, label, glyph: '⚑', kind: 'quest' });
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

    // 3. Cargo >= 80% full -> nearest friendly colony or station
    if (cargoCapacity > 0 && cargoUsed / cargoCapacity >= 0.8) {
      const candidates: Array<{ x: number; y: number; name: string }> = [];
      for (const p of state.planets) {
        if (p.owner === player.faction) candidates.push({ x: p.x, y: p.y, name: p.name });
      }
      for (const s of state.stations) {
        if (s.discovered || candidates.length === 0) {
          candidates.push({ x: s.x, y: s.y, name: s.name });
        }
      }
      let nearest: { x: number; y: number; name: string } | null = null;
      let bestDist = Infinity;
      for (const c of candidates) {
        const d = Math.hypot(c.x - player.x, c.y - player.y);
        if (d < bestDist) {
          bestDist = d;
          nearest = c;
        }
      }
      if (nearest) {
        items.push({
          key: 'cargo',
          x: nearest.x,
          y: nearest.y,
          label: `SELL · ${nearest.name}`,
          glyph: '◈',
          kind: 'cargo',
        });
      }
    }

    // 4. Optional map pin
    if (this.trackedLocationId) {
      const loc =
        state.planets.find((p) => p.id === this.trackedLocationId) ??
        state.stations.find((s) => s.id === this.trackedLocationId);
      if (loc) {
        items.push({
          key: 'pin',
          x: loc.x,
          y: loc.y,
          label: loc.name,
          glyph: '◎',
          kind: 'pin',
        });
      }
    }

    const w = this.waypointLayer.clientWidth || 390;
    const h = this.waypointLayer.clientHeight || 760;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const padX = 70;
    const padTop = 122;
    const padBottom = 116;

    const activeKeys = new Set<string>();

    for (const item of items) {
      const dx = item.x - player.x;
      const dy = item.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 260) continue;

      activeKeys.add(item.key);
      let el = this.waypointPool.get(item.key);
      if (!el) {
        el = document.createElement('div');
        el.className = `sd-waypoint-pin ${item.kind}`;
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
      }

      // Three.js +Y is UP; DOM +Y is DOWN
      const ux = dx / dist;
      const screenUy = -dy / dist;
      const maxRight = w - padX - cx;
      const maxLeft = cx - padX;
      const maxDown = h - padBottom - cy;
      const maxUp = cy - padTop;

      let t = Infinity;
      if (ux > 0.001) t = Math.min(t, maxRight / ux);
      else if (ux < -0.001) t = Math.min(t, -maxLeft / ux);
      if (screenUy > 0.001) t = Math.min(t, maxDown / screenUy);
      else if (screenUy < -0.001) t = Math.min(t, -maxUp / screenUy);

      const px = clamp(cx + ux * t, padX, w - padX);
      const py = clamp(cy + screenUy * t, padTop, h - padBottom);
      const distLabel = dist >= 1000 ? `${(dist / 1000).toFixed(1)}k` : `${Math.round(dist)}`;
      const shortName = item.label.length > 14 ? `${item.label.slice(0, 13)}…` : item.label;
      const deg = (Math.atan2(screenUy, ux) * 180) / Math.PI;

      const arrowEl = el.firstElementChild as HTMLElement | null;
      const textEl = el.lastElementChild as HTMLElement | null;
      if (arrowEl) {
        arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (textEl) {
        textEl.textContent = `${item.glyph} ${shortName} ${distLabel}`;
      }
      el.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -50%)`;
    }

    // 5. Off-screen enemy threat indicators (only tracked after coming on screen, up to 750)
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
    const ePadTop = 104;
    const ePadBottom = 94;
    const eMaxRight = w - ePadX - cx;
    const eMaxLeft = cx - ePadX;
    const eMaxDown = h - ePadBottom - cy;
    const eMaxUp = cy - ePadTop;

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

    for (const [key, el] of this.waypointPool.entries()) {
      if (!activeKeys.has(key)) {
        el.remove();
        this.waypointPool.delete(key);
      }
    }
  }

  showToast(ev: GameEvent): void {
    if (!this.toastLayer) return;

    while (this.toastLayer.children.length >= 3) {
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
      }, 360);
    }, 3000);
  }

  showStartScreen(hasSave: boolean, callbacks: StartScreenCallbacks): void {
    if (!this.modalOverlay || !this.modalCard) return;

    const factionCards = (Object.keys(FACTIONS) as FactionId[])
      .map((fid) => {
        const f = FACTIONS[fid];
        const selected = this.selectedStartFaction === fid;
        const perksHtml = f.perks
          .map((perk) => `<div class="sd-sub" style="margin-top:2px;">• ${esc(perk)}</div>`)
          .join('');
        return `
          <button type="button" class="sd-faction-card ${selected ? 'selected' : ''}" data-pick-faction="${esc(fid)}" style="color:${esc(f.color)};border-color:${selected ? f.color : 'rgba(242,231,211,0.16)'};">
            <div class="sd-between">
              <span class="sd-title" style="color:${esc(f.color)};">${esc(f.name)}</span>
              <span class="sd-badge" style="color:${esc(f.color)};border-color:${esc(f.color)};">${esc(f.tagline)}</span>
            </div>
            <div class="sd-sub" style="margin:5px 0 4px;color:#e4dac7;">${esc(f.ideology)}</div>
            ${perksHtml}
          </button>
        `;
      })
      .join('');

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div style="text-align:center;padding:4px 0 2px;">
          <div class="sd-badge amber" style="margin-bottom:6px;">WARM DUSK FRONTIER</div>
          <h1 style="margin:0;font-size:28px;letter-spacing:0.14em;color:#f2e7d3;">SUNDRIFT</h1>
          <p class="sd-sub" style="margin:4px 0 0;">Top-Down Space Shooter · Trade · Colonization</p>
        </div>

        <div class="sd-section-hdr">Choose Your Faction</div>
        <div class="sd-stack" id="start-faction-list">${factionCards}</div>

        <div class="sd-stack" style="margin-top:4px;">
          <button type="button" id="btn-start-new" class="sd-btn primary block">
            Launch New Frontier (${esc(FACTIONS[this.selectedStartFaction].name)})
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
      </div>
    `;

    this.modalOverlay.classList.remove('hidden');

    const factionList = this.modalCard.querySelector('#start-faction-list');
    factionList?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-pick-faction]');
      if (!btn) return;
      const fid = btn.dataset.pickFaction as FactionId | undefined;
      if (!fid || !(fid in FACTIONS)) return;
      this.selectedStartFaction = fid;
      this.showStartScreen(hasSave, callbacks);
    });

    this.modalCard.querySelector('#btn-start-new')?.addEventListener('click', () => {
      this.hideModal();
      callbacks.onNewGame(this.selectedStartFaction);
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
    lostCargo: Record<ResourceId, number> | null,
    lostEquipment: ShipPart[],
    onContinue: () => void,
  ): void {
    if (!this.modalOverlay || !this.modalCard) return;

    const lostRows: string[] = [];
    if (lostCargo) {
      for (const resId of RESOURCE_LIST) {
        const qty = lostCargo[resId] ?? 0;
        if (qty > 0) {
          const meta = RESOURCES[resId];
          lostRows.push(
            `<div class="sd-between" style="padding:4px 0;border-bottom:1px solid rgba(242,231,211,0.08);">
              <span style="font-size:12px;color:${esc(meta.color)};">${esc(meta.name)}</span>
              <span class="sd-mono" style="font-size:12px;color:#f0957f;">-${qty}</span>
            </div>`,
          );
        }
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
            Your ship was recovered by friendly beacon tugs. Hull, credits, and colonies remain intact, pursuing enemies were cleared to prevent spawn loops, and ship equipment was reset to basic Mk.1 starter gear.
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
        this.transport.sendCommand({ type: 'dismiss_death', playerId: state.localPlayerId });
      }
      this.hideModal();
      onContinue();
    });
  }

  showVictoryModal(
    player: PlayerShip,
    elapsed: number,
    routesCount: number,
    onContinueEndless: () => void,
    onNewCampaign: () => void,
  ): void {
    if (!this.modalOverlay || !this.modalCard) return;
    const faction = FACTIONS[player.faction];

    this.modalCard.innerHTML = `
      <div class="sd-stack" style="gap:12px;">
        <div style="text-align:center;">
          <span class="sd-badge amber">SECTOR UNIFIED</span>
          <h2 style="margin:8px 0 4px;font-size:22px;color:${esc(faction.color)};">${esc(faction.name)} Victory</h2>
        </div>

        <div class="sd-card amber">
          <p class="sd-sub" style="margin:0;color:#f2e7d3;font-size:13px;line-height:1.5;">
            ${esc(faction.epilogue)}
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
        this.transport.sendCommand({ type: 'dismiss_victory', playerId: state.localPlayerId });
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
