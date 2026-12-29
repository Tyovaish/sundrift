import { createPlayerFaction, STATE_VERSION } from './constants';
import type { GameState } from './types';

const SAVE_KEY = 'sundrift_save_v4';

export function saveGameState(state: GameState): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function migrateGameState(raw: GameState): GameState | null {
  if (!raw || !raw.players || !raw.planets) return null;
  if (raw.version !== STATE_VERSION) return null;

  const legacyRaw = raw as unknown as Record<string, unknown>;
  const state: GameState = {
    ...raw,
    version: STATE_VERSION,
    playerFaction:
      raw.playerFaction ?? createPlayerFaction('Solar Vanguard', 'sunburst'),
    mines: Array.isArray(raw.mines) ? raw.mines : [],
    worldEvents: Array.isArray(raw.worldEvents) ? raw.worldEvents : [],
    eventSpawnCooldown:
      typeof raw.eventSpawnCooldown === 'number' ? raw.eventSpawnCooldown : 12,
    techProgress:
      raw.techProgress && typeof raw.techProgress === 'object'
        ? { ...raw.techProgress }
        : {},
    routeRoundRobin:
      raw.routeRoundRobin && typeof raw.routeRoundRobin === 'object'
        ? { ...raw.routeRoundRobin }
        : {},
  };
  if ('quests' in legacyRaw) {
    delete (state as unknown as Record<string, unknown>).quests;
  }

  if (Array.isArray(state.routes)) {
    for (const r of state.routes) {
      const legacy = r as unknown as { kind?: unknown };
      if ('kind' in legacy) {
        delete legacy.kind;
      }
    }
  }

  for (const player of Object.values(state.players)) {
    if (!Array.isArray(player.lastDeathLostEquipment)) {
      player.lastDeathLostEquipment = [];
    }
    if (typeof player.deathModalPending !== 'boolean') {
      player.deathModalPending = false;
    }
    if (player.depositingPlanetId === undefined) {
      player.depositingPlanetId = null;
    }
    if (typeof player.depositAccumulator !== 'number') {
      player.depositAccumulator = 0;
    }
    if (player.sellingStationId === undefined) {
      player.sellingStationId = null;
    }
    if (typeof player.sellAccumulator !== 'number') {
      player.sellAccumulator = 0;
    }
  }

  for (const planet of state.planets) {
    if (typeof planet.defenseLevel !== 'number') {
      planet.defenseLevel = 0;
    }
    if (typeof planet.mineReplenishTimer !== 'number') {
      planet.mineReplenishTimer = 0;
    }
    if (typeof planet.defenseShipRespawnTimer !== 'number') {
      planet.defenseShipRespawnTimer = 0;
    }
    if (typeof planet.refiningCycleCount !== 'number') {
      planet.refiningCycleCount = 0;
    }
    if (planet.scienceBranch === undefined) {
      planet.scienceBranch = null;
    }
    if (planet.scienceTargetTechId === undefined) {
      planet.scienceTargetTechId = null;
    }
    if (!Array.isArray(planet.harvestResources)) {
      const legacy = (planet as unknown as { harvestResource?: string }).harvestResource;
      planet.harvestResources =
        legacy === 'silica' || legacy === 'helium' || legacy === 'aether' || legacy === 'biospice'
          ? [legacy]
          : [];
    }
  }

  for (const enemy of state.enemies) {
    if (!enemy.enemyClass) enemy.enemyClass = 'standard';
    if (!enemy.weaponArchetype) {
      enemy.weaponArchetype = enemy.kind === 'bounty' ? 'rail' : 'pulse';
    }
    if (typeof enemy.visionRadius !== 'number') {
      enemy.visionRadius =
        enemy.kind === 'bounty'
          ? 380
          : enemy.kind === 'mercenary'
            ? 350
            : enemy.kind === 'smuggler'
              ? 260
              : 310;
    }
    if (!enemy.aiState) {
      enemy.aiState = enemy.provoked ? 'chasing' : 'patrol';
    }
    if (typeof enemy.loseInterestTimer !== 'number') enemy.loseInterestTimer = 0;
    if (typeof enemy.disengageCooldown !== 'number') enemy.disengageCooldown = 0;
    if (!Array.isArray(enemy.stolenCargo)) enemy.stolenCargo = [];
  }

  return state;
}

export function loadGameState(): GameState | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GameState;
    return migrateGameState(parsed);
  } catch {
    return null;
  }
}

export function clearGameState(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(SAVE_KEY);
  } catch {
    // ignore storage quota / private mode issues
  }
}

export function hasSavedGame(): boolean {
  return loadGameState() !== null;
}
