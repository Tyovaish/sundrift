import './styles/main.css';

import { LoFiAudio } from './audio/LoFiAudio';
import { createPlayerFaction } from './core/constants';
import { clearGameState, hasSavedGame, loadGameState, saveGameState } from './core/storage';
import type { GameEvent, GameState, PlayerFaction } from './core/types';
import { InputController } from './input/InputController';
import { LocalTransport } from './net/LocalTransport';
import { SceneRenderer } from './render/SceneRenderer';
import { getLocationById } from './sim/economy';
import { createInitialGameState } from './sim/galaxyGen';
import { getRouteCourierPos } from './sim/routes';
import { HudView, type SheetId } from './ui/HudView';
import { PlanetDockSheet } from './ui/PlanetDockSheet';
import { StarMapSheet, type MapTab } from './ui/StarMapSheet';
import { SystemSheet } from './ui/SystemSheet';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const SHEET_TITLES: Record<SheetId, string> = {
  map: 'Command Hub',
  dock: 'Port & Colony Control',
  system: 'System',
};

function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 0.0001) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const projX = ax + abx * t;
  const projY = ay + aby * t;
  return Math.hypot(px - projX, py - projY);
}

class SundriftApp {
  private renderer: SceneRenderer;
  private audio = new LoFiAudio();
  private input: InputController;

  private transport: LocalTransport;
  private hud!: HudView;
  private starMapSheet!: StarMapSheet;
  private planetDockSheet!: PlanetDockSheet;
  private systemSheet!: SystemSheet;

  private activeSheet: SheetId | null = null;
  private dockLocationId: string | null = null;
  private focusEnemyId: string | null = null;
  private modalOpen = true;
  private deathModalShown = false;
  private victoryModalShown = false;
  private deferredPwaPrompt: BeforeInstallPromptEvent | null = null;

  private rafId = 0;
  private lastFrameTime = 0;
  private autosaveTimer = 0;
  private unsubscribeTransport: (() => void) | null = null;

  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly worldHudLayer = document.getElementById('world-hud-layer');
  private readonly thumbActions = document.getElementById('thumb-actions')!;
  private readonly bottomNav = document.getElementById('bottom-nav')!;
  private readonly btnNavHub = document.getElementById('btn-nav-hub') as HTMLButtonElement;
  private readonly btnShipQuick = document.getElementById('btn-ship-quick') as HTMLButtonElement;
  private readonly sheetBackdrop = document.getElementById('sheet-backdrop')!;
  private readonly sheetTitle = document.getElementById('sheet-title')!;
  private readonly sheetBody = document.getElementById('sheet-body')!;
  private readonly btnSheetClose = document.getElementById('btn-sheet-close')!;

  constructor() {
    const canvasHost = document.getElementById('game-canvas-host')!;
    const joystickRing = document.getElementById('joystick-ring')!;
    const joystickKnob = document.getElementById('joystick-knob')!;

    this.renderer = new SceneRenderer(canvasHost);

    // Initialize an idle background galaxy so the start screen floats over live warm dusk space
    const previewState = createInitialGameState(
      createPlayerFaction('Solar Vanguard', 'sunburst'),
      4219,
    );
    previewState.paused = true;
    this.transport = new LocalTransport(previewState);

    this.input = new InputController(canvasHost, joystickRing, joystickKnob, {
      onFirstInteraction: () => {
        this.audio.unlock();
      },
      onTapWorld: (clientX, clientY) => {
        if (this.modalOpen || this.activeSheet) return;
        this.handleWorldTap(clientX, clientY);
      },
      onShortcut: (action) => {
        if (this.modalOpen) return;
        if (action === 'escape') {
          if (this.activeSheet) {
            this.closeSheet();
          } else {
            this.openSheet('system');
          }
          return;
        }
        if (action === 'probe') {
          const orbit = this.hud.getNearestOrbitLocation(this.transport.getState());
          if (orbit && orbit.kind === 'planet') {
            this.transport.sendCommand({
              type: 'launch_probe',
              playerId: this.transport.localPlayerId,
              planetId: orbit.id,
            });
          }
          return;
        }
        if (action === 'extract') {
          const orbit = this.hud.getNearestOrbitLocation(this.transport.getState());
          if (orbit && orbit.kind === 'planet' && orbit.planet?.owner === 'player') {
            this.transport.sendCommand({
              type: 'toggle_extraction',
              playerId: this.transport.localPlayerId,
              planetId: orbit.id,
            });
          } else {
            const salvageEventId = this.hud.getActiveSalvageEventId();
            if (salvageEventId) {
              this.transport.sendCommand({
                type: 'start_salvage',
                playerId: this.transport.localPlayerId,
                eventId: salvageEventId,
              });
              return;
            }
            const escortEventId = this.hud.getActiveEscortEventId();
            if (escortEventId) {
              this.transport.sendCommand({
                type: 'start_escort',
                playerId: this.transport.localPlayerId,
                eventId: escortEventId,
              });
            }
          }
          return;
        }
        if (action === 'deposit') {
          const orbit = this.hud.getNearestOrbitLocation(this.transport.getState());
          if (orbit && orbit.inDockRange) {
            if (orbit.kind === 'planet' && orbit.planet?.owner === 'player') {
              this.transport.sendCommand({
                type: 'toggle_deposit',
                playerId: this.transport.localPlayerId,
                planetId: orbit.id,
              });
            } else if (orbit.kind === 'station') {
              this.transport.sendCommand({
                type: 'toggle_station_sell',
                playerId: this.transport.localPlayerId,
                stationId: orbit.id,
              });
            }
          }
          return;
        }
        if (action === 'dock') {
          const orbit = this.hud.getNearestOrbitLocation(this.transport.getState());
          if (orbit) {
            this.openSheet('dock', orbit.id);
          } else {
            const salvageEventId = this.hud.getActiveSalvageEventId();
            if (salvageEventId) {
              this.transport.sendCommand({
                type: 'start_salvage',
                playerId: this.transport.localPlayerId,
                eventId: salvageEventId,
              });
              return;
            }
            const escortEventId = this.hud.getActiveEscortEventId();
            if (escortEventId) {
              this.transport.sendCommand({
                type: 'start_escort',
                playerId: this.transport.localPlayerId,
                eventId: escortEventId,
              });
            }
          }
          return;
        }
        if (
          action === 'map' ||
          action === 'ship' ||
          action === 'routes' ||
          action === 'tech'
        ) {
          const targetTab: MapTab = action === 'map' ? 'starmap' : action;
          if (
            this.activeSheet === 'map' &&
            this.starMapSheet.getActiveTab() === targetTab
          ) {
            this.closeSheet();
          } else {
            this.openSheet('map', targetTab);
          }
          return;
        }
      },
    });

    this.bindTransportAndViews(this.transport);
    this.bindChromeEvents();
    this.setupPwaSupport();
    this.showStartScreen();

    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private toggleAudio(): boolean {
    this.audio.unlock();
    const muted = this.audio.toggleMute();
    const enabled = !muted;
    return enabled;
  }

  private saveCurrentCampaign(): void {
    const state = this.transport.getState();
    saveGameState(state);
    this.hud.showToast({
      id: `save-${Date.now()}`,
      time: state.elapsed,
      kind: 'info',
      text: 'Campaign saved locally.',
    });
  }

  private bindTransportAndViews(transport: LocalTransport): void {
    this.unsubscribeTransport?.();
    this.hud?.destroy();
    this.transport = transport;

    this.hud = new HudView(this.transport, {
      onOpenSheet: (sheet, target) => this.openSheet(sheet, target),
      onToggleAudio: () => this.toggleAudio(),
      onOpenMenu: () => this.openSheet('system'),
      worldToScreen: (wx, wy) => this.renderer.worldToScreen(wx, wy),
    });

    this.starMapSheet = new StarMapSheet(this.transport, {
      onClose: () => this.closeSheet(),
      onDock: (locationId) => this.openSheet('dock', locationId),
      onTrackLocation: (locationId) => this.hud.setTrackedLocationId(locationId),
      getTrackedLocationId: () => this.hud.getTrackedLocationId(),
      getPinnedDirective: () => this.hud.getPinnedDirective(),
      onPinDirective: (dir) => this.hud.pinDirective(dir),
      onUntrackDirective: () => this.hud.untrackDirective(),
      getUnseenShipItemCount: () => this.hud.getUnseenInventoryCount(this.transport.getState()),
      onViewShip: () => this.hud.markShipInventoryViewed(this.transport.getState()),
    });
    this.planetDockSheet = new PlanetDockSheet(this.transport);
    this.systemSheet = new SystemSheet(this.audio, {
      onClose: () => this.closeSheet(),
      onSaveCampaign: () => this.saveCurrentCampaign(),
      onNewCampaign: () => this.showStartScreen(),
      onToggleAudio: () => this.toggleAudio(),
      canInstallPwa: () => this.deferredPwaPrompt !== null,
      onInstallPwa: () => {
        void this.triggerPwaInstall();
      },
      modeLabel:
        this.transport.mode === 'local' ? 'Local Sector' : 'Multiplayer Sector',
    });

    this.unsubscribeTransport = this.transport.subscribe((state, events) => {
      this.handleSimEvents(events);
      if (this.activeSheet) {
        this.renderActiveSheet(state);
      }
    });
  }

  private bindChromeEvents(): void {
    this.btnSheetClose.addEventListener('click', () => this.closeSheet());
    this.sheetBackdrop.addEventListener('click', (ev) => {
      if (ev.target === this.sheetBackdrop) {
        this.closeSheet();
      }
    });

    this.btnNavHub.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.audio.unlock();
      if (this.activeSheet === 'map') {
        this.closeSheet();
      } else {
        this.openSheet('map');
      }
    });

    this.btnShipQuick?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.audio.unlock();
      if (
        this.activeSheet === 'map' &&
        this.starMapSheet.getActiveTab() === 'ship'
      ) {
        this.closeSheet();
      } else {
        this.openSheet('map', 'ship');
      }
    });

    window.addEventListener('resize', () => this.renderer.resize());
    window.addEventListener('beforeunload', () => {
      if (!this.modalOpen) {
        saveGameState(this.transport.getState());
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && !this.modalOpen) {
        saveGameState(this.transport.getState());
      }
    });
  }

  private setupPwaSupport(): void {
    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      this.deferredPwaPrompt = ev as BeforeInstallPromptEvent;
      if (this.modalOpen && !this.hudTop.classList.contains('hidden')) return;
      if (this.modalOpen) {
        this.showStartScreen();
      }
    });

    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          // ignore SW registration failure in restricted environments
        });
      });
    }
  }

  private async triggerPwaInstall(): Promise<void> {
    if (!this.deferredPwaPrompt) return;
    await this.deferredPwaPrompt.prompt();
    await this.deferredPwaPrompt.userChoice;
    this.deferredPwaPrompt = null;
    if (this.activeSheet === 'map') {
      this.renderActiveSheet(this.transport.getState());
    }
  }

  private setGameplayChromeVisible(visible: boolean): void {
    this.hudTop.classList.toggle('hidden', !visible);
    this.worldHudLayer?.classList.toggle('hidden', !visible);
    this.thumbActions.classList.toggle('hidden', !visible);
    this.bottomNav.classList.toggle('hidden', !visible);
  }

  private showStartScreen(): void {
    this.closeSheet();
    this.modalOpen = true;
    this.setGameplayChromeVisible(false);
    this.transport.setPaused(true);

    this.hud.showStartScreen(hasSavedGame(), {
      onNewGame: (playerFaction: PlayerFaction) => this.startNewCampaign(playerFaction),
      onContinue: () => this.continueSavedCampaign(),
      canInstallPwa: this.deferredPwaPrompt !== null,
      onInstallPwa: () => {
        void this.triggerPwaInstall();
      },
    });
  }

  private startNewCampaign(playerFaction: PlayerFaction): void {
    this.audio.unlock();
    clearGameState();
    const seed = Math.floor(Date.now() % 1_000_000) || 1337;
    const state = createInitialGameState(playerFaction, seed);
    state.paused = false;

    this.deathModalShown = false;
    this.victoryModalShown = false;
    this.focusEnemyId = null;

    this.bindTransportAndViews(new LocalTransport(state));
    this.hud.hideModal();
    this.modalOpen = false;
    this.setGameplayChromeVisible(true);
    saveGameState(state);
    this.hud.update(state);
  }

  private continueSavedCampaign(): void {
    this.audio.unlock();
    const saved = loadGameState();
    if (!saved) {
      this.startNewCampaign(createPlayerFaction('Solar Vanguard', 'sunburst'));
      return;
    }
    saved.paused = false;
    this.deathModalShown = false;
    this.victoryModalShown = saved.victoryDismissed;
    this.focusEnemyId = null;

    this.bindTransportAndViews(new LocalTransport(saved));
    this.hud.hideModal();
    this.modalOpen = false;
    this.setGameplayChromeVisible(true);
    this.hud.update(saved);
  }

  private openSheet(sheet: SheetId, target?: string): void {
    if (this.modalOpen) return;

    this.destroyActiveSheet();
    this.activeSheet = sheet;
    if (sheet === 'dock') {
      this.dockLocationId =
        target ??
        this.hud.getNearestOrbitLocation(this.transport.getState())?.id ??
        null;
      if (!this.dockLocationId) {
        this.activeSheet = null;
        return;
      }
    } else if (sheet === 'map') {
      if (
        target === 'starmap' ||
        target === 'ship' ||
        target === 'routes' ||
        target === 'tech'
      ) {
        this.starMapSheet.setActiveTab(target);
      }
    }

    this.sheetTitle.textContent = SHEET_TITLES[sheet];
    this.sheetBackdrop.classList.remove('hidden');
    this.transport.setPaused(true);
    this.input.reset();
    this.updateNavActiveTab();
    this.renderActiveSheet(this.transport.getState());
  }

  private closeSheet(): void {
    if (!this.activeSheet) return;
    this.destroyActiveSheet();
    this.activeSheet = null;
    this.sheetBackdrop.classList.add('hidden');
    this.sheetBody.innerHTML = '';
    this.updateNavActiveTab();
    if (!this.modalOpen) {
      this.transport.setPaused(false);
    }
  }

  private destroyActiveSheet(): void {
    switch (this.activeSheet) {
      case 'map':
        this.starMapSheet.destroy();
        break;
      case 'dock':
        this.planetDockSheet.destroy();
        break;
      case 'system':
        this.systemSheet.destroy();
        break;
      default:
        break;
    }
  }

  private updateNavActiveTab(): void {
    const hubOpen = this.activeSheet === 'map';
    const shipOpen = hubOpen && this.starMapSheet.getActiveTab() === 'ship';
    this.btnNavHub.classList.toggle('active', hubOpen && !shipOpen);
    this.btnNavHub.setAttribute('aria-expanded', hubOpen ? 'true' : 'false');
    this.btnShipQuick?.classList.toggle('active', shipOpen);
    this.btnShipQuick?.setAttribute('aria-expanded', shipOpen ? 'true' : 'false');
  }

  private renderActiveSheet(state: GameState): void {
    switch (this.activeSheet) {
      case 'map':
        this.starMapSheet.render(this.sheetBody, state);
        break;
      case 'dock':
        if (this.dockLocationId) {
          this.planetDockSheet.render(this.sheetBody, state, this.dockLocationId);
        }
        break;
      case 'system':
        this.systemSheet.render(this.sheetBody, state);
        break;
      default:
        break;
    }
  }

  private handleWorldTap(clientX: number, clientY: number): void {
    const worldPos = this.renderer.screenToWorld(clientX, clientY);
    const state = this.transport.getState();

    // 1. Tap any non-allied ship within 68 world units
    let pickedShip: (typeof state.enemies)[number] | null = null;
    let bestShipDist = 68;
    for (const ship of state.enemies) {
      if (ship.kind === 'defense_ship' || ship.kind === 'escort_npc') continue;
      const d = Math.hypot(ship.x - worldPos.x, ship.y - worldPos.y);
      if (d < bestShipDist) {
        bestShipDist = d;
        pickedShip = ship;
      }
    }

    if (pickedShip) {
      if (pickedShip.disposition !== 'hostile') {
        this.transport.sendCommand({
          type: 'attack_ship',
          playerId: this.transport.localPlayerId,
          shipId: pickedShip.id,
        });
      }
      this.focusEnemyId = pickedShip.id;
      this.renderer.spawnSonarRing(pickedShip.x, pickedShip.y, 46, 0xd46b54);
      return;
    }

    // 2. Otherwise check active non-disrupted routes
    let pickedRouteId: string | null = null;
    let bestScore = Infinity;
    for (const route of state.routes) {
      if (!route.active || route.disrupted) continue;
      const courierPos = getRouteCourierPos(state, route);
      const courierDist = courierPos
        ? Math.hypot(courierPos.x - worldPos.x, courierPos.y - worldPos.y)
        : Infinity;

      const fromLoc = getLocationById(state, route.fromPlanetId);
      const toLoc = getLocationById(state, route.toPlanetId);
      const segDist =
        fromLoc && toLoc
          ? distPointToSegment(
              worldPos.x,
              worldPos.y,
              fromLoc.x,
              fromLoc.y,
              toLoc.x,
              toLoc.y,
            )
          : Infinity;

      if (courierDist <= 58 || segDist <= 26) {
        const score = courierDist <= 58 ? courierDist : 58 + segDist;
        if (score < bestScore) {
          bestScore = score;
          pickedRouteId = route.id;
        }
      }
    }

    if (pickedRouteId) {
      this.transport.sendCommand({
        type: 'attack_route',
        playerId: this.transport.localPlayerId,
        routeId: pickedRouteId,
      });
      const updated = this.transport.getState();
      const syncedFocus =
        updated.players[this.transport.localPlayerId]?.input.focusEnemyId ?? null;
      this.focusEnemyId = syncedFocus;
      const targetEnemy = syncedFocus
        ? updated.enemies.find((e) => e.id === syncedFocus)
        : undefined;
      if (targetEnemy) {
        this.renderer.spawnSonarRing(targetEnemy.x, targetEnemy.y, 46, 0xd46b54);
      } else {
        this.renderer.spawnSonarRing(worldPos.x, worldPos.y, 46, 0xd46b54);
      }
      return;
    }

    this.focusEnemyId = null;
  }

  private handleSimEvents(events: GameEvent[]): void {
    const state = this.transport.getState();
    const player = state.players[this.transport.localPlayerId];
    for (const ev of events) {
      if (ev.sfx) {
        this.audio.playSfx(ev.sfx);
      }
      if (ev.worldX !== undefined && ev.worldY !== undefined) {
        if (ev.sfx === 'explode') {
          this.renderer.spawnBurst(ev.worldX, ev.worldY, 0xd46b54, 18);
          this.renderer.triggerHitShake(8);
        } else if (ev.sfx === 'hit') {
          this.renderer.spawnBurst(ev.worldX, ev.worldY, 0xe8a863, 7);
          this.renderer.triggerHitShake(4);
        } else if (ev.sfx === 'probe') {
          this.renderer.spawnSonarRing(ev.worldX, ev.worldY, 150, 0x7ea88e);
        } else if (ev.sfx === 'extract') {
          this.renderer.spawnSonarRing(ev.worldX, ev.worldY, 120, 0xe8a863);
        } else if (ev.sfx === 'warp') {
          this.renderer.spawnSonarRing(ev.worldX, ev.worldY, 130, 0xe8a863);
        } else if (ev.sfx === 'loot') {
          this.renderer.spawnBurst(ev.worldX, ev.worldY, 0xf2e7d3, 10);
        }
      }
      if (ev.lootPopup) {
        const wx = ev.worldX ?? player?.x ?? 0;
        const wy = ev.worldY ?? player?.y ?? 0;
        const screen = this.renderer.worldToScreen(wx, wy);
        this.hud.showLootPopup(ev.lootPopup, screen.x, screen.y);
      }
      if (ev.researchCompleted) {
        this.hud.showResearchBanner(ev.researchCompleted);
      }
      if (ev.text && !ev.suppressToast && ev.kind !== 'combat') {
        this.hud.showToast(ev);
      }
    }
  }

  private checkModalTriggers(state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    if (
      (player.deathModalPending || player.lastDeathLostCargo) &&
      !this.deathModalShown &&
      !this.modalOpen
    ) {
      this.deathModalShown = true;
      this.closeSheet();
      this.modalOpen = true;
      this.transport.setPaused(true);
      this.input.reset();
      this.hud.showDeathModal(
        player.lastDeathLostCargo,
        player.lastDeathLostEquipment ?? [],
        () => {
          this.modalOpen = false;
          this.deathModalShown = false;
          this.transport.setPaused(false);
        },
      );
      return;
    }

    if (
      state.victoryAchieved &&
      !state.victoryDismissed &&
      !this.victoryModalShown &&
      !this.modalOpen
    ) {
      this.victoryModalShown = true;
      this.closeSheet();
      this.modalOpen = true;
      this.transport.setPaused(true);
      this.input.reset();
      const activeRoutes = state.routes.filter((r) => r.ownerId === player.id).length;
      this.hud.showVictoryModal(
        player,
        state.playerFaction,
        state.elapsed,
        activeRoutes,
        () => {
          this.modalOpen = false;
          this.transport.setPaused(false);
        },
        () => {
          this.showStartScreen();
        },
      );
    }
  }

  private loop = (now: number): void => {
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = now;

    const state = this.transport.getState();

    if (this.focusEnemyId && !state.enemies.some((e) => e.id === this.focusEnemyId)) {
      this.focusEnemyId = null;
    }

    if (!this.modalOpen && !this.activeSheet) {
      const shipInput = this.input.getInput(this.focusEnemyId);
      this.transport.sendCommand({
        type: 'set_input',
        playerId: this.transport.localPlayerId,
        input: shipInput,
      });
      this.transport.step(dt);

      this.autosaveTimer += dt;
      if (this.autosaveTimer >= 10) {
        this.autosaveTimer = 0;
        saveGameState(this.transport.getState());
      }
    }

    const updated = this.transport.getState();
    this.renderer.render(updated, dt);

    if (!this.modalOpen) {
      this.hud.update(updated);
      this.checkModalTriggers(updated);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.unsubscribeTransport?.();
    this.input.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}

declare global {
  interface Window {
    __SUNDRIFT__?: SundriftApp;
  }
}

window.__SUNDRIFT__ = new SundriftApp();
