import './styles/main.css';

import { LoFiAudio } from './audio/LoFiAudio';
import { clearGameState, hasSavedGame, loadGameState, saveGameState } from './core/storage';
import type { FactionId, GameEvent, GameState } from './core/types';
import { InputController } from './input/InputController';
import { LocalTransport } from './net/LocalTransport';
import { SceneRenderer } from './render/SceneRenderer';
import { createInitialGameState } from './sim/galaxyGen';
import { HudView, type SheetId } from './ui/HudView';
import { PlanetDockSheet } from './ui/PlanetDockSheet';
import { QuestsSheet } from './ui/QuestsSheet';
import { RoutesSheet } from './ui/RoutesSheet';
import { ShipLoadoutSheet } from './ui/ShipLoadoutSheet';
import { StarMapSheet } from './ui/StarMapSheet';
import { TechTreeSheet } from './ui/TechTreeSheet';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const SHEET_TITLES: Record<SheetId, string> = {
  map: 'Star Map & Relays',
  ship: 'Ship Loadout & Loot',
  routes: 'Trade & Mfg Routes',
  tech: 'Technology Trees',
  quests: 'Quests & Bounties',
  dock: 'Port & Colony Control',
};

class SundriftApp {
  private renderer: SceneRenderer;
  private audio = new LoFiAudio();
  private input: InputController;

  private transport: LocalTransport;
  private hud!: HudView;
  private starMapSheet!: StarMapSheet;
  private planetDockSheet!: PlanetDockSheet;
  private shipLoadoutSheet!: ShipLoadoutSheet;
  private routesSheet!: RoutesSheet;
  private techTreeSheet!: TechTreeSheet;
  private questsSheet!: QuestsSheet;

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
  private readonly thumbActions = document.getElementById('thumb-actions')!;
  private readonly bottomNav = document.getElementById('bottom-nav')!;
  private readonly sheetBackdrop = document.getElementById('sheet-backdrop')!;
  private readonly sheetTitle = document.getElementById('sheet-title')!;
  private readonly sheetBody = document.getElementById('sheet-body')!;
  private readonly btnSheetClose = document.getElementById('btn-sheet-close')!;

  constructor() {
    const canvasHost = document.getElementById('game-canvas-host')!;
    const joystickRing = document.getElementById('joystick-ring')!;
    const joystickKnob = document.getElementById('joystick-knob')!;
    const boostBtn = document.getElementById('btn-boost')!;

    this.renderer = new SceneRenderer(canvasHost);

    // Initialize an idle background galaxy so the start screen floats over live warm dusk space
    const previewState = createInitialGameState('solstice', 4219);
    previewState.paused = true;
    this.transport = new LocalTransport(previewState);

    this.input = new InputController(canvasHost, joystickRing, joystickKnob, boostBtn, {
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
            this.openCampaignMenu();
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
        if (action === 'dock') {
          const orbit = this.hud.getNearestOrbitLocation(this.transport.getState());
          if (orbit) {
            this.openSheet('dock', orbit.id);
          }
          return;
        }
        if (this.activeSheet === action) {
          this.closeSheet();
        } else {
          this.openSheet(action);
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

  private bindTransportAndViews(transport: LocalTransport): void {
    this.unsubscribeTransport?.();
    this.transport = transport;

    this.hud = new HudView(this.transport, {
      onOpenSheet: (sheet, locationId) => this.openSheet(sheet, locationId),
      onToggleAudio: () => {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        return !muted;
      },
      onOpenMenu: () => this.openCampaignMenu(),
    });

    this.starMapSheet = new StarMapSheet(this.transport, {
      onClose: () => this.closeSheet(),
      onDock: (locationId) => this.openSheet('dock', locationId),
      onTrackLocation: (locationId) => this.hud.setTrackedLocationId(locationId),
      getTrackedLocationId: () => this.hud.getTrackedLocationId(),
    });
    this.planetDockSheet = new PlanetDockSheet(this.transport);
    this.shipLoadoutSheet = new ShipLoadoutSheet(this.transport);
    this.routesSheet = new RoutesSheet(this.transport);
    this.techTreeSheet = new TechTreeSheet(this.transport);
    this.questsSheet = new QuestsSheet(this.transport);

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

    this.bottomNav.querySelectorAll<HTMLButtonElement>('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        this.audio.unlock();
        const sheet = tab.dataset.sheet as SheetId | undefined;
        if (!sheet) return;
        if (this.activeSheet === sheet) {
          this.closeSheet();
        } else {
          this.openSheet(sheet);
        }
      });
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
  }

  private setGameplayChromeVisible(visible: boolean): void {
    this.hudTop.classList.toggle('hidden', !visible);
    this.thumbActions.classList.toggle('hidden', !visible);
    this.bottomNav.classList.toggle('hidden', !visible);
  }

  private showStartScreen(): void {
    this.closeSheet();
    this.modalOpen = true;
    this.setGameplayChromeVisible(false);
    this.transport.setPaused(true);

    this.hud.showStartScreen(hasSavedGame(), {
      onNewGame: (faction: FactionId) => this.startNewCampaign(faction),
      onContinue: () => this.continueSavedCampaign(),
      canInstallPwa: this.deferredPwaPrompt !== null,
      onInstallPwa: () => {
        void this.triggerPwaInstall();
      },
    });
  }

  private startNewCampaign(faction: FactionId): void {
    this.audio.unlock();
    clearGameState();
    const seed = Math.floor(Date.now() % 1_000_000) || 1337;
    const state = createInitialGameState(faction, seed);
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
      this.startNewCampaign('solstice');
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

  private openCampaignMenu(): void {
    this.closeSheet();
    this.modalOpen = true;
    this.transport.setPaused(true);
    this.input.reset();

    this.hud.showCampaignMenu({
      onResume: () => {
        this.hud.hideModal();
        this.modalOpen = false;
        this.transport.setPaused(false);
      },
      onSave: () => {
        saveGameState(this.transport.getState());
        this.hud.showToast({
          id: `save-${Date.now()}`,
          time: this.transport.getState().elapsed,
          kind: 'info',
          text: 'Campaign saved locally.',
        });
      },
      onNewCampaign: () => {
        this.showStartScreen();
      },
      canInstallPwa: this.deferredPwaPrompt !== null,
      onInstallPwa: () => {
        void this.triggerPwaInstall();
      },
      modeLabel:
        this.transport.mode === 'local'
          ? 'Local Browser Simulation (Multiplayer Transport Ready)'
          : 'Connected Multiplayer Sector',
    });
  }

  private openSheet(sheet: SheetId, locationId?: string): void {
    if (this.modalOpen) return;

    this.destroyActiveSheet();
    this.activeSheet = sheet;
    if (sheet === 'dock') {
      this.dockLocationId =
        locationId ?? this.hud.getNearestOrbitLocation(this.transport.getState())?.id ?? null;
      if (!this.dockLocationId) {
        this.activeSheet = null;
        return;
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
      case 'ship':
        this.shipLoadoutSheet.destroy();
        break;
      case 'routes':
        this.routesSheet.destroy();
        break;
      case 'tech':
        this.techTreeSheet.destroy();
        break;
      case 'quests':
        this.questsSheet.destroy();
        break;
      default:
        break;
    }
  }

  private updateNavActiveTab(): void {
    this.bottomNav.querySelectorAll<HTMLButtonElement>('.nav-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.sheet === this.activeSheet);
    });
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
      case 'ship':
        this.shipLoadoutSheet.render(this.sheetBody, state);
        break;
      case 'routes':
        this.routesSheet.render(this.sheetBody, state);
        break;
      case 'tech':
        this.techTreeSheet.render(this.sheetBody, state);
        break;
      case 'quests':
        this.questsSheet.render(this.sheetBody, state);
        break;
      default:
        break;
    }
  }

  private handleWorldTap(clientX: number, clientY: number): void {
    const worldPos = this.renderer.screenToWorld(clientX, clientY);
    const state = this.transport.getState();

    // Tap enemy within 65 world units to focus-fire
    let pickedEnemyId: string | null = null;
    let bestDist = 65;
    for (const enemy of state.enemies) {
      const d = Math.hypot(enemy.x - worldPos.x, enemy.y - worldPos.y);
      if (d < bestDist) {
        bestDist = d;
        pickedEnemyId = enemy.id;
      }
    }
    this.focusEnemyId = pickedEnemyId;
    if (pickedEnemyId) {
      const target = state.enemies.find((e) => e.id === pickedEnemyId);
      if (target) {
        this.renderer.spawnSonarRing(target.x, target.y, 46, 0xd46b54);
      }
    }
  }

  private handleSimEvents(events: GameEvent[]): void {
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
        } else if (ev.sfx === 'warp') {
          this.renderer.spawnSonarRing(ev.worldX, ev.worldY, 130, 0xe8a863);
        } else if (ev.sfx === 'loot') {
          this.renderer.spawnBurst(ev.worldX, ev.worldY, 0xf2e7d3, 10);
        }
      }
      if (ev.text && ev.kind !== 'combat') {
        this.hud.showToast(ev);
      }
    }
  }

  private checkModalTriggers(state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    if (player.lastDeathLostCargo && !this.deathModalShown && !this.modalOpen) {
      this.deathModalShown = true;
      this.closeSheet();
      this.modalOpen = true;
      this.transport.setPaused(true);
      this.input.reset();
      this.hud.showDeathModal(player.lastDeathLostCargo, () => {
        this.modalOpen = false;
        this.deathModalShown = false;
        this.transport.setPaused(false);
      });
      return;
    }

    if (state.victoryAchieved && !state.victoryDismissed && !this.victoryModalShown && !this.modalOpen) {
      this.victoryModalShown = true;
      this.closeSheet();
      this.modalOpen = true;
      this.transport.setPaused(true);
      this.input.reset();
      const activeRoutes = state.routes.filter((r) => r.ownerId === player.id).length;
      this.hud.showVictoryModal(
        player,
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

    // Clear focusEnemyId if enemy died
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
