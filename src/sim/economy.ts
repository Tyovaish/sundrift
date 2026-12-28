import {
  FACTIONS,
  RESOURCE_LIST,
  RESOURCES,
} from '../core/constants';
import type {
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  ResourceId,
  Station,
} from '../core/types';
import { computeShipStats, getCargoUsed } from './lootGen';

export function getLocationById(
  state: GameState,
  locationId: string,
): Planet | Station | null {
  const planet = state.planets.find((p) => p.id === locationId);
  if (planet) return planet;
  const station = state.stations.find((s) => s.id === locationId);
  if (station) return station;
  return null;
}

function isPlanet(loc: Planet | Station): loc is Planet {
  return 'biome' in loc;
}

export function getResourcePrice(
  state: GameState,
  locationId: string,
  resourceId: ResourceId,
  action: 'buy' | 'sell',
  player: PlayerShip,
): number {
  const loc = getLocationById(state, locationId);
  const meta = RESOURCES[resourceId];
  if (!loc) return meta.basePrice;

  const stats = computeShipStats(player, state.unlockedTechs);
  const faction = FACTIONS[player.faction];

  let mult = 1.0;

  if (!isPlanet(loc)) {
    // Space Station pricing
    if (loc.isBlackMarket) {
      if (resourceId === 'contraband') {
        mult = action === 'buy' ? 0.75 : 0.68;
      } else if (resourceId === 'relics') {
        mult = action === 'buy' ? 1.15 : 1.08;
      } else if (resourceId === 'alloys') {
        mult = action === 'buy' ? 1.12 : 1.02;
      } else {
        mult = action === 'buy' ? 1.08 : 0.94;
      }
    } else {
      // Legal Free Port / Trade Spire
      if (resourceId === 'contraband') {
        const ringBonus = 1.45 + (loc.ring - 1) * 0.14;
        if (action === 'sell') {
          mult = ringBonus * faction.contrabandProfitMult * (1 + stats.contrabandBonus);
        } else {
          // Legal ports don't subsidize contraband purchases
          mult = ringBonus * 1.25;
        }
      } else if (resourceId === 'alloys' || resourceId === 'relics') {
        mult = action === 'buy' ? 1.14 : 1.08 + (loc.ring - 1) * 0.04;
      } else {
        mult = action === 'buy' ? 1.08 : 0.98 + (loc.ring - 1) * 0.03;
      }
    }
  } else {
    // Planet pricing by V2 ColonyFocus
    const ringFactor = 1 + (loc.ring - 1) * 0.05;
    switch (loc.focus) {
      case 'extraction': {
        if (meta.raw) {
          mult = action === 'buy' ? 0.72 : 0.64;
        } else if (resourceId === 'alloys') {
          mult = action === 'sell' ? 1.38 * ringFactor : 1.48 * ringFactor;
        } else if (resourceId === 'contraband') {
          const base = 1.45 + (loc.ring - 1) * 0.12;
          mult =
            action === 'sell'
              ? base * faction.contrabandProfitMult * (1 + stats.contrabandBonus)
              : base * 1.25;
        } else {
          mult = action === 'buy' ? 1.12 : 1.0;
        }
        break;
      }
      case 'refining': {
        if (meta.raw) {
          mult = action === 'sell' ? 1.4 * ringFactor : 1.5 * ringFactor;
        } else if (resourceId === 'alloys') {
          mult = action === 'buy' ? 0.78 : 0.7;
        } else if (resourceId === 'contraband') {
          const base = 1.45 + (loc.ring - 1) * 0.12;
          mult =
            action === 'sell'
              ? base * faction.contrabandProfitMult * (1 + stats.contrabandBonus)
              : base * 1.25;
        } else {
          mult = action === 'buy' ? 1.1 : 0.98;
        }
        break;
      }
      case 'science': {
        if (resourceId === 'aether') {
          mult = action === 'sell' ? 1.44 * ringFactor : 1.54 * ringFactor;
        } else if (resourceId === 'relics') {
          mult = action === 'buy' ? 0.82 : 0.74;
        } else if (resourceId === 'contraband') {
          const base = 1.42 + (loc.ring - 1) * 0.1;
          mult =
            action === 'sell'
              ? base * faction.contrabandProfitMult * (1 + stats.contrabandBonus)
              : base * 1.25;
        } else {
          mult = action === 'buy' ? 1.1 : 0.98;
        }
        break;
      }
      case 'manufacturing': {
        if (resourceId === 'alloys') {
          mult = action === 'sell' ? 1.52 * ringFactor : 1.62 * ringFactor;
        } else if (meta.raw) {
          mult = action === 'sell' ? 1.15 * ringFactor : 1.24 * ringFactor;
        } else if (resourceId === 'contraband') {
          const base = 1.45 + (loc.ring - 1) * 0.14;
          mult =
            action === 'sell'
              ? base * faction.contrabandProfitMult * (1 + stats.contrabandBonus)
              : base * 1.25;
        } else {
          mult = action === 'buy' ? 1.12 : 1.02;
        }
        break;
      }
    }

    // Friendly colony small trade margin bonus
    if (loc.owner === player.faction) {
      if (action === 'sell') {
        mult *= 1.05;
      } else {
        mult *= 0.95;
      }
    }
  }

  return Math.max(5, Math.round(meta.basePrice * mult));
}

function canDockAt(player: PlayerShip, loc: Planet | Station): boolean {
  const dx = player.x - loc.x;
  const dy = player.y - loc.y;
  const dist = Math.hypot(dx, dy);
  if (dist > loc.orbitRadius + 45) return false;
  if (isPlanet(loc)) {
    if (loc.owner !== 'neutral' && loc.owner !== player.faction && loc.defenseHp > 0) {
      return false;
    }
  }
  return true;
}

export function executeTrade(
  state: GameState,
  player: PlayerShip,
  locationId: string,
  resourceId: ResourceId,
  amount: number,
  action: 'buy' | 'sell',
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!player.alive || amount <= 0) return false;
  const qty = Math.floor(amount);
  if (qty <= 0) return false;

  const loc = getLocationById(state, locationId);
  if (!loc || !canDockAt(player, loc)) return false;

  const unitPrice = getResourcePrice(state, locationId, resourceId, action, player);
  const stats = computeShipStats(player, state.unlockedTechs);

  if (action === 'buy') {
    const cargoUsed = getCargoUsed(player.cargo);
    if (cargoUsed + qty > stats.cargoCapacity) return false;
    const totalCost = unitPrice * qty;
    if (player.credits < totalCost) return false;

    player.credits -= totalCost;
    player.cargo[resourceId] = (player.cargo[resourceId] ?? 0) + qty;
    emit({
      kind: 'info',
      text: `Bought ${qty} ${RESOURCES[resourceId].short} at ${loc.name} for ${totalCost} CR.`,
      sfx: 'trade',
      worldX: loc.x,
      worldY: loc.y,
    });
    return true;
  }

  // sell
  const held = player.cargo[resourceId] ?? 0;
  if (held < qty) return false;

  const totalEarned = unitPrice * qty;
  player.cargo[resourceId] = held - qty;
  player.credits += totalEarned;
  player.stats.creditsEarned += totalEarned;
  emit({
    kind: 'info',
    text: `Sold ${qty} ${RESOURCES[resourceId].short} at ${loc.name} for +${totalEarned} CR.`,
    sfx: 'trade',
    worldX: loc.x,
    worldY: loc.y,
  });
  return true;
}

export function sellAllCargo(
  state: GameState,
  player: PlayerShip,
  locationId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): number {
  if (!player.alive) return 0;
  const loc = getLocationById(state, locationId);
  if (!loc || !canDockAt(player, loc)) return 0;

  let totalEarned = 0;
  let totalUnits = 0;

  for (const resId of RESOURCE_LIST) {
    const qty = player.cargo[resId] ?? 0;
    if (qty <= 0) continue;
    const unitPrice = getResourcePrice(state, locationId, resId, 'sell', player);
    totalEarned += unitPrice * qty;
    totalUnits += qty;
    player.cargo[resId] = 0;
  }

  if (totalEarned > 0) {
    player.credits += totalEarned;
    player.stats.creditsEarned += totalEarned;
    emit({
      kind: 'info',
      text: `Sold ${totalUnits} cargo units at ${loc.name} for +${totalEarned} CR.`,
      sfx: 'trade',
      worldX: loc.x,
      worldY: loc.y,
    });
  }

  return totalEarned;
}

export function tickOrbitalExtraction(
  state: GameState,
  player: PlayerShip,
  dt: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!player.alive) {
    player.extractingPlanetId = null;
    player.extractAccumulator = 0;
    return;
  }

  const stats = computeShipStats(player, state.unlockedTechs);
  const cargoUsed = getCargoUsed(player.cargo);
  if (cargoUsed >= stats.cargoCapacity) {
    player.extractingPlanetId = null;
    player.extractAccumulator = 0;
    return;
  }

  // Only owned colonies with stockpile > 0 allow drive-by cargo pickup
  let targetPlanet: Planet | null = null;
  for (const p of state.planets) {
    if (p.owner !== player.faction) continue;
    const dist = Math.hypot(player.x - p.x, player.y - p.y);
    if (dist > p.orbitRadius * 1.18) continue;

    const hasStock = RESOURCE_LIST.some((r) => (p.stockpile[r] ?? 0) > 0);
    if (hasStock) {
      targetPlanet = p;
      break;
    }
  }

  if (!targetPlanet) {
    player.extractingPlanetId = null;
    player.extractAccumulator = 0;
    return;
  }

  const newlyEntered = player.extractingPlanetId !== targetPlanet.id;
  if (newlyEntered) {
    player.extractingPlanetId = targetPlanet.id;
    player.extractAccumulator = 0;
  }

  player.extractAccumulator += 3.5 * dt;

  if (player.extractAccumulator >= 1) {
    const whole = Math.floor(player.extractAccumulator);
    player.extractAccumulator -= whole;

    let toTake = Math.min(whole, stats.cargoCapacity - getCargoUsed(player.cargo));
    let transferred = 0;
    let lastRes: ResourceId | null = null;

    for (const res of RESOURCE_LIST) {
      if (toTake <= 0) break;
      const avail = targetPlanet.stockpile[res] ?? 0;
      if (avail <= 0) continue;
      const take = Math.min(avail, toTake);
      targetPlanet.stockpile[res] = avail - take;
      player.cargo[res] = (player.cargo[res] ?? 0) + take;
      transferred += take;
      toTake -= take;
      lastRes = res;
    }

    if (transferred > 0 && lastRes) {
      player.mercenaryHeat = Math.min(0.75, player.mercenaryHeat + 0.035);
      emit({
        kind: 'info',
        text:
          newlyEntered || state.tick % 24 === 0
            ? `Loaded +${transferred} ${RESOURCES[lastRes].short} from ${targetPlanet.name} stockpile.`
            : '',
        sfx: 'extract',
        worldX: targetPlanet.x,
        worldY: targetPlanet.y,
      });
    }
  }
}
