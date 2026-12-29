import {
  RELAY_BUILD_COST,
  RELAY_WARP_FUEL_COST,
  TECH_TREE,
} from '../core/constants';
import type {
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  TechBranch,
  TechNodeDef,
} from '../core/types';
import { getLocationById } from './economy';
import { revealFogAt } from './galaxyGen';
import { computeShipStats } from './lootGen';

export function hasTech(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

export function getTechProgress(state: GameState, techId: string): number {
  if (hasTech(state, techId)) {
    const node = TECH_TREE.find((t) => t.id === techId);
    return node?.costRelics ?? 0;
  }
  return Math.max(0, Math.floor(state.techProgress?.[techId] ?? 0));
}

export function isTechResearchable(state: GameState, techId: string): boolean {
  const node = TECH_TREE.find((t) => t.id === techId);
  if (!node) return false;
  if (hasTech(state, techId)) return false;
  return node.requires.every((req) => hasTech(state, req));
}

export function getAvailableTechs(state: GameState): TechNodeDef[] {
  return TECH_TREE.filter((node) => isTechResearchable(state, node.id));
}

export function getAvailableBranchTechs(
  state: GameState,
  branch: TechBranch,
): TechNodeDef[] {
  return TECH_TREE.filter(
    (node) => node.branch === branch && isTechResearchable(state, node.id),
  );
}

export function getActiveResearchPlanet(state: GameState): Planet | null {
  if (state.activeResearchPlanetId) {
    const assigned = state.planets.find(
      (p) =>
        p.id === state.activeResearchPlanetId &&
        p.owner === 'player' &&
        p.focus === 'science',
    );
    if (assigned) return assigned;
  }
  return (
    state.planets.find((p) => p.owner === 'player' && p.focus === 'science') ?? null
  );
}

function resizePlayerLoadouts(state: GameState): void {
  const weaponTarget = hasTech(state, 'ship_tri_guns')
    ? 3
    : hasTech(state, 'ship_twin_guns')
      ? 2
      : 1;
  const storageTarget = hasTech(state, 'ship_storage_bay') ? 2 : 1;
  const utilityTarget = hasTech(state, 'ship_utility_bay') ? 2 : 1;

  for (const p of Object.values(state.players)) {
    while (p.loadout.weapon.length < weaponTarget) {
      p.loadout.weapon.push(null);
    }
    while (p.weaponCooldowns.length < weaponTarget) {
      p.weaponCooldowns.push(0);
    }
    while (p.loadout.storage.length < storageTarget) {
      p.loadout.storage.push(null);
    }
    while (p.loadout.utility.length < utilityTarget) {
      p.loadout.utility.push(null);
    }
  }
}

function completeTechUnlock(
  state: GameState,
  node: TechNodeDef,
  sourcePlanet: Planet | null,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (hasTech(state, node.id)) return;
  state.unlockedTechs.push(node.id);
  if (state.techProgress) {
    delete state.techProgress[node.id];
  }
  if (state.activeResearchTechId === node.id) {
    state.activeResearchTechId = null;
    state.activeResearchPlanetId = null;
  }

  if (
    node.id === 'ship_twin_guns' ||
    node.id === 'ship_tri_guns' ||
    node.id === 'ship_storage_bay' ||
    node.id === 'ship_utility_bay'
  ) {
    resizePlayerLoadouts(state);
  }

  if (node.id === 'col_defense') {
    for (const planet of state.planets) {
      if (planet.owner === 'player') {
        planet.maxDefenseHp = Math.round(planet.maxDefenseHp * 1.6);
        planet.defenseHp = Math.round(planet.defenseHp * 1.6);
      }
    }
  }

  if (node.id === 'rel_sensors') {
    for (const pl of Object.values(state.players)) {
      const stats = computeShipStats(pl, state.unlockedTechs);
      revealFogAt(state, pl.x, pl.y, stats.scanRadius);
      for (const planet of state.planets) {
        if (planet.owner === 'player') {
          revealFogAt(state, planet.x, planet.y, stats.scanRadius);
        }
      }
    }
  }

  emit({
    kind: 'colony',
    text: '',
    suppressToast: true,
    researchCompleted: {
      techId: node.id,
      name: node.name,
      description: node.description,
      branch: node.branch,
    },
    sfx: 'victory',
    worldX: sourcePlanet?.x,
    worldY: sourcePlanet?.y,
  });
}

export function advanceScienceColonyResearch(
  state: GameState,
  planet: Planet,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (planet.owner !== 'player' || planet.focus !== 'science') return false;
  if (!state.activeResearchTechId) return false;

  const node = TECH_TREE.find((t) => t.id === state.activeResearchTechId);
  if (!node || hasTech(state, node.id)) {
    state.activeResearchTechId = null;
    state.activeResearchPlanetId = null;
    return false;
  }
  if (!node.requires.every((req) => hasTech(state, req))) {
    return false;
  }

  if (!state.techProgress) state.techProgress = {};
  const current = getTechProgress(state, node.id);
  const needed = Math.max(0, node.costRelics - current);
  if (needed <= 0) {
    completeTechUnlock(state, node, planet, emit);
    return true;
  }

  const vaultRelics = planet.stockpile.relics ?? 0;
  if (vaultRelics <= 0) return false;

  const contribute = Math.min(vaultRelics, needed);
  planet.stockpile.relics = vaultRelics - contribute;
  const nextProgress = current + contribute;
  state.techProgress[node.id] = nextProgress;

  if (nextProgress >= node.costRelics) {
    completeTechUnlock(state, node, planet, emit);
  }
  return true;
}

/**
 * Schedules a single global technology to research from a Science colony.
 * Switching away from a different in-progress technology discards all Quantum Relics already applied to it.
 */
export function setScienceTarget(
  state: GameState,
  _player: PlayerShip,
  planetId: string,
  techId: string | null,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.focus !== 'science') {
    return false;
  }

  const prevTechId = state.activeResearchTechId;

  if (techId === null) {
    if (prevTechId && state.techProgress) {
      delete state.techProgress[prevTechId];
    }
    state.activeResearchTechId = null;
    state.activeResearchPlanetId = null;
    return true;
  }

  if (techId === prevTechId) {
    state.activeResearchPlanetId = planet.id;
    return true;
  }

  const node = TECH_TREE.find((t) => t.id === techId);
  if (!node || !isTechResearchable(state, techId)) return false;

  // Switching research loses all Quantum Relics applied to the previous technology
  if (prevTechId && state.techProgress) {
    delete state.techProgress[prevTechId];
  }

  state.activeResearchTechId = techId;
  state.activeResearchPlanetId = planet.id;

  // Feed any stored vault relics from Science colonies immediately
  for (const sci of state.planets) {
    if (sci.owner === 'player' && sci.focus === 'science') {
      advanceScienceColonyResearch(state, sci, emit);
      if (!state.activeResearchTechId) break;
    }
  }
  return true;
}

export function fundScienceResearch(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  amount: number | undefined,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): number {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.focus !== 'science') {
    return 0;
  }
  if (!state.activeResearchTechId) return 0;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return 0;

  const node = TECH_TREE.find((t) => t.id === state.activeResearchTechId);
  if (!node || !isTechResearchable(state, node.id)) {
    return 0;
  }

  if (!state.techProgress) state.techProgress = {};
  const current = getTechProgress(state, node.id);
  const remaining = Math.max(0, node.costRelics - current);
  if (remaining <= 0) {
    completeTechUnlock(state, node, planet, emit);
    return 0;
  }

  const vaultAvail = planet.stockpile.relics ?? 0;
  const cargoAvail = player.cargo.relics ?? 0;
  const totalAvail = vaultAvail + cargoAvail;
  if (totalAvail <= 0) return 0;

  const requested = amount !== undefined ? Math.max(1, Math.floor(amount)) : remaining;
  const spend = Math.min(remaining, requested, totalAvail);
  if (spend <= 0) return 0;

  const fromVault = Math.min(vaultAvail, spend);
  const fromCargo = spend - fromVault;
  planet.stockpile.relics = vaultAvail - fromVault;
  player.cargo.relics = cargoAvail - fromCargo;

  const nextProgress = current + spend;
  state.techProgress[node.id] = nextProgress;
  if (!state.activeResearchPlanetId) {
    state.activeResearchPlanetId = planet.id;
  }

  if (nextProgress >= node.costRelics) {
    completeTechUnlock(state, node, planet, emit);
  } else {
    emit({
      kind: 'colony',
      text: '',
      suppressToast: true,
      sfx: 'trade',
      worldX: planet.x,
      worldY: planet.y,
    });
  }
  return spend;
}

export function buildRelayBeacon(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!hasTech(state, 'rel_network')) return false;
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.hasRelay) return false;
  if (player.credits < RELAY_BUILD_COST) return false;

  player.credits -= RELAY_BUILD_COST;
  planet.hasRelay = true;
  emit({
    kind: 'warp',
    text: `Subspace Relay Beacon online at ${planet.name}.`,
    sfx: 'probe',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function relayWarp(
  state: GameState,
  player: PlayerShip,
  targetLocationId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!player.alive) return false;
  if (!hasTech(state, 'rel_network')) return false;

  const target = getLocationById(state, targetLocationId);
  if (!target || !target.hasRelay) return false;
  if (player.fuel < RELAY_WARP_FUEL_COST) return false;

  player.fuel -= RELAY_WARP_FUEL_COST;
  player.x = target.x + target.orbitRadius * 0.85;
  player.y = target.y;
  player.vx = 0;
  player.vy = 0;
  player.extractingPlanetId = null;
  player.extractAccumulator = 0;
  player.depositingPlanetId = null;
  player.depositAccumulator = 0;
  player.sellingStationId = null;
  player.sellAccumulator = 0;

  const stats = computeShipStats(player, state.unlockedTechs);
  revealFogAt(state, player.x, player.y, stats.scanRadius);

  emit({
    kind: 'warp',
    text: `Relayed to ${target.name} (-${RELAY_WARP_FUEL_COST} Fuel).`,
    sfx: 'warp',
    worldX: player.x,
    worldY: player.y,
  });
  return true;
}
