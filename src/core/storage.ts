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
  const unlocked = Array.isArray(raw.unlockedTechs) ? [...raw.unlockedTechs] : [];
  if (unlocked.includes('ship_hull_frame')) {
    const idx = unlocked.indexOf('ship_hull_frame');
    unlocked.splice(idx, 1);
    for (const replacement of ['ship_storage_bay', 'ship_utility_bay', 'energy_core_2']) {
      if (!unlocked.includes(replacement)) unlocked.push(replacement);
    }
  }

  let activeResearchTechId: string | null =
    typeof raw.activeResearchTechId === 'string' ? raw.activeResearchTechId : null;
  let activeResearchPlanetId: string | null =
    typeof raw.activeResearchPlanetId === 'string' ? raw.activeResearchPlanetId : null;

  const state: GameState = {
    ...raw,
    version: STATE_VERSION,
    playerFaction:
      raw.playerFaction ?? createPlayerFaction('Solar Vanguard', 'sunburst'),
    mines: Array.isArray(raw.mines) ? raw.mines : [],
    worldEvents: Array.isArray(raw.worldEvents) ? raw.worldEvents : [],
    eventSpawnCooldown:
      typeof raw.eventSpawnCooldown === 'number' ? raw.eventSpawnCooldown : 90,
    unlockedTechs: unlocked,
    techProgress:
      raw.techProgress && typeof raw.techProgress === 'object'
        ? { ...raw.techProgress }
        : {},
    activeResearchTechId,
    activeResearchPlanetId,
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

  for (const ev of state.worldEvents) {
    if (!ev.difficulty) {
      ev.difficulty = ev.ring >= 3 ? 'high' : ev.ring === 2 ? 'medium' : 'low';
    }
    if (ev.kind === 'debris_field' && typeof ev.salvageStarted !== 'boolean') {
      ev.salvageStarted = false;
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
    if (typeof player.ringHazardExposure !== 'number') {
      player.ringHazardExposure = 0;
    }
    if (typeof player.boostCooldown !== 'number') {
      player.boostCooldown = 0;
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
    const legacyPlanet = planet as unknown as {
      scienceBranch?: unknown;
      scienceTargetTechId?: string | null;
      harvestResource?: string;
    };
    if (!activeResearchTechId && typeof legacyPlanet.scienceTargetTechId === 'string') {
      activeResearchTechId = legacyPlanet.scienceTargetTechId;
      activeResearchPlanetId = planet.id;
    }
    if ('scienceBranch' in legacyPlanet) delete legacyPlanet.scienceBranch;
    if ('scienceTargetTechId' in legacyPlanet) delete legacyPlanet.scienceTargetTechId;

    if (!Array.isArray(planet.harvestResources)) {
      const legacy = legacyPlanet.harvestResource;
      planet.harvestResources =
        legacy === 'silica' || legacy === 'helium' || legacy === 'aether' || legacy === 'biospice'
          ? [legacy]
          : [];
    }
    if (!planet.harvestAccumulators || typeof planet.harvestAccumulators !== 'object') {
      planet.harvestAccumulators = {};
    }

    if (planet.deposits) {
      for (const resKey of ['silica', 'helium', 'aether', 'biospice'] as const) {
        const dep = planet.deposits[resKey] as unknown as {
          ratePerSec?: number;
          purityRating?: number;
          baseQuality?: 'low' | 'normal';
          quality?: 'low' | 'normal' | 'high';
          probability?: number;
          purity?: 'low' | 'normal' | 'high';
        };
        if (!dep) continue;
        if (typeof dep.ratePerSec !== 'number') {
          const prob = typeof dep.probability === 'number' ? dep.probability : 0.45;
          dep.ratePerSec = Number(Math.max(0.08, Math.min(0.48, prob * 0.42)).toFixed(2));
        }
        if (typeof dep.purityRating !== 'number') {
          const legacyPurity = dep.purity ?? 'normal';
          dep.purityRating =
            legacyPurity === 'high' ? 0.72 : legacyPurity === 'normal' ? 0.48 : 0.25;
        }
        if (!dep.baseQuality) {
          dep.baseQuality = dep.purity === 'high' ? 'normal' : 'low';
        }
        if (!dep.quality) {
          dep.quality =
            planet.colonyTier >= 3 && dep.purity === 'high'
              ? 'high'
              : planet.colonyTier >= 2 && dep.purity !== 'low'
                ? 'normal'
                : dep.baseQuality;
        }
        delete dep.probability;
        delete dep.purity;
      }
    }
  }

  state.activeResearchTechId = activeResearchTechId;
  state.activeResearchPlanetId = activeResearchPlanetId;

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
