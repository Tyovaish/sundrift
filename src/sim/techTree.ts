import {
  RELAY_BUILD_COST,
  RELAY_WARP_FUEL_COST,
  TECH_TREE,
} from '../core/constants';
import type { GameEvent, GameState, PlayerShip } from '../core/types';
import { getLocationById } from './economy';
import { revealFogAt } from './galaxyGen';
import { computeShipStats } from './lootGen';

export function hasTech(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

export function canUnlockTech(
  state: GameState,
  player: PlayerShip,
  techId: string,
): { ok: boolean; reason?: string } {
  const node = TECH_TREE.find((t) => t.id === techId);
  if (!node) return { ok: false, reason: 'Unknown technology.' };
  if (hasTech(state, techId)) return { ok: false, reason: 'Already unlocked.' };

  for (const req of node.requires) {
    if (!hasTech(state, req)) {
      const reqNode = TECH_TREE.find((t) => t.id === req);
      return {
        ok: false,
        reason: `Requires ${reqNode?.name ?? req}.`,
      };
    }
  }

  if (player.researchPoints < node.costRp) {
    return { ok: false, reason: `Need ${node.costRp} RP.` };
  }
  if (player.credits < node.costCredits) {
    return { ok: false, reason: `Need ${node.costCredits} CR.` };
  }

  return { ok: true };
}

function resizePlayerLoadouts(state: GameState): void {
  const weaponTarget = hasTech(state, 'ship_tri_guns')
    ? 3
    : hasTech(state, 'ship_twin_guns')
      ? 2
      : 1;
  const hullExpanded = hasTech(state, 'ship_hull_frame') ? 2 : 1;

  for (const p of Object.values(state.players)) {
    while (p.loadout.weapon.length < weaponTarget) {
      p.loadout.weapon.push(null);
    }
    while (p.weaponCooldowns.length < weaponTarget) {
      p.weaponCooldowns.push(0);
    }
    while (p.loadout.storage.length < hullExpanded) {
      p.loadout.storage.push(null);
    }
    while (p.loadout.utility.length < hullExpanded) {
      p.loadout.utility.push(null);
    }
  }
}

export function unlockTech(
  state: GameState,
  player: PlayerShip,
  techId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const check = canUnlockTech(state, player, techId);
  if (!check.ok) return false;

  const node = TECH_TREE.find((t) => t.id === techId)!;
  player.researchPoints -= node.costRp;
  player.credits -= node.costCredits;
  state.unlockedTechs.push(techId);

  if (
    techId === 'ship_twin_guns' ||
    techId === 'ship_tri_guns' ||
    techId === 'ship_hull_frame'
  ) {
    resizePlayerLoadouts(state);
  }

  if (techId === 'col_defense') {
    for (const planet of state.planets) {
      if (planet.owner === player.faction) {
        planet.maxDefenseHp = Math.round(planet.maxDefenseHp * 1.6);
        planet.defenseHp = Math.round(planet.defenseHp * 1.6);
      }
    }
  }

  if (techId === 'rel_sensors') {
    const stats = computeShipStats(player, state.unlockedTechs);
    revealFogAt(state, player.x, player.y, stats.scanRadius);
    for (const planet of state.planets) {
      if (planet.owner === player.faction) {
        revealFogAt(state, planet.x, planet.y, stats.scanRadius);
      }
    }
  }

  emit({
    kind: 'colony',
    text: `Research complete: ${node.name}!`,
    sfx: 'probe',
  });
  return true;
}

export function buildRelayBeacon(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!hasTech(state, 'rel_network')) return false;
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== player.faction || planet.hasRelay) return false;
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
