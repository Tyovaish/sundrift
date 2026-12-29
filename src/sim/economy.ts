import {
  addCargo,
  getCargoUsed,
  getResourceCount,
  isRatedResource,
  listCargoEntries,
  QUALITY_META,
  QUALITY_RANK,
  QUANTUM_RELIC_RP_VALUE,
  RATED_RESOURCES,
  REFINING_MAX_QUALITY,
  removeCargo,
  RESOURCES,
} from '../core/constants';
import type {
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  Station,
} from '../core/types';
import { computeShipStats } from './lootGen';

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

export function isPlanetLocation(loc: Planet | Station): loc is Planet {
  return 'biome' in loc;
}

export function canBuyResourceAtPlanet(
  planet: Planet,
  resourceId: ResourceId,
  quality: ResourceQuality = 'normal',
): boolean {
  const meta = RESOURCES[resourceId];
  if (meta.contraband) return false;

  if (planet.owner === 'neutral') {
    // Neutral worlds allow buying native base resources at their designated deposit purity
    if (!meta.raw) return false;
    const deposit = planet.deposits[resourceId as RawResourceId];
    return deposit ? deposit.purity === quality : false;
  }

  if (planet.owner !== 'player') return false;

  switch (planet.focus) {
    case 'harvesting': {
      if (!meta.raw) return false;
      const deposit = planet.deposits[resourceId as RawResourceId];
      return deposit ? deposit.purity === quality : false;
    }
    case 'refining': {
      if (resourceId !== 'alloys') return false;
      const maxQ = REFINING_MAX_QUALITY[planet.colonyTier] ?? 'low';
      return QUALITY_RANK[quality] <= QUALITY_RANK[maxQ];
    }
    case 'science': {
      return resourceId === 'relics';
    }
    case 'manufacturing': {
      // Manufacturing uses Equipment Loot Boxes & Equipment Upgrades rather than buying raw commodities
      return false;
    }
  }
}

export function getResourcePrice(
  state: GameState,
  locationId: string,
  resourceId: ResourceId,
  action: 'buy' | 'sell',
  player: PlayerShip,
  quality: ResourceQuality = 'normal',
): number {
  const loc = getLocationById(state, locationId);
  const meta = RESOURCES[resourceId];
  const qMult = meta.rated ? QUALITY_META[quality].priceMult : 1.0;
  if (!loc) return Math.max(5, Math.round(meta.basePrice * qMult));

  const stats = computeShipStats(player, state.unlockedTechs);
  let mult = 1.0;

  if (!isPlanetLocation(loc)) {
    // Space Station pricing (ONLY place to sell resources!)
    if (loc.isBlackMarket) {
      if (resourceId === 'contraband') {
        mult = action === 'buy' ? 0.75 : 0.72;
      } else if (resourceId === 'relics') {
        mult = action === 'buy' ? 1.2 : 1.05;
      } else if (resourceId === 'alloys') {
        mult = action === 'buy' ? 1.15 : 1.0;
      } else {
        mult = action === 'buy' ? 1.1 : 0.94;
      }
    } else {
      // Trade Space Station
      const ringBonus = (loc.ring - 1) * 0.05;
      if (resourceId === 'contraband') {
        const base = 1.45 + (loc.ring - 1) * 0.14;
        mult =
          action === 'sell'
            ? base * (1 + stats.contrabandBonus)
            : base * 1.25;
      } else if (resourceId === 'alloys') {
        mult = action === 'buy' ? 1.18 : 1.08 + ringBonus;
      } else if (resourceId === 'relics') {
        mult = action === 'buy' ? 1.25 : 1.05 + ringBonus;
      } else {
        mult = action === 'buy' ? 1.12 : 1.0 + ringBonus;
      }
    }
  } else {
    // Planet Trade pricing (buy-only)
    const ownedDiscount = loc.owner === 'player' ? 0.92 : 1.0;
    if (loc.focus === 'harvesting' || loc.owner === 'neutral') {
      mult =
        meta.raw && loc.owner === 'player' && resourceId === loc.harvestResource
          ? 0.8 * ownedDiscount
          : 0.95 * ownedDiscount;
    } else if (loc.focus === 'refining') {
      mult = resourceId === 'alloys' ? 0.88 * ownedDiscount : 1.15;
    } else if (loc.focus === 'science') {
      mult = resourceId === 'relics' ? 1.15 * ownedDiscount : 1.15;
    } else {
      mult = 1.15;
    }
  }

  return Math.max(5, Math.round(meta.basePrice * qMult * mult));
}

function canDockAt(player: PlayerShip, loc: Planet | Station): boolean {
  const dx = player.x - loc.x;
  const dy = player.y - loc.y;
  const dist = Math.hypot(dx, dy);
  if (dist > loc.orbitRadius + 45) return false;
  if (isPlanetLocation(loc)) {
    if (loc.owner === 'bandit' && loc.defenseHp > 0) {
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
  quality: ResourceQuality = 'normal',
): boolean {
  if (!player.alive || amount <= 0) return false;
  const qty = Math.floor(amount);
  if (qty <= 0) return false;

  const loc = getLocationById(state, locationId);
  if (!loc || !canDockAt(player, loc)) return false;

  const resolvedQuality: ResourceQuality = isRatedResource(resourceId)
    ? quality
    : 'normal';

  if (action === 'sell') {
    // Rule: Resources can ONLY be sold at Trade Space Stations, never at planets
    if (isPlanetLocation(loc)) return false;

    const held = getResourceCount(
      player.cargo,
      resourceId,
      isRatedResource(resourceId) ? resolvedQuality : undefined,
    );
    if (held < qty) return false;

    const unitPrice = getResourcePrice(
      state,
      locationId,
      resourceId,
      'sell',
      player,
      resolvedQuality,
    );
    const totalEarned = unitPrice * qty;
    removeCargo(
      player.cargo,
      resourceId,
      qty,
      isRatedResource(resourceId) ? resolvedQuality : undefined,
    );
    player.credits += totalEarned;
    player.stats.creditsEarned += totalEarned;
    const qTag = isRatedResource(resourceId)
      ? ` [${QUALITY_META[resolvedQuality].short}]`
      : '';
    emit({
      kind: 'info',
      text: `Sold ${qty} ${RESOURCES[resourceId].short}${qTag} at ${loc.name} for +${totalEarned} CR.`,
      sfx: 'trade',
      worldX: loc.x,
      worldY: loc.y,
    });
    return true;
  }

  // Buy
  if (isPlanetLocation(loc)) {
    if (!canBuyResourceAtPlanet(loc, resourceId, resolvedQuality)) {
      return false;
    }
  } else {
    // At space stations, only contraband at Black Market (or base fallback if needed)
    if (resourceId === 'contraband' && !loc.isBlackMarket) {
      return false;
    }
  }

  const unitPrice = getResourcePrice(
    state,
    locationId,
    resourceId,
    'buy',
    player,
    resolvedQuality,
  );
  const stats = computeShipStats(player, state.unlockedTechs);
  const cargoUsed = getCargoUsed(player.cargo);
  if (cargoUsed + qty > stats.cargoCapacity) return false;

  const totalCost = unitPrice * qty;
  if (player.credits < totalCost) return false;

  player.credits -= totalCost;
  addCargo(player.cargo, resourceId, qty, resolvedQuality);
  const qTag = isRatedResource(resourceId)
    ? ` [${QUALITY_META[resolvedQuality].short}]`
    : '';
  emit({
    kind: 'info',
    text: `Bought ${qty} ${RESOURCES[resourceId].short}${qTag} at ${loc.name} for ${totalCost} CR.`,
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
  // Rule: Selling cargo is ONLY allowed at Trade Space Stations
  if (!loc || isPlanetLocation(loc) || !canDockAt(player, loc)) return 0;

  let totalEarned = 0;
  let totalUnits = 0;

  for (const resId of RATED_RESOURCES) {
    for (const q of ['low', 'normal', 'high'] as ResourceQuality[]) {
      const qty = getResourceCount(player.cargo, resId, q);
      if (qty <= 0) continue;
      const unitPrice = getResourcePrice(state, locationId, resId, 'sell', player, q);
      totalEarned += unitPrice * qty;
      totalUnits += qty;
      removeCargo(player.cargo, resId, qty, q);
    }
  }

  // Also sell contraband (keep Quantum Relics so player can trade them for RP or colony/gear upgrades!)
  const contrabandQty = player.cargo.contraband ?? 0;
  if (contrabandQty > 0) {
    const unitPrice = getResourcePrice(state, locationId, 'contraband', 'sell', player);
    totalEarned += unitPrice * contrabandQty;
    totalUnits += contrabandQty;
    player.cargo.contraband = 0;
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

export function exchangeRelicsForRp(
  state: GameState,
  player: PlayerShip,
  locationId: string,
  amount: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): number {
  if (!player.alive || amount <= 0) return 0;
  const loc = getLocationById(state, locationId);
  if (!loc || isPlanetLocation(loc) || !canDockAt(player, loc)) return 0;

  const held = player.cargo.relics ?? 0;
  const qty = Math.min(held, Math.floor(amount));
  if (qty <= 0) return 0;

  player.cargo.relics = held - qty;
  const rpGained = qty * QUANTUM_RELIC_RP_VALUE;
  player.researchPoints += rpGained;

  emit({
    kind: 'colony',
    text: `Traded ${qty} Quantum Relic${qty > 1 ? 's' : ''} at ${loc.name} for +${rpGained} RP.`,
    sfx: 'probe',
    worldX: loc.x,
    worldY: loc.y,
  });
  return rpGained;
}

export interface StationCargoPreview {
  totalSellValue: number;
  relicsHeld: number;
  relicRpValue: number;
  items: Array<{
    short: string;
    qualityShort?: string;
    qty: number;
    unitPrice: number;
  }>;
}

export function getStationCargoPreview(
  state: GameState,
  station: Station,
  player: PlayerShip,
): StationCargoPreview {
  const entries = listCargoEntries(player.cargo);
  let totalSellValue = 0;
  const items: StationCargoPreview['items'] = [];

  for (const entry of entries) {
    if (entry.id === 'relics') continue;
    const unitPrice = getResourcePrice(
      state,
      station.id,
      entry.id,
      'sell',
      player,
      entry.quality ?? 'normal',
    );
    totalSellValue += unitPrice * entry.amount;
    items.push({
      short: RESOURCES[entry.id].short,
      qualityShort: entry.quality ? QUALITY_META[entry.quality].short : undefined,
      qty: entry.amount,
      unitPrice,
    });
  }

  const relicsHeld = player.cargo.relics ?? 0;
  return {
    totalSellValue,
    relicsHeld,
    relicRpValue: relicsHeld * QUANTUM_RELIC_RP_VALUE,
    items,
  };
}
