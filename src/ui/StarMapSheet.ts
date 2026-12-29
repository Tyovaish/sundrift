import {
  BIOME_PALETTES,
  COLONY_FOCUSES,
  EVENT_DIFFICULTY_META,
  getCargoUsed,
  getMaxSafeRing,
  listCargoEntries,
  QUALITY_META,
  RAW_RESOURCES,
  RELAY_WARP_FUEL_COST,
  RESOURCES,
  TECH_TREE,
} from '../core/constants';
import type {
  ColonyFocus,
  GameState,
  OwnerFactionId,
  Planet,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { drawFactionIconCanvas, getFactionIconSvg } from '../render/factionIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import { type CampaignDirective, getCampaignGuide } from '../sim/campaignGuide';
import { getColonyProductionSummary, getColonyStorageCap } from '../sim/colonies';
import { getLocationById } from '../sim/economy';
import { getRouteCourierPos } from '../sim/routes';
import { hasTech } from '../sim/techTree';
import { EventsSheet } from './EventsSheet';
import { RoutesSheet } from './RoutesSheet';
import { ShipLoadoutSheet } from './ShipLoadoutSheet';
import { TechTreeSheet } from './TechTreeSheet';

export type MapTab = 'starmap' | 'ship' | 'routes' | 'tech' | 'events' | 'system';

export interface StarMapCallbacks {
  onClose?: () => void;
  onDock?: (locationId: string) => void;
  onTrackLocation?: (locationId: string | null) => void;
  getTrackedLocationId?: () => string | null;
  getPinnedDirective?: () => CampaignDirective | null;
  onPinDirective?: (dir: CampaignDirective) => void;
  onUntrackDirective?: () => void;
  getUnseenShipItemCount?: () => number;
  onViewShip?: () => void;
  onSaveCampaign?: () => void;
  onNewCampaign?: () => void;
  onToggleAudio?: () => boolean;
  isAudioEnabled?: () => boolean;
  canInstallPwa?: () => boolean;
  onInstallPwa?: () => void;
  modeLabel?: string;
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

function ownerColor(
  owner: OwnerFactionId,
  playerColor: string,
): string {
  if (owner === 'player') return playerColor;
  if (owner === 'bandit') return '#c95b6b';
  return '#a9b0c2';
}

function ownerName(
  owner: OwnerFactionId,
  factionName: string,
): string {
  if (owner === 'player') return `${factionName} (You)`;
  if (owner === 'bandit') return 'Raider Holdout';
  return 'Neutral Frontier';
}

function focusGlyph(focus: ColonyFocus): string {
  switch (focus) {
    case 'harvesting':
      return '⛏';
    case 'refining':
      return '◈';
    case 'science':
      return '⚛';
    case 'manufacturing':
      return '⚙';
  }
}

function biomeLabel(biome: Planet['biome']): string {
  switch (biome) {
    case 'terracotta':
      return 'Terracotta Dunes';
    case 'amber_gas':
      return 'Amber Gas Giant';
    case 'sage_bio':
      return 'Sage Bio-World';
    case 'dusk_ice':
      return 'Dusk Ice Moon';
    case 'basalt':
      return 'Basalt Caldera';
  }
}

const RING_FOCUS_ZOOM: Record<number, number> = {
  1: 0.11,
  2: 0.068,
  3: 0.045,
  4: 0.032,
};

export class StarMapSheet {
  private container: HTMLElement | null = null;
  private tabBarEl: HTMLElement | null = null;
  private contentEl: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private fogCanvas: HTMLCanvasElement | null = null;
  private ringStripEl: HTMLElement | null = null;
  private inspectorEl: HTMLElement | null = null;
  private latestState: GameState | null = null;

  private activeTab: MapTab = 'starmap';
  private lastTabSig = '';
  private lastSystemSig = '';
  private lastRingSig = '';
  private confirmNewCampaign = false;
  private readonly shipLoadoutSheet: ShipLoadoutSheet;
  private readonly routesSheet: RoutesSheet;
  private readonly techTreeSheet: TechTreeSheet;
  private readonly eventsSheet: EventsSheet;

  private panX = 0;
  private panY = 0;
  private zoom = 0.042;
  private initializedView = false;
  private selectedId: string | null = null;
  private lastInspectorSig = '';
  private lastRenderMs = 0;

  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragPanStartX = 0;
  private dragPanStartY = 0;
  private dragMoved = 0;
  private animFrame: number | null = null;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: StarMapCallbacks = {},
  ) {
    const trackAndClose = (locationId: string) => {
      this.callbacks.onTrackLocation?.(locationId);
      this.callbacks.onClose?.();
    };
    this.shipLoadoutSheet = new ShipLoadoutSheet(transport);
    this.routesSheet = new RoutesSheet(transport, {
      onOpenTech: () => this.switchHubTab('tech'),
      onTrackLocation: trackAndClose,
    });
    this.techTreeSheet = new TechTreeSheet(transport, {
      onTrackLocation: trackAndClose,
    });
    this.eventsSheet = new EventsSheet(transport, {
      onTrackEvent: () => {
        this.callbacks.onClose?.();
      },
    });
  }

  private switchHubTab(tab: MapTab): void {
    this.setActiveTab(tab);
    if (this.container) {
      this.container.scrollTop = 0;
      this.render(this.container, this.transport.getState());
    }
  }

  getActiveTab(): MapTab {
    return this.activeTab;
  }

  setActiveTab(tab: MapTab): void {
    if (this.activeTab === tab) return;
    this.destroyActiveSubTab();
    this.activeTab = tab;
    this.lastTabSig = '';
    this.lastSystemSig = '';
    this.lastRingSig = '';
    this.confirmNewCampaign = false;
    this.lastInspectorSig = '';
    this.lastRenderMs = 0;
  }

  private destroyActiveSubTab(): void {
    if (this.activeTab === 'ship') {
      this.shipLoadoutSheet.destroy();
    } else if (this.activeTab === 'routes') {
      this.routesSheet.destroy();
    } else if (this.activeTab === 'tech') {
      this.techTreeSheet.destroy();
    } else if (this.activeTab === 'events') {
      this.eventsSheet.destroy();
    }
    this.confirmNewCampaign = false;
    this.lastSystemSig = '';
    this.lastRingSig = '';
    this.canvas = null;
    this.ringStripEl = null;
    this.inspectorEl = null;
  }

  render(container: HTMLElement, state: GameState): void {
    this.latestState = state;
    const player = state.players[state.localPlayerId];

    if (!this.initializedView && player) {
      this.panX = player.x;
      this.panY = player.y;
      this.zoom = 0.044;
      this.initializedView = true;
    }

    const needsHubShell =
      this.container !== container || !container.querySelector('.sd-map-hub');

    if (needsHubShell) {
      this.container = container;
      this.lastTabSig = '';
      this.lastSystemSig = '';
      this.lastRingSig = '';
      this.lastInspectorSig = '';
      this.canvas = null;
      this.ringStripEl = null;
      this.inspectorEl = null;
      container.innerHTML = `
        <div class="sd-stack sd-map-hub">
          <div class="sd-tabs hub-grid" id="map-hub-tabs"></div>
          <div id="map-hub-content" class="sd-stack"></div>
        </div>
      `;
      this.tabBarEl = container.querySelector<HTMLElement>('#map-hub-tabs');
      this.contentEl = container.querySelector<HTMLElement>('#map-hub-content');
    }

    if (this.activeTab === 'ship') {
      this.callbacks.onViewShip?.();
    }

    this.renderHubTabs(state);

    const content = this.contentEl;
    if (!content) return;

    if (this.activeTab === 'ship') {
      this.shipLoadoutSheet.render(content, state);
      return;
    }
    if (this.activeTab === 'routes') {
      this.routesSheet.render(content, state);
      return;
    }
    if (this.activeTab === 'tech') {
      this.techTreeSheet.render(content, state);
      return;
    }
    if (this.activeTab === 'events') {
      this.eventsSheet.render(content, state);
      return;
    }
    if (this.activeTab === 'system') {
      this.renderSystemTab(content, state);
      return;
    }

    const needsMapShell = !content.querySelector('.sd-map-root');
    if (needsMapShell) {
      this.lastInspectorSig = '';
      this.lastRingSig = '';
      content.innerHTML = `
        <div class="sd-stack sd-map-root">
          <div class="sd-map-wrap">
            <canvas class="sd-map-canvas" id="starmap-canvas"></canvas>
            <div class="sd-map-controls">
              <button type="button" class="sd-btn sm" id="map-zoom-out" aria-label="Zoom Out">−</button>
              <button type="button" class="sd-btn sm" id="map-zoom-in" aria-label="Zoom In">+</button>
              <button type="button" class="sd-btn sm amber" id="map-center">Center</button>
            </div>
          </div>
          <div id="starmap-ring-strip" class="sd-ring-pills"></div>
          <div class="sd-row" style="justify-content:space-between;font-size:11px;color:#a9b0c2;">
            <span>Drag to pan · Blue ? = uncharted world · Amber ? = event</span>
            <span id="starmap-worlds-count" class="sd-mono">${state.planets.filter((p) => p.discovered).length}/${state.planets.length} Charted</span>
          </div>
          <div id="starmap-inspector"></div>
        </div>
      `;

      this.canvas = content.querySelector<HTMLCanvasElement>('#starmap-canvas');
      this.ringStripEl = content.querySelector<HTMLElement>('#starmap-ring-strip');
      this.inspectorEl = content.querySelector<HTMLElement>('#starmap-inspector');
      this.bindCanvasEvents(content);
    } else {
      const worldsEl = content.querySelector('#starmap-worlds-count');
      if (worldsEl) {
        worldsEl.textContent = `${state.planets.filter((p) => p.discovered).length}/${state.planets.length} Charted`;
      }
    }

    this.renderRingStrip(state);
    this.drawMap();

    const now = performance.now();
    if (now - this.lastRenderMs >= 400 || needsMapShell) {
      this.lastRenderMs = now;
      this.renderInspector();
    }
  }

  private renderRingStrip(state: GameState): void {
    const el = this.ringStripEl;
    if (!el) return;
    const guide = getCampaignGuide(state);
    const maxSafeRing = getMaxSafeRing(state.unlockedTechs);
    const sig =
      guide.rings
        .map((r) => `${r.ring}:${r.owned}/${r.total}:${r.discovered}`)
        .join('|') + `::${guide.currentAct}::safe${maxSafeRing}`;
    if (sig === this.lastRingSig) return;
    this.lastRingSig = sig;

    el.innerHTML = guide.rings
      .map((r) => {
        const locked = r.ring > maxSafeRing;
        const cls = r.complete
          ? 'complete'
          : r.ring === guide.currentAct
            ? 'active'
            : '';
        const statusTag = locked
          ? `<span class="sd-ring-sub" style="color:#f0957f;">🔒 Haz</span>`
          : r.undiscoveredCount > 0
            ? `<span class="sd-ring-sub" style="color:#88b7c4;">${r.undiscoveredCount} ?</span>`
            : `<span class="sd-ring-sub" style="color:#7ea88e;">${r.complete ? '✓' : '100%'}</span>`;
        return `
          <button type="button" class="sd-ring-pill ${cls}" data-focus-ring="${r.ring}" title="Focus Ring ${r.ring} (${r.owned}/${r.total} owned, ${r.discovered}/${r.total} charted${locked ? ' — Shielding tech required' : ''})">
            <span class="sd-mono" style="font-weight:700;">R${r.ring}</span>
            <span class="sd-mono">${r.owned}/${r.total}</span>
            ${statusTag}
          </button>
        `;
      })
      .join('');

    el.querySelectorAll<HTMLElement>('[data-focus-ring]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ring = Number(btn.dataset.focusRing ?? '1');
        this.panX = 0;
        this.panY = 0;
        this.zoom = RING_FOCUS_ZOOM[ring] ?? 0.044;
        this.selectedId = null;
        this.lastInspectorSig = '';
        this.drawMap();
        this.renderInspector();
      });
    });
  }

  private renderHubTabs(state: GameState): void {
    const el = this.tabBarEl;
    if (!el) return;
    const player = state.players[state.localPlayerId];
    const unseenShip = this.callbacks.getUnseenShipItemCount?.() ?? 0;
    const disrupted = player
      ? state.routes.filter((r) => r.ownerId === player.id && r.disrupted).length
      : 0;
    const totalRoutes = player
      ? state.routes.filter((r) => r.ownerId === player.id).length
      : 0;
    const unlockedTech = state.unlockedTechs.length;
    const liveEvents = (state.worldEvents ?? []).filter(
      (ev) => ev.phase === 'uninvestigated' || ev.phase === 'active',
    );
    const activeEvents = liveEvents.filter((ev) => ev.phase === 'active').length;

    const sig = `${this.activeTab}:${unseenShip}:${disrupted}:${totalRoutes}:${unlockedTech}:${liveEvents.length}:${activeEvents}`;
    if (sig === this.lastTabSig) return;
    this.lastTabSig = sig;

    const shipPill =
      unseenShip > 0
        ? `<span class="sd-badge amber" style="padding:1px 5px;font-size:9px;">${unseenShip}</span>`
        : '';
    const routePill =
      disrupted > 0
        ? `<span class="sd-badge terra" style="padding:1px 5px;font-size:9px;">${disrupted}</span>`
        : totalRoutes > 0
          ? `<span class="sd-mono" style="font-size:10px;opacity:0.75;">${totalRoutes}</span>`
          : '';
    const eventPill =
      activeEvents > 0
        ? `<span class="sd-badge sage" style="padding:1px 5px;font-size:9px;">${liveEvents.length}</span>`
        : liveEvents.length > 0
          ? `<span class="sd-badge amber" style="padding:1px 5px;font-size:9px;">${liveEvents.length}</span>`
          : '';

    el.innerHTML = `
      <button type="button" class="sd-tab ${this.activeTab === 'starmap' ? 'active' : ''}" data-map-tab="starmap">
        <span class="hub-tab-ico">✦</span><span>Map</span>
      </button>
      <button type="button" class="sd-tab ${this.activeTab === 'ship' ? 'active' : ''}" data-map-tab="ship">
        <span class="hub-tab-ico">▲</span><span>Ship</span>${shipPill}
      </button>
      <button type="button" class="sd-tab ${this.activeTab === 'routes' ? 'active' : ''}" data-map-tab="routes">
        <span class="hub-tab-ico">⇄</span><span>Routes</span>${routePill}
      </button>
      <button type="button" class="sd-tab ${this.activeTab === 'tech' ? 'active' : ''}" data-map-tab="tech">
        <span class="hub-tab-ico">⚛</span><span>Tech</span><span class="sd-mono" style="font-size:10px;opacity:0.75;">${unlockedTech}/${TECH_TREE.length}</span>
      </button>
      <button type="button" class="sd-tab ${this.activeTab === 'events' ? 'active' : ''}" data-map-tab="events">
        <span class="hub-tab-ico">⚡</span><span>Events</span>${eventPill}
      </button>
      <button type="button" class="sd-tab ${this.activeTab === 'system' ? 'active' : ''}" data-map-tab="system">
        <span class="hub-tab-ico">⚙</span><span>System</span>
      </button>
    `;

    el.querySelectorAll<HTMLElement>('[data-map-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.mapTab as MapTab | undefined;
        if (!nextTab || nextTab === this.activeTab) return;
        this.setActiveTab(nextTab);
        if (this.container) {
          this.container.scrollTop = 0;
          this.render(this.container, this.transport.getState());
        }
      });
    });
  }

  private renderSystemTab(content: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const pf = state.playerFaction;
    const ownedWorlds = state.planets.filter((p) => p.owner === 'player').length;
    const activeRoutes = state.routes.filter((r) => r.ownerId === player.id).length;
    const audioEnabled = this.callbacks.isAudioEnabled?.() ?? true;
    const canInstallPwa = this.callbacks.canInstallPwa?.() ?? false;
    const modeLabel = this.callbacks.modeLabel ?? 'Local Sector';
    const elapsedWhole = Math.floor(state.elapsed);

    const sig = `${elapsedWhole}:${ownedWorlds}:${activeRoutes}:${state.unlockedTechs.length}:${Math.round(player.stats.creditsEarned)}:${player.stats.enemiesDestroyed}:${audioEnabled ? 1 : 0}:${canInstallPwa ? 1 : 0}:${this.confirmNewCampaign ? 1 : 0}`;
    if (sig === this.lastSystemSig && content.querySelector('.sd-system-root')) return;
    this.lastSystemSig = sig;

    content.innerHTML = `
      <div class="sd-stack sd-system-root">
        <div class="sd-card amber">
          <div class="sd-between" style="margin-bottom:10px;">
            <div class="sd-row" style="gap:10px;">
              ${getFactionIconSvg(pf.iconId, pf.color, 34)}
              <div>
                <div class="sd-section-hdr" style="margin:0;">Active Campaign</div>
                <div class="sd-title" style="font-size:15px;color:${esc(pf.color)};">${esc(pf.name)}</div>
              </div>
            </div>
            <span class="sd-badge amber">${esc(modeLabel)}</span>
          </div>

          <div class="sd-grid-2">
            <div class="sd-stat-box">
              <div class="sd-stat-k">Campaign Time</div>
              <div class="sd-stat-v">${esc(formatDuration(state.elapsed))}</div>
            </div>
            <div class="sd-stat-box">
              <div class="sd-stat-k">Worlds Owned</div>
              <div class="sd-stat-v">${ownedWorlds}/${state.planets.length}</div>
            </div>
            <div class="sd-stat-box">
              <div class="sd-stat-k">Active Routes</div>
              <div class="sd-stat-v">${activeRoutes}</div>
            </div>
            <div class="sd-stat-box">
              <div class="sd-stat-k">Techs Unlocked</div>
              <div class="sd-stat-v">${state.unlockedTechs.length}/${TECH_TREE.length}</div>
            </div>
            <div class="sd-stat-box">
              <div class="sd-stat-k">Credits Earned</div>
              <div class="sd-stat-v">${Math.round(player.stats.creditsEarned)} CR</div>
            </div>
            <div class="sd-stat-box">
              <div class="sd-stat-k">Enemies Defeated</div>
              <div class="sd-stat-v">${player.stats.enemiesDestroyed}</div>
            </div>
          </div>
        </div>

        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Lo-Fi Audio</div>
              <div class="sd-sub">${audioEnabled ? 'Warm Rhodes &amp; ambient vinyl active' : 'Audio currently muted'}</div>
            </div>
            <button type="button" id="hub-btn-audio" class="sd-btn sm ${audioEnabled ? 'sage' : ''}">
              ${audioEnabled ? '♪ On' : '♪̸ Muted'}
            </button>
          </div>
          <div class="sd-sub" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(242,231,211,0.08);font-size:11px;">
            Controls: Drag / WASD Fly · Extend Stick / Shift Boost · Tap ship to target · M Map · I Ship · R Routes · E Dock
          </div>
        </div>

        <div class="sd-card">
          <div class="sd-title" style="margin-bottom:8px;">Campaign Systems</div>
          <div class="sd-stack" style="gap:8px;">
            <button type="button" id="hub-btn-resume" class="sd-btn primary block">Resume Flight</button>
            <button type="button" id="hub-btn-save" class="sd-btn sage block">Save Campaign</button>
            ${
              canInstallPwa
                ? `<button type="button" id="hub-btn-pwa" class="sd-btn block">Install SUNDRIFT (PWA)</button>`
                : ''
            }
            ${
              this.confirmNewCampaign
                ? `<div class="sd-card alert" style="padding:10px;">
                    <div class="sd-sub" style="color:#ffd9cf;margin-bottom:8px;">
                      Start a new campaign? Your current unsaved progress will be replaced once you launch a new faction.
                    </div>
                    <div class="sd-row">
                      <button type="button" id="hub-btn-new-confirm" class="sd-btn danger sm" style="flex:1;">Confirm New Campaign</button>
                      <button type="button" id="hub-btn-new-cancel" class="sd-btn sm" style="flex:1;">Cancel</button>
                    </div>
                  </div>`
                : `<button type="button" id="hub-btn-new" class="sd-btn danger block">New Campaign</button>`
            }
          </div>
        </div>
      </div>
    `;

    content.querySelector('#hub-btn-audio')?.addEventListener('click', () => {
      this.callbacks.onToggleAudio?.();
      this.lastSystemSig = '';
      this.renderSystemTab(content, this.transport.getState());
    });

    content.querySelector('#hub-btn-resume')?.addEventListener('click', () => {
      this.callbacks.onClose?.();
    });

    content.querySelector('#hub-btn-save')?.addEventListener('click', () => {
      this.callbacks.onSaveCampaign?.();
    });

    content.querySelector('#hub-btn-pwa')?.addEventListener('click', () => {
      this.callbacks.onInstallPwa?.();
    });

    content.querySelector('#hub-btn-new')?.addEventListener('click', () => {
      this.confirmNewCampaign = true;
      this.lastSystemSig = '';
      this.renderSystemTab(content, this.transport.getState());
    });

    content.querySelector('#hub-btn-new-cancel')?.addEventListener('click', () => {
      this.confirmNewCampaign = false;
      this.lastSystemSig = '';
      this.renderSystemTab(content, this.transport.getState());
    });

    content.querySelector('#hub-btn-new-confirm')?.addEventListener('click', () => {
      this.confirmNewCampaign = false;
      this.callbacks.onNewCampaign?.();
    });
  }

  private bindCanvasEvents(container: HTMLElement): void {
    const canvas = this.canvas;
    if (!canvas) return;

    container.querySelector('#map-zoom-in')?.addEventListener('click', () => {
      this.zoom = Math.min(0.18, this.zoom * 1.28);
      this.drawMap();
    });

    container.querySelector('#map-zoom-out')?.addEventListener('click', () => {
      this.zoom = Math.max(0.022, this.zoom / 1.28);
      this.drawMap();
    });

    container.querySelector('#map-center')?.addEventListener('click', () => {
      const state = this.latestState;
      const p = state?.players[state.localPlayerId];
      if (p) {
        this.panX = p.x;
        this.panY = p.y;
        this.drawMap();
      }
    });

    canvas.addEventListener('pointerdown', (ev) => {
      this.dragging = true;
      this.dragMoved = 0;
      this.dragStartX = ev.clientX;
      this.dragStartY = ev.clientY;
      this.dragPanStartX = this.panX;
      this.dragPanStartY = this.panY;
      canvas.setPointerCapture(ev.pointerId);
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!this.dragging) return;
      const dx = ev.clientX - this.dragStartX;
      const dy = ev.clientY - this.dragStartY;
      this.dragMoved = Math.max(this.dragMoved, Math.hypot(dx, dy));
      this.panX = this.dragPanStartX - dx / this.zoom;
      this.panY = this.dragPanStartY + dy / this.zoom;
      this.drawMap();
    });

    const endPointer = (ev: PointerEvent): void => {
      if (!this.dragging) return;
      this.dragging = false;
      if (this.dragMoved < 10) {
        this.handleCanvasTap(ev.clientX, ev.clientY);
      }
    };

    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', () => {
      this.dragging = false;
    });

    canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        this.zoom = Math.max(0.022, Math.min(0.18, this.zoom * factor));
        this.drawMap();
      },
      { passive: false },
    );
  }

  private handleCanvasTap(clientX: number, clientY: number): void {
    const canvas = this.canvas;
    const state = this.latestState;
    if (!canvas || !state) return;

    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = (sx - rect.width * 0.5) / this.zoom + this.panX;
    const wy = -(sy - rect.height * 0.5) / this.zoom + this.panY;

    let bestId: string | null = null;
    let bestScreenDist = 28;

    for (const ev of state.worldEvents ?? []) {
      if (ev.phase !== 'uninvestigated' && ev.phase !== 'active') continue;
      let ex = ev.x;
      let ey = ev.y;
      if (ev.phase === 'active' && (ev.escortShipId || ev.raiderShipId)) {
        const ship = state.enemies.find(
          (e) => e.id === (ev.escortShipId ?? ev.raiderShipId) && e.hp > 0,
        );
        if (ship) {
          ex = ship.x;
          ey = ship.y;
        }
      }
      const screenDist = Math.hypot(ex - wx, ey - wy) * this.zoom;
      if (screenDist < bestScreenDist) {
        bestScreenDist = screenDist;
        bestId = `ev:${ev.id}`;
      }
    }

    for (const p of state.planets) {
      const screenDist = Math.hypot(p.x - wx, p.y - wy) * this.zoom;
      if (screenDist < bestScreenDist) {
        bestScreenDist = screenDist;
        bestId = p.id;
      }
    }

    for (const s of state.stations) {
      if (!s.discovered) continue;
      const screenDist = Math.hypot(s.x - wx, s.y - wy) * this.zoom;
      if (screenDist < bestScreenDist) {
        bestScreenDist = screenDist;
        bestId = s.id;
      }
    }

    this.selectedId = bestId;
    this.lastInspectorSig = '';
    this.drawMap();
    this.renderInspector();
  }

  private drawMap(): void {
    const canvas = this.canvas;
    const state = this.latestState;
    if (!canvas || !state) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const h = Math.max(200, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#0f121b';
    ctx.fillRect(0, 0, w, h);

    const toScreenX = (wx: number): number => w * 0.5 + (wx - this.panX) * this.zoom;
    const toScreenY = (wy: number): number => h * 0.5 - (wy - this.panY) * this.zoom;
    const cx0 = toScreenX(0);
    const cy0 = toScreenY(0);

    // 4 concentric frontier rings (highlight locked hazard rings)
    const maxSafeRing = getMaxSafeRing(state.unlockedTechs);
    ctx.save();
    for (let ring = 1; ring <= 4; ring++) {
      const rPx = state.worldRadius * (ring * 0.25) * this.zoom;
      const isLocked = ring > maxSafeRing;
      ctx.beginPath();
      ctx.arc(cx0, cy0, rPx, 0, Math.PI * 2);
      ctx.strokeStyle = isLocked
        ? 'rgba(212, 107, 84, 0.42)'
        : 'rgba(242, 231, 211, 0.14)';
      ctx.lineWidth = isLocked ? 1.25 : 1;
      ctx.setLineDash([5, 6]);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.fillStyle = isLocked
        ? 'rgba(240, 149, 127, 0.72)'
        : 'rgba(169, 176, 194, 0.45)';
      ctx.font = '500 9px "IBM Plex Mono", monospace';
      ctx.fillText(isLocked ? `R${ring} 🔒` : `R${ring}`, cx0 + 4, cy0 - rPx + 11);
    }
    ctx.restore();

    // Active routes
    const nowSec = performance.now() * 0.001;
    const pulse = 0.55 + 0.45 * Math.sin(nowSec * 5.2);
    for (const route of state.routes) {
      if (!route.active) continue;
      const fromLoc = getLocationById(state, route.fromPlanetId);
      const toLoc = getLocationById(state, route.toPlanetId);
      if (!fromLoc || !toLoc) continue;

      const x1 = toScreenX(fromLoc.x);
      const y1 = toScreenY(fromLoc.y);
      const x2 = toScreenX(toLoc.x);
      const y2 = toScreenY(toLoc.y);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      if (route.disrupted) {
        ctx.strokeStyle = `rgba(212, 107, 84, ${(0.45 + 0.45 * pulse).toFixed(2)})`;
        ctx.lineWidth = 2.2;
      } else {
        ctx.strokeStyle = 'rgba(232, 168, 99, 0.58)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
      }
      ctx.stroke();
      ctx.restore();

      const cPos = getRouteCourierPos(state, route);
      if (cPos) {
        const cx = toScreenX(cPos.x);
        const cy = toScreenY(cPos.y);
        ctx.beginPath();
        ctx.arc(cx, cy, route.disrupted ? 3.5 : 2.6, 0, Math.PI * 2);
        ctx.fillStyle = route.disrupted ? '#ff7b61' : '#f2e7d3';
        ctx.fill();
      }
    }

    // Fog-of-War overlay canvas
    if (!this.fogCanvas) {
      this.fogCanvas = document.createElement('canvas');
    }
    if (this.fogCanvas.width !== w || this.fogCanvas.height !== h) {
      this.fogCanvas.width = w;
      this.fogCanvas.height = h;
    }
    const fctx = this.fogCanvas.getContext('2d');
    if (fctx) {
      fctx.globalCompositeOperation = 'source-over';
      fctx.clearRect(0, 0, w, h);
      fctx.fillStyle = 'rgba(10, 12, 20, 0.84)';
      fctx.fillRect(0, 0, w, h);

      fctx.globalCompositeOperation = 'destination-out';
      for (const pt of state.fogRevealPoints) {
        const sx = toScreenX(pt.x);
        const sy = toScreenY(pt.y);
        const r = Math.max(12, pt.radius * this.zoom);
        const grad = fctx.createRadialGradient(sx, sy, r * 0.45, sx, sy, r);
        grad.addColorStop(0, 'rgba(0,0,0,1)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        fctx.fillStyle = grad;
        fctx.beginPath();
        fctx.arc(sx, sy, r, 0, Math.PI * 2);
        fctx.fill();
      }

      for (const pl of Object.values(state.players)) {
        const sx = toScreenX(pl.x);
        const sy = toScreenY(pl.y);
        const r = Math.max(16, 440 * this.zoom);
        const grad = fctx.createRadialGradient(sx, sy, r * 0.4, sx, sy, r);
        grad.addColorStop(0, 'rgba(0,0,0,1)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        fctx.fillStyle = grad;
        fctx.beginPath();
        fctx.arc(sx, sy, r, 0, Math.PI * 2);
        fctx.fill();
      }
      ctx.drawImage(this.fogCanvas, 0, 0, w, h);
    }

    const placedLabels: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const placeLabel = (text: string, sx: number, baseY: number): number => {
      ctx.font = '500 10px "Space Grotesk", sans-serif';
      const boxW = Math.max(24, ctx.measureText(text).width) + 6;
      const boxH = 12;
      const halfW = boxW * 0.5;
      const offsets = [0, 14, -14, 28, -28, 42, -42];
      for (const off of offsets) {
        const y = baseY + off;
        const x1 = sx - halfW;
        const x2 = sx + halfW;
        const y1 = y - boxH + 2;
        const y2 = y + 2;
        const overlaps = placedLabels.some(
          (b) => x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1,
        );
        if (!overlaps) {
          placedLabels.push({ x1, y1, x2, y2 });
          return y;
        }
      }
      placedLabels.push({
        x1: sx - halfW,
        y1: baseY - boxH + 2,
        x2: sx + halfW,
        y2: baseY + 2,
      });
      return baseY;
    };

    // Undiscovered Planets (? mystery markers in ice-blue)
    for (const p of state.planets) {
      if (p.discovered) continue;
      const sx = toScreenX(p.x);
      const sy = toScreenY(p.y);
      const isSelected = this.selectedId === p.id;
      const r = 8.5;

      ctx.save();
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 19, 30, 0.9)';
      ctx.fill();
      ctx.strokeStyle = isSelected
        ? '#f2e7d3'
        : `rgba(136, 183, 196, ${(0.55 + 0.35 * pulse).toFixed(2)})`;
      ctx.lineWidth = isSelected ? 1.8 : 1.3;
      ctx.setLineDash([3, 2.5]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isSelected ? '#f2e7d3' : '#9ad0df';
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', sx, sy + 0.5);
      ctx.restore();
    }

    // Discovered Stations
    for (const s of state.stations) {
      if (!s.discovered) continue;
      const sx = toScreenX(s.x);
      const sy = toScreenY(s.y);
      const isSelected = this.selectedId === s.id;

      ctx.save();
      if (s.hasRelay) {
        ctx.beginPath();
        ctx.arc(sx, sy, 10, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(136, 183, 196, 0.75)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      ctx.translate(sx, sy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = s.isBlackMarket ? '#d46b54' : '#e8a863';
      ctx.fillRect(-4.5, -4.5, 9, 9);
      ctx.restore();

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(sx, sy, 13, 0, Math.PI * 2);
        ctx.strokeStyle = '#f2e7d3';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      const labelY = placeLabel(s.name, sx, sy + 18);
      ctx.fillStyle = 'rgba(242, 231, 211, 0.86)';
      ctx.font = '500 10px "Space Grotesk", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(s.name, sx, labelY);
    }

    // Discovered Planets (showing player's custom faction icon)
    const pf = state.playerFaction;
    for (const p of state.planets) {
      if (!p.discovered) continue;
      const sx = toScreenX(p.x);
      const sy = toScreenY(p.y);
      const r = Math.max(6, Math.min(11, p.radius * this.zoom * 1.15));
      const color = ownerColor(p.owner, pf.color);
      const isSelected = this.selectedId === p.id;

      if (p.hasRelay) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(136, 183, 196, 0.8)';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = p.owner === 'player' ? '#1a2030' : color;
      ctx.fill();
      ctx.strokeStyle = p.owner === 'player' ? pf.color : '#141722';
      ctx.lineWidth = p.owner === 'player' ? 1.8 : 1.2;
      ctx.stroke();

      if (p.owner === 'player') {
        drawFactionIconCanvas(ctx, pf.iconId, sx, sy, r * 0.78, pf.color);
      } else if (p.probed) {
        ctx.fillStyle = '#141722';
        ctx.font = '700 8px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(focusGlyph(p.focus), sx, sy + 0.5);
        ctx.textBaseline = 'alphabetic';
      }

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 7, 0, Math.PI * 2);
        ctx.strokeStyle = '#f2e7d3';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      const labelY = placeLabel(p.name, sx, sy + r + 12);
      ctx.fillStyle = 'rgba(242, 231, 211, 0.9)';
      ctx.font = '500 10px "Space Grotesk", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.name, sx, labelY);
    }

    // Live Frontier Random Events (amber ? diamonds when uninvestigated; archetype beacons when active)
    for (const ev of state.worldEvents ?? []) {
      if (ev.phase !== 'uninvestigated' && ev.phase !== 'active') continue;
      let bx = ev.x;
      let by = ev.y;
      if (ev.phase === 'active' && (ev.escortShipId || ev.raiderShipId)) {
        const ship = state.enemies.find(
          (e) => e.id === (ev.escortShipId ?? ev.raiderShipId) && e.hp > 0,
        );
        if (ship) {
          bx = ship.x;
          by = ship.y;
        }
      }
      const sx = toScreenX(bx);
      const sy = toScreenY(by);
      const isSelected = this.selectedId === `ev:${ev.id}`;

      const strokeColor =
        ev.phase === 'uninvestigated'
          ? '#e8a863'
          : ev.kind === 'named_raider'
            ? '#d46b54'
            : ev.kind === 'escort_convoy'
              ? '#7ea88e'
              : '#e8a863';
      const glyph =
        ev.phase === 'uninvestigated'
          ? '?'
          : ev.kind === 'named_raider'
            ? '☠'
            : ev.kind === 'escort_convoy'
              ? '⛨'
              : '◈';

      ctx.save();
      // Pulsing outer halo
      ctx.beginPath();
      ctx.arc(sx, sy, 11.5 + pulse * 3.2, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? '#f2e7d3' : strokeColor;
      ctx.globalAlpha = isSelected ? 0.95 : ev.tracked ? 0.85 : 0.45 + 0.35 * pulse;
      ctx.lineWidth = isSelected || ev.tracked ? 1.8 : 1.3;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // Amber diamond body
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = 'rgba(20, 23, 34, 0.94)';
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.6;
      ctx.fillRect(-6.5, -6.5, 13, 13);
      ctx.strokeRect(-6.5, -6.5, 13, 13);
      ctx.restore();

      ctx.fillStyle = strokeColor;
      ctx.font = '700 10px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, sx, sy + 0.5);
      ctx.restore();
    }

    // Players
    for (const pl of Object.values(state.players)) {
      const sx = toScreenX(pl.x);
      const sy = toScreenY(pl.y);
      const isLocal = pl.id === state.localPlayerId;

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(-pl.angle);
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(-6, 5);
      ctx.lineTo(-3, 0);
      ctx.lineTo(-6, -5);
      ctx.closePath();
      ctx.fillStyle = isLocal ? '#f2e7d3' : pf.color;
      ctx.fill();
      ctx.strokeStyle = '#141722';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      if (!isLocal) {
        ctx.fillStyle = pf.color;
        ctx.font = '600 9px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(pl.callsign, sx, sy - 10);
      }
    }

    ctx.restore();
  }

  private renderInspector(): void {
    const el = this.inspectorEl;
    const state = this.latestState;
    if (!el || !state) return;

    const player = state.players[state.localPlayerId];
    if (!player) return;

    if (!this.selectedId) {
      const guide = getCampaignGuide(state);
      const pinnedDir = this.callbacks.getPinnedDirective?.() ?? null;
      const activeDir = pinnedDir ?? guide.nextDirective;
      const liveEvents = (state.worldEvents ?? []).filter(
        (ev) => ev.phase === 'uninvestigated' || ev.phase === 'active',
      );
      const neutralWorlds = state.planets.filter(
        (p) => p.discovered && p.owner === 'neutral',
      );
      const holdoutWorlds = state.planets.filter(
        (p) => p.discovered && p.owner === 'bandit',
      );

      const emptySig =
        `overview:${guide.currentAct}:${guide.ownedCount}:${guide.discoveredCount}:${activeDir.id}:${pinnedDir ? 1 : 0}:` +
        `${liveEvents.map((ev) => `${ev.id}:${ev.phase}:${ev.difficulty}:${ev.tracked ? 1 : 0}`).join(',')}:` +
        `${guide.alerts.map((a) => `${a.planetId}:${a.kind}`).join(',')}:` +
        `${neutralWorlds.map((p) => `${p.id}:${p.probed ? 1 : 0}`).join(',')}:${holdoutWorlds.map((p) => p.id).join(',')}`;

      if (this.lastInspectorSig !== emptySig) {
        this.lastInspectorSig = emptySig;
        const dir = activeDir;

        const quickGroups: string[] = [];
        if (liveEvents.length > 0) {
          quickGroups.push(`
            <div class="sd-quick-group">
              <div class="sd-sub" style="font-size:10px;color:#e8a863;margin-bottom:4px;">? Frontier Signals (${liveEvents.length})</div>
              <div class="sd-quick-targets">
                ${liveEvents
                  .map((ev) => {
                    const diffShort = EVENT_DIFFICULTY_META[ev.difficulty ?? 'low'].short;
                    const label =
                      ev.phase === 'uninvestigated'
                        ? `? ${diffShort} · R${ev.ring}`
                        : ev.kind === 'named_raider'
                          ? `☠ ${ev.raiderName ?? 'Raider'}`
                          : ev.kind === 'escort_convoy'
                            ? `⛨ ${ev.escortShipName ?? 'Convoy'}`
                            : `◈ Debris · ${diffShort}`;
                    return `<button type="button" class="sd-btn sm amber" data-focus-event="${esc(ev.id)}">${esc(label)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          `);
        }

        if (guide.alerts.length > 0) {
          quickGroups.push(`
            <div class="sd-quick-group">
              <div class="sd-sub" style="font-size:10px;color:#e8a863;margin-bottom:4px;">⚠ Colony Attention Needed</div>
              <div class="sd-quick-targets">
                ${guide.alerts
                  .slice(0, 6)
                  .map(
                    (a) =>
                      `<button type="button" class="sd-btn sm amber" data-focus-loc="${esc(a.planetId)}">${esc(a.planetName)} · ${esc(a.label)}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          `);
        }

        if (neutralWorlds.length > 0) {
          quickGroups.push(`
            <div class="sd-quick-group">
              <div class="sd-sub" style="font-size:10px;color:#a9b0c2;margin-bottom:4px;">○ Neutral Frontier Worlds (${neutralWorlds.length})</div>
              <div class="sd-quick-targets">
                ${neutralWorlds
                  .slice(0, 8)
                  .map(
                    (p) =>
                      `<button type="button" class="sd-btn sm" data-focus-loc="${esc(p.id)}">R${p.ring} · ${esc(p.name)}${p.probed ? '' : ' (Unprobed)'}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          `);
        }

        if (holdoutWorlds.length > 0) {
          quickGroups.push(`
            <div class="sd-quick-group">
              <div class="sd-sub" style="font-size:10px;color:#f0957f;margin-bottom:4px;">☠ Raider Holdouts (${holdoutWorlds.length})</div>
              <div class="sd-quick-targets">
                ${holdoutWorlds
                  .slice(0, 8)
                  .map(
                    (p) =>
                      `<button type="button" class="sd-btn sm danger" data-focus-loc="${esc(p.id)}">R${p.ring} · ${esc(p.name)}${p.defenseHp <= 0 ? ' (Cleared)' : ''}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          `);
        }

        el.innerHTML = `
          <div class="sd-stack">
            <div class="sd-card amber">
              <div class="sd-between">
                <span class="sd-badge amber">${esc(guide.actTitle)}</span>
                <span class="sd-mono" style="font-size:11px;color:#e8a863;">${guide.ownedCount}/${guide.totalCount} Unified</span>
              </div>
              <div class="sd-title" style="margin-top:6px;">${esc(dir.headline)}</div>
              <div class="sd-sub" style="margin-top:3px;">${esc(dir.detail)}</div>
              <div class="sd-row" style="margin-top:9px;">
                ${
                  pinnedDir
                    ? `<button type="button" class="sd-btn sm danger" id="map-btn-directive-untrack">Untrack Objective</button>`
                    : `<button type="button" class="sd-btn sm primary" id="map-btn-directive-cta">${esc(dir.ctaLabel)}</button>`
                }
              </div>
            </div>
            ${
              quickGroups.length > 0
                ? `<div class="sd-card">
                    <div class="sd-section-hdr" style="margin:0 0 6px;">Frontier Quick-Targets</div>
                    <div class="sd-stack" style="gap:8px;">${quickGroups.join('')}</div>
                  </div>`
                : ''
            }
          </div>
        `;

        el.querySelector('#map-btn-directive-untrack')?.addEventListener('click', () => {
          this.callbacks.onUntrackDirective?.();
          this.lastInspectorSig = '';
          this.renderInspector();
        });

        el.querySelector('#map-btn-directive-cta')?.addEventListener('click', () => {
          if (dir.actionKind === 'waypoint' && dir.targetLocationId) {
            if (this.callbacks.onPinDirective) {
              this.callbacks.onPinDirective(dir);
            } else {
              this.callbacks.onTrackLocation?.(dir.targetLocationId);
            }
            this.callbacks.onClose?.();
          } else if (dir.actionKind === 'open_map' && dir.targetRing) {
            this.panX = 0;
            this.panY = 0;
            this.zoom = RING_FOCUS_ZOOM[dir.targetRing] ?? 0.044;
            this.drawMap();
          } else if (dir.actionKind === 'open_routes') {
            this.switchHubTab('routes');
          } else if (dir.actionKind === 'open_tech') {
            this.switchHubTab('tech');
          } else if (dir.actionKind === 'open_events') {
            this.switchHubTab('events');
          }
        });

        el.querySelectorAll<HTMLElement>('[data-focus-event]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const evId = btn.dataset.focusEvent;
            if (!evId) return;
            const target = (state.worldEvents ?? []).find((e) => e.id === evId);
            if (!target) return;
            this.selectedId = `ev:${target.id}`;
            this.panX = target.x;
            this.panY = target.y;
            this.zoom = Math.max(this.zoom, 0.068);
            this.lastInspectorSig = '';
            this.drawMap();
            this.renderInspector();
          });
        });

        el.querySelectorAll<HTMLElement>('[data-focus-loc]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const locId = btn.dataset.focusLoc;
            if (!locId) return;
            const target = getLocationById(state, locId);
            if (!target) return;
            this.selectedId = target.id;
            this.panX = target.x;
            this.panY = target.y;
            this.zoom = Math.max(this.zoom, 0.068);
            this.lastInspectorSig = '';
            this.drawMap();
            this.renderInspector();
          });
        });
      }
      return;
    }

    // Selected Frontier Event
    if (this.selectedId.startsWith('ev:')) {
      const evId = this.selectedId.slice(3);
      const ev = (state.worldEvents ?? []).find(
        (e) => e.id === evId && (e.phase === 'uninvestigated' || e.phase === 'active'),
      );
      if (!ev) {
        this.selectedId = null;
        this.lastInspectorSig = '';
        this.renderInspector();
        return;
      }
      const dist = Math.round(Math.hypot(ev.x - player.x, ev.y - player.y));
      const evSig = `ev:${ev.id}:${ev.phase}:${ev.difficulty}:${ev.tracked ? 1 : 0}:${Math.round(dist / 25)}`;
      if (this.lastInspectorSig === evSig) return;
      this.lastInspectorSig = evSig;

      const isMystery = ev.phase === 'uninvestigated';
      const diffMeta = EVENT_DIFFICULTY_META[ev.difficulty ?? 'low'];
      el.innerHTML = `
        <div class="sd-card amber">
          <div class="sd-between">
            <div>
              <div class="sd-title">${isMystery ? '? Unidentified Frontier Signal' : esc(ev.title)}</div>
              <div class="sd-sub">Ring ${ev.ring} · Dist ${dist}m</div>
            </div>
            <div class="sd-row" style="gap:4px;">
              <span class="sd-badge" style="color:${esc(diffMeta.color)};border-color:${esc(diffMeta.color)};">${esc(diffMeta.short)}</span>
              <span class="sd-badge amber">${isMystery ? '? SIGNAL' : ev.kind.replace('_', ' ').toUpperCase()}</span>
            </div>
          </div>
          <div class="sd-sub" style="margin-top:6px;">
            ${isMystery ? 'Fly within 420m to reveal — Named Raider, Debris Salvage Field, or Stranded Convoy.' : esc(ev.description)}
          </div>
          <div class="sd-row" style="margin-top:10px;">
            <button type="button" class="sd-btn sm ${ev.tracked ? 'primary' : 'amber'}" id="map-btn-track-event">
              ${ev.tracked ? 'Clear Track' : 'Track ?'}
            </button>
            <button type="button" class="sd-btn sm" id="map-btn-open-events">Events Tab</button>
          </div>
        </div>
      `;

      el.querySelector('#map-btn-track-event')?.addEventListener('click', () => {
        const nextId = ev.tracked ? null : ev.id;
        this.transport.sendCommand({
          type: 'track_event',
          playerId: state.localPlayerId,
          eventId: nextId,
        });
        if (nextId) {
          this.callbacks.onClose?.();
        } else {
          this.lastInspectorSig = '';
          this.renderInspector();
        }
      });

      el.querySelector('#map-btn-open-events')?.addEventListener('click', () => {
        this.switchHubTab('events');
      });
      return;
    }

    const loc = getLocationById(state, this.selectedId);
    if (!loc) {
      this.selectedId = null;
      this.lastInspectorSig = '';
      this.renderInspector();
      return;
    }

    // Selected Undiscovered Planet (? mystery world)
    if (!loc.discovered) {
      const dist = Math.round(Math.hypot(loc.x - player.x, loc.y - player.y));
      const isPinned = this.callbacks.getTrackedLocationId?.() === loc.id;
      const unkSig = `unk:${loc.id}:${isPinned ? 1 : 0}:${Math.round(dist / 25)}`;
      if (this.lastInspectorSig === unkSig) return;
      this.lastInspectorSig = unkSig;

      el.innerHTML = `
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title" style="color:#9ad0df;">? Uncharted World</div>
              <div class="sd-sub">Ring ${loc.ring} · Dist ${dist}m</div>
            </div>
            <span class="sd-badge ice">UNDISCOVERED</span>
          </div>
          <div class="sd-sub" style="margin-top:6px;">
            Fly within sensor range to chart this world and reveal its biome, resources, and faction status.
          </div>
          <div class="sd-row" style="margin-top:10px;">
            <button type="button" class="sd-btn sm ${isPinned ? 'primary' : ''}" id="map-btn-track-unk">
              ${isPinned ? 'Clear Waypoint' : 'Track ?'}
            </button>
          </div>
        </div>
      `;

      el.querySelector('#map-btn-track-unk')?.addEventListener('click', () => {
        const next = isPinned ? null : loc.id;
        this.callbacks.onTrackLocation?.(next);
        if (next) {
          this.callbacks.onClose?.();
        } else {
          this.lastInspectorSig = '';
          this.renderInspector();
        }
      });
      return;
    }

    const isPlanet = 'biome' in loc;
    const dist = Math.hypot(player.x - loc.x, player.y - loc.y);
    const inOrbit = dist <= loc.orbitRadius + 30;
    const relayTech = hasTech(state, 'rel_network');
    const canWarp =
      loc.hasRelay && relayTech && player.fuel >= RELAY_WARP_FUEL_COST && !inOrbit;
    const isPinned = this.callbacks.getTrackedLocationId?.() === loc.id;

    const sig = isPlanet
      ? `p:${loc.id}:${loc.probed}:${loc.owner}:${loc.focus}:${loc.colonyTier}:${(loc.harvestResources ?? []).join(',')}:${JSON.stringify(loc.stockpile)}:${loc.hasRelay}:${inOrbit}:${Math.floor(player.fuel)}:${relayTech}:${isPinned}`
      : `s:${loc.id}:${loc.hasRelay}:${inOrbit}:${Math.floor(player.fuel)}:${relayTech}:${isPinned}`;

    if (sig === this.lastInspectorSig) return;
    this.lastInspectorSig = sig;

    const pf = state.playerFaction;
    let bodyHtml = '';
    if (isPlanet) {
      const palette = BIOME_PALETTES[loc.biome];
      const oColor = ownerColor(loc.owner, pf.color);
      const stockUsed = getCargoUsed(loc.stockpile);
      const stockCap = getColonyStorageCap(state, loc);
      const stockEntries = listCargoEntries(loc.stockpile);
      const prodSummary =
        loc.owner === 'player' ? getColonyProductionSummary(state, loc) : null;

      const producingHtml =
        prodSummary
          ? `<div style="margin-top:8px;padding-top:7px;border-top:1px solid rgba(242,231,211,0.08);">
              <div class="sd-between" style="font-size:11px;color:#a9b0c2;">
                <span>Currently Producing</span>
                <span class="sd-mono" style="color:${prodSummary.active ? '#9bc4aa' : '#e8a863'};">${esc(prodSummary.statusLabel)}</span>
              </div>
              ${
                prodSummary.items.length > 0
                  ? `<div class="sd-row" style="margin-top:5px;gap:5px;">
                      ${prodSummary.items
                        .map((item) => {
                          const meta = RESOURCES[item.resourceId];
                          const qMeta = item.quality ? QUALITY_META[item.quality] : null;
                          const qTag = qMeta
                            ? `<span class="sd-badge ${esc(qMeta.badgeClass)}" style="padding:1px 4px;font-size:9px;">${esc(qMeta.short)}</span>`
                            : '';
                          return `<span class="sd-badge" style="gap:4px;color:${esc(meta.color)};">${getResourceIconSvg(item.resourceId, 12)}<span>${esc(meta.name)}</span>${qTag}${item.detail ? `<span style="color:#a9b0c2;font-size:9px;">${esc(item.detail)}</span>` : ''}</span>`;
                        })
                        .join('')}
                    </div>`
                  : ''
              }
            </div>`
          : '';

      const depositHtml = loc.probed
        ? `<div style="margin-top:8px;">
            <div class="sd-sub" style="font-size:10px;margin-bottom:4px;">Surveyed Deposits (Rate/s · Quality · Purity % Upgrade Chance)</div>
            <div class="sd-grid-2">
              ${RAW_RESOURCES.map((r) => {
                const dep = loc.deposits[r];
                const purityPct = Math.round(dep.purityRating * 100);
                const meta = RESOURCES[r];
                const qMeta = QUALITY_META[dep.quality];
                const barPct = Math.min(100, Math.round((dep.ratePerSec / 0.45) * 100));
                return `
                  <div>
                    <div class="sd-between" style="font-size:11px;">
                      <span class="sd-row" style="gap:4px;color:${esc(meta.color)};">${getResourceIconSvg(r, 13)}<span>${esc(meta.name)}</span></span>
                      <span class="sd-mono" style="color:${esc(qMeta.color)};">${esc(qMeta.short)} · ${dep.ratePerSec.toFixed(2)}/s</span>
                    </div>
                    <div class="sd-bar-track" style="margin-top:3px;">
                      <div class="sd-bar-fill" style="width:${barPct}%;background:${esc(meta.color)};"></div>
                    </div>
                    <div class="sd-sub" style="font-size:9.5px;margin-top:1px;">${purityPct}% purity</div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>`
        : `<div class="sd-sub" style="margin-top:6px;">Surface unprobed — fly into orbit and launch a survey probe to reveal harvest rates and purity % upgrade chances.</div>`;

      const storageHtml =
        loc.owner === 'player'
          ? `<div style="margin-top:8px;padding-top:7px;border-top:1px solid rgba(242,231,211,0.08);">
              <div class="sd-between" style="font-size:11px;color:#a9b0c2;">
                <span>Planetary Storage</span>
                <span class="sd-mono" style="color:${stockUsed >= stockCap ? '#f0957f' : '#f2e7d3'};">${stockUsed}/${stockCap}</span>
              </div>
              ${
                stockEntries.length > 0
                  ? `<div class="sd-row" style="margin-top:5px;gap:5px;">
                      ${stockEntries
                        .map((e) => {
                          const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                          return `<span class="sd-badge" style="gap:4px;color:${esc(RESOURCES[e.id].color)};">${getResourceIconSvg(e.id, 12)}<span>${e.amount} ${esc(qStr)}</span></span>`;
                        })
                        .join('')}
                    </div>`
                  : `<div class="sd-sub" style="font-size:10px;margin-top:3px;">Empty</div>`
              }
            </div>`
          : '';

      bodyHtml = `
        <div class="sd-between">
          <div>
            <div class="sd-row" style="gap:6px;">
              ${loc.owner === 'player' ? getFactionIconSvg(pf.iconId, pf.color, 17) : ''}
              <span class="sd-title">${esc(loc.name)}</span>
            </div>
            <div class="sd-sub" style="color:${esc(palette.accent)};">${esc(biomeLabel(loc.biome))} · Ring ${loc.ring}</div>
          </div>
          <span class="sd-badge" style="color:${esc(oColor)};border-color:${esc(oColor)};">
            ${esc(ownerName(loc.owner, pf.name))}
          </span>
        </div>
        <div class="sd-row" style="margin-top:6px;">
          ${loc.owner === 'player' ? `<span class="sd-badge" style="gap:4px;">${getColonyFocusIconSvg(loc.focus, 12)}<span>${esc(COLONY_FOCUSES[loc.focus].short)} Lv${loc.colonyTier}</span></span>` : ''}
          ${loc.owner === 'player' ? `<span class="sd-badge ${stockUsed >= stockCap ? 'terra' : ''}">Vault ${stockUsed}/${stockCap}</span>` : ''}
          <span class="sd-badge ${loc.hasRelay ? 'ice' : ''}">${loc.hasRelay ? 'Relay Active' : 'No Relay'}</span>
          <span class="sd-badge">Dist ${Math.round(dist)}</span>
        </div>
        ${producingHtml}
        ${depositHtml}
        ${storageHtml}
      `;
    } else {
      bodyHtml = `
        <div class="sd-between">
          <div>
            <div class="sd-title">${esc(loc.name)}</div>
            <div class="sd-sub">${loc.isBlackMarket ? 'Black Market Contraband Hub' : 'Trade Space Station (Sell Cargo & QRL → CR)'} · Ring ${loc.ring}</div>
          </div>
          <span class="sd-badge ${loc.isBlackMarket ? 'terra' : 'amber'}">${loc.isBlackMarket ? 'Black Market' : 'Trade Hub'}</span>
        </div>
        <div class="sd-row" style="margin-top:6px;">
          <span class="sd-badge ${loc.hasRelay ? 'ice' : ''}">${loc.hasRelay ? 'Relay Active' : 'No Relay'}</span>
          <span class="sd-badge">Dist ${Math.round(dist)}</span>
        </div>
      `;
    }

    el.innerHTML = `
      <div class="sd-card">
        ${bodyHtml}
        <div class="sd-row" style="margin-top:10px;">
          ${
            loc.hasRelay && relayTech
              ? `<button type="button" class="sd-btn primary sm" id="map-btn-warp" ${canWarp ? '' : 'disabled'}>
                  Relay Warp (${RELAY_WARP_FUEL_COST} Fuel)
                </button>`
              : ''
          }
          ${
            inOrbit
              ? `<button type="button" class="sd-btn sage sm" id="map-btn-dock">Dock</button>`
              : ''
          }
          <button type="button" class="sd-btn sm" id="map-btn-track">
            ${isPinned ? 'Clear Waypoint' : 'Track Waypoint'}
          </button>
        </div>
      </div>
    `;

    el.querySelector('#map-btn-warp')?.addEventListener('click', () => {
      this.transport.sendCommand({
        type: 'relay_warp',
        playerId: state.localPlayerId,
        targetLocationId: loc.id,
      });
      this.callbacks.onClose?.();
    });

    el.querySelector('#map-btn-dock')?.addEventListener('click', () => {
      this.callbacks.onDock?.(loc.id);
    });

    el.querySelector('#map-btn-track')?.addEventListener('click', () => {
      const next = isPinned ? null : loc.id;
      this.callbacks.onTrackLocation?.(next);
      this.lastInspectorSig = '';
      this.renderInspector();
    });
  }

  destroy(): void {
    if (this.animFrame !== null) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
    this.shipLoadoutSheet.destroy();
    this.routesSheet.destroy();
    this.techTreeSheet.destroy();
    this.eventsSheet.destroy();
    this.container = null;
    this.tabBarEl = null;
    this.contentEl = null;
    this.canvas = null;
    this.ringStripEl = null;
    this.inspectorEl = null;
    this.lastTabSig = '';
    this.lastSystemSig = '';
    this.lastRingSig = '';
    this.confirmNewCampaign = false;
    this.lastInspectorSig = '';
    this.lastRenderMs = 0;
  }
}
