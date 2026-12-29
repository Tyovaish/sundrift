import {
  addCargo,
  getPlayerCargoUsed,
  getResourceCount,
  HARVEST_BID_TIERS,
  isRatedResource,
  listCargoEntries,
  QUALITY_META,
  RATED_RESOURCES,
  removeCargo,
  RESOURCES,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  GameEvent,
  GameState,
  HarvestBidTier,
  Planet,
  PlayerShip,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  Station,
  StationMarketMod,
} from '../core/types';
import { getEffectiveHarvestQuality } from './colonies';
import { computeShipStats } from './lootGen';

const MARKET_RESOURCES: ResourceId[] = [
  'silica',
  'helium',
  'aether',
  'biospice',
  'alloys',
  'relics',
];

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function deriveStationMarketMods(
  seed: number,
  stationKey: string,
): Partial<Record<ResourceId, StationMarketMod>> {
  const rng = new SeededRng((seed ^ hashString(stationKey)) >>> 0);
  // 4 distinct exploit-free archetypes (station sellPrice < station buyPrice always)
  const profiles: StationMarketMod[] = [
    { sellMult: 1.18, buyMult: 1.16 }, // High demand: Buying High, Selling High
    { sellMult: 1.16, buyMult: 1.14 }, // High demand: Buying High, Selling High
    { sellMult: 0.84, buyMult: 0.84 }, // Local surplus: Buying Low, Selling Low
    { sellMult: 0.86, buyMult: 0.86 }, // Local surplus: Buying Low, Selling Low
    { sellMult: 0.86, buyMult: 1.14 }, // Wide spread: Buying Low, Selling High
    { sellMult: 1.0, buyMult: 1.0 },   // Balanced market
  ];
  // Shuffle deterministically
  for (let i = profiles.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = profiles[i];
    profiles[i] = profiles[j];
    profiles[j] = tmp;
  }
  const mods: Partial<Record<ResourceId, StationMarketMod>> = {};
  for (let i = 0; i < MARKET_RESOURCES.length; i++) {
    mods[MARKET_RESOURCES[i]] = profiles[i % profiles.length];
  }
  return mods;
}

export function getStationMarketMod(
  state: GameState,
  station: Station,
  resourceId: ResourceId,
): StationMarketMod {
  if (resourceId === 'contraband') {
    return { buyMult: 1.0, sellMult: 1.0 };
  }
  const stored = station.marketMods?.[resourceId];
  if (stored) return stored;
  const derived = deriveStationMarketMods(state.seed, station.name || station.id);
  return derived[resourceId] ?? { buyMult: 1.0, sellMult: 1.0 };
}

export type MarketPriceLevel = 'high' | 'low' | 'normal';

export interface StationMarketSignal {
  stationBuys: MarketPriceLevel; // What the station pays when you sell/deliver to it
  stationSells: MarketPriceLevel; // What the station charges when you buy from it
  stationBuyPrice: number; // CR paid to player per unit (action: 'sell')
  stationSellPrice: number; // CR charged to player per unit (action: 'buy')
  buyPctDelta: number; // % difference vs standard station buy-from-player price
  sellPctDelta: number; // % difference vs standard station sell-to-player price
}

export function getStationMarketSignal(
  state: GameState,
  station: Station,
  resourceId: ResourceId,
  player: PlayerShip,
  quality: ResourceQuality = 'normal',
): StationMarketSignal {
  const stationBuyPrice = getResourcePrice(
    state,
    station.id,
    resourceId,
    'sell',
    player,
    quality,
  );
  const stationSellPrice = getResourcePrice(
    state,
    station.id,
    resourceId,
    'buy',
    player,
    quality,
  );

  if (resourceId === 'contraband') {
    const buys: MarketPriceLevel = station.isBlackMarket ? 'low' : 'high';
    const sells: MarketPriceLevel = station.isBlackMarket ? 'low' : 'high';
    return {
      stationBuys: buys,
      stationSells: sells,
      stationBuyPrice,
      stationSellPrice,
      buyPctDelta: station.isBlackMarket ? -28 : 45,
      sellPctDelta: station.isBlackMarket ? -25 : 25,
    };
  }

  const mod = getStationMarketMod(state, station, resourceId);
  const ringAdj = station.isBlackMarket ? -0.06 : (station.ring - 1) * 0.05;
  const effectiveStationBuyRatio = mod.sellMult + ringAdj;
  const effectiveStationSellRatio = mod.buyMult;

  const stationBuys: MarketPriceLevel =
    effectiveStationBuyRatio >= 1.08
      ? 'high'
      : effectiveStationBuyRatio <= 0.93
        ? 'low'
        : 'normal';
  const stationSells: MarketPriceLevel =
    effectiveStationSellRatio >= 1.08
      ? 'high'
      : effectiveStationSellRatio <= 0.93
        ? 'low'
        : 'normal';

  return {
    stationBuys,
    stationSells,
    stationBuyPrice,
    stationSellPrice,
    buyPctDelta: Math.round((effectiveStationBuyRatio - 1) * 100),
    sellPctDelta: Math.round((effectiveStationSellRatio - 1) * 100),
  };
}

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

  // Ore cannot be bought on neutral planets; a colony must make a harvesting selection first
  if (planet.owner !== 'player') return false;

  switch (planet.focus) {
    case 'harvesting': {
      if (!meta.raw) return false;
      const rawId = resourceId as RawResourceId;
      if (!planet.harvestResources || planet.harvestResources.length === 0) return false;
      if (!planet.harvestResources.includes(rawId)) return false;
      const deposit = planet.deposits[rawId];
      return deposit ? deposit.purity === quality : false;
    }
    case 'refining': {
      return false;
    }
    case 'science': {
      // Quantum Relics cannot be bought or sped up with credits at Science planets
      return false;
    }
    case 'manufacturing': {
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
    const marketMod = getStationMarketMod(state, loc, resourceId);
    // Space Station pricing (ONLY place to sell cargo & ship equipment, and convert Quantum Relics -> Credits)
    if (loc.isBlackMarket) {
      if (resourceId === 'contraband') {
        mult = action === 'buy' ? 0.75 : 0.72;
      } else if (resourceId === 'relics') {
        mult = action === 'buy' ? 1.2 * marketMod.buyMult : 1.05 * marketMod.sellMult;
      } else if (resourceId === 'alloys') {
        mult = action === 'buy' ? 1.15 * marketMod.buyMult : 1.0 * marketMod.sellMult;
      } else {
        mult = action === 'buy' ? 1.1 * marketMod.buyMult : 0.94 * marketMod.sellMult;
      }
    } else {
      const ringBonus = (loc.ring - 1) * 0.05;
      if (resourceId === 'contraband') {
        const base = 1.45 + (loc.ring - 1) * 0.14;
        mult =
          action === 'sell'
            ? base * (1 + stats.contrabandBonus)
            : base * 1.25;
      } else if (resourceId === 'alloys') {
        mult =
          action === 'buy'
            ? (1.22 + ringBonus) * marketMod.buyMult
            : (1.06 + ringBonus) * marketMod.sellMult;
      } else if (resourceId === 'relics') {
        mult =
          action === 'buy'
            ? (1.28 + ringBonus) * marketMod.buyMult
            : (1.1 + ringBonus) * marketMod.sellMult;
      } else {
        mult =
          action === 'buy'
            ? (1.16 + ringBonus) * marketMod.buyMult
            : (1.0 + ringBonus) * marketMod.sellMult;
      }
    }
  } else {
    // Planet Trade pricing (buy-only)
    const ownedDiscount = loc.owner === 'player' ? 0.92 : 1.0;
    if (loc.focus === 'harvesting') {
      const isActivelyHarvested =
        meta.raw &&
        loc.owner === 'player' &&
        loc.harvestResources.includes(resourceId as RawResourceId);
      mult = isActivelyHarvested ? 0.8 * ownedDiscount : 0.95 * ownedDiscount;
    } else if (loc.focus === 'science') {
      mult = resourceId === 'relics' ? 1.15 * ownedDiscount : 1.15;
    } else {
      mult = 1.15;
    }
  }

  return Math.max(5, Math.round(meta.basePrice * qMult * mult));
}

export interface HarvestConversionQuote {
  unitPrice: number;
  successChance: number;
  purity: ResourceQuality;
  maxPurity: ResourceQuality;
  bidLabel: string;
}

export function getHarvestConversionQuote(
  state: GameState,
  planet: Planet,
  resourceId: RawResourceId,
  bidTier: HarvestBidTier,
  player: PlayerShip,
): HarvestConversionQuote {
  const deposit = planet.deposits[resourceId] ?? {
    probability: 0.5,
    purity: 'low' as ResourceQuality,
  };
  const effectivePurity = getEffectiveHarvestQuality(planet, resourceId);
  const bid = HARVEST_BID_TIERS[bidTier] ?? HARVEST_BID_TIERS.standard;
  const baseUnit = getResourcePrice(
    state,
    planet.id,
    resourceId,
    'buy',
    player,
    effectivePurity,
  );
  const unitPrice = Math.max(5, Math.round(baseUnit * bid.priceMult));
  const successChance = Math.max(
    0.1,
    Math.min(bid.maxChance, Number((deposit.probability + bid.yieldBonus).toFixed(2))),
  );
  return {
    unitPrice,
    successChance,
    purity: effectivePurity,
    maxPurity: deposit.purity,
    bidLabel: bid.label,
  };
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

export function executeHarvestConversion(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  resourceId: RawResourceId,
  bidTier: HarvestBidTier,
  amount: number,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): { attempted: number; succeeded: number; spent: number } {
  const zero = { attempted: 0, succeeded: 0, spent: 0 };
  if (!player.alive || amount <= 0) return zero;
  const qty = Math.floor(amount);
  if (qty <= 0) return zero;

  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !canDockAt(player, planet)) return zero;

  // Must be an owned harvesting colony with an explicit active selection for this resource
  if (
    planet.owner !== 'player' ||
    planet.focus !== 'harvesting' ||
    !planet.harvestResources ||
    !planet.harvestResources.includes(resourceId)
  ) {
    return zero;
  }

  const quote = getHarvestConversionQuote(state, planet, resourceId, bidTier, player);
  const stats = computeShipStats(player, state.unlockedTechs);
  if (getPlayerCargoUsed(player) + qty > stats.cargoCapacity) return zero;

  const totalCost = quote.unitPrice * qty;
  if (player.credits < totalCost) return zero;

  player.credits -= totalCost;
  let succeeded = 0;
  for (let i = 0; i < qty; i++) {
    if (rng.next() < quote.successChance) {
      succeeded += 1;
    }
  }

  if (succeeded > 0) {
    addCargo(player.cargo, resourceId, succeeded, quote.purity);
  }

  const qTag = `[${QUALITY_META[quote.purity].short}]`;
  const failed = qty - succeeded;
  if (succeeded === qty) {
    emit({
      kind: 'info',
      text: `${quote.bidLabel} conversion succeeded: +${succeeded} ${RESOURCES[resourceId].short}${qTag} (-${totalCost} CR).`,
      sfx: 'trade',
      worldX: planet.x,
      worldY: planet.y,
    });
  } else if (succeeded > 0) {
    emit({
      kind: 'info',
      text: `${quote.bidLabel} conversion: +${succeeded}/${qty} ${RESOURCES[resourceId].short}${qTag} (${failed} yield miss${failed > 1 ? 'es' : ''}, -${totalCost} CR).`,
      sfx: 'trade',
      worldX: planet.x,
      worldY: planet.y,
    });
  } else {
    emit({
      kind: 'alert',
      text: `${quote.bidLabel} conversion failed — 0/${qty} ${RESOURCES[resourceId].short}${qTag} recovered (-${totalCost} CR).`,
      sfx: 'alert',
      worldX: planet.x,
      worldY: planet.y,
    });
  }

  return { attempted: qty, succeeded, spent: totalCost };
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
    // Rule: Resources (including Quantum Relics) can ONLY be sold at Trade Space Stations, never at planets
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
    emit({
      kind: 'info',
      text: '',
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
    // Trade Stations always allow buying Base resources & Alloys (and contraband at Black Market)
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
  const cargoUsed = getPlayerCargoUsed(player);
  if (cargoUsed + qty > stats.cargoCapacity) return false;

  const totalCost = unitPrice * qty;
  if (player.credits < totalCost) return false;

  player.credits -= totalCost;
  addCargo(player.cargo, resourceId, qty, resolvedQuality);
  emit({
    kind: 'info',
    text: '',
    sfx: 'trade',
    worldX: loc.x,
    worldY: loc.y,
  });
  return true;
}

export function sellShipPartAtStation(
  state: GameState,
  player: PlayerShip,
  locationId: string,
  partId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!player.alive) return false;
  const loc = getLocationById(state, locationId);
  // Rule: Ship equipment can ONLY be sold for credits at Trade Space Stations
  if (!loc || isPlanetLocation(loc) || !canDockAt(player, loc)) return false;

  const idx = player.inventory.findIndex((p) => p.id === partId);
  if (idx === -1) return false;

  const [part] = player.inventory.splice(idx, 1);
  const sellPrice = Math.max(15, Math.round(part.value * 0.65));
  player.credits += sellPrice;
  player.stats.creditsEarned += sellPrice;

  emit({
    kind: 'info',
    text: '',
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
  if (!loc || isPlanetLocation(loc) || !canDockAt(player, loc)) return 0;

  let totalEarned = 0;

  for (const resId of RATED_RESOURCES) {
    for (const q of ['low', 'normal', 'high'] as ResourceQuality[]) {
      const qty = getResourceCount(player.cargo, resId, q);
      if (qty <= 0) continue;
      const unitPrice = getResourcePrice(state, locationId, resId, 'sell', player, q);
      totalEarned += unitPrice * qty;
      removeCargo(player.cargo, resId, qty, q);
    }
  }

  const contrabandQty = player.cargo.contraband ?? 0;
  if (contrabandQty > 0) {
    const unitPrice = getResourcePrice(state, locationId, 'contraband', 'sell', player);
    totalEarned += unitPrice * contrabandQty;
    player.cargo.contraband = 0;
  }

  if (totalEarned > 0) {
    player.credits += totalEarned;
    player.stats.creditsEarned += totalEarned;
    emit({
      kind: 'info',
      text: `+${totalEarned} CR at ${loc.name}`,
      sfx: 'trade',
      worldX: loc.x,
      worldY: loc.y,
    });
  }

  return totalEarned;
}

export function getSellableCargoCount(player: PlayerShip): number {
  let total = 0;
  for (const resId of RATED_RESOURCES) {
    total += getResourceCount(player.cargo, resId);
  }
  total += player.cargo.contraband ?? 0;
  return total;
}

function sellSingleUnitAtStation(
  state: GameState,
  station: Station,
  player: PlayerShip,
): number {
  for (const resId of RATED_RESOURCES) {
    for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
      if (getResourceCount(player.cargo, resId, q) > 0) {
        removeCargo(player.cargo, resId, 1, q);
        const unitPrice = getResourcePrice(state, station.id, resId, 'sell', player, q);
        player.credits += unitPrice;
        player.stats.creditsEarned += unitPrice;
        return unitPrice;
      }
    }
  }
  if ((player.cargo.contraband ?? 0) > 0) {
    removeCargo(player.cargo, 'contraband', 1);
    const unitPrice = getResourcePrice(state, station.id, 'contraband', 'sell', player);
    player.credits += unitPrice;
    player.stats.creditsEarned += unitPrice;
    return unitPrice;
  }
  return 0;
}

export function toggleStationSell(
  state: GameState,
  player: PlayerShip,
  stationId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station || !player.alive) return false;

  if (player.sellingStationId === station.id) {
    player.sellingStationId = null;
    player.sellAccumulator = 0;
    return true;
  }

  const dist = Math.hypot(player.x - station.x, player.y - station.y);
  if (dist > station.orbitRadius + 55) return false;

  if (getSellableCargoCount(player) <= 0) return false;

  player.extractingPlanetId = null;
  player.extractAccumulator = 0;
  player.depositingPlanetId = null;
  player.depositAccumulator = 0;
  player.sellingStationId = station.id;
  player.sellAccumulator = 0;

  emit({
    kind: 'info',
    text: '',
    sfx: 'trade',
    worldX: station.x,
    worldY: station.y,
  });
  return true;
}

export function tickStationSell(
  state: GameState,
  dt: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const player of Object.values(state.players)) {
    if (!player.alive || !player.sellingStationId) continue;

    const station = state.stations.find((s) => s.id === player.sellingStationId);
    if (!station) {
      player.sellingStationId = null;
      player.sellAccumulator = 0;
      continue;
    }

    const dist = Math.hypot(player.x - station.x, player.y - station.y);
    if (dist > station.orbitRadius + 65) {
      player.sellingStationId = null;
      player.sellAccumulator = 0;
      continue;
    }

    if (getSellableCargoCount(player) <= 0) {
      player.sellingStationId = null;
      player.sellAccumulator = 0;
      continue;
    }

    const stats = computeShipStats(player, state.unlockedTechs);
    const unitsPerSec = Math.max(1.8, stats.miningRate * 1.4);
    player.sellAccumulator += dt * unitsPerSec;

    let soldAny = false;
    while (player.sellAccumulator >= 1) {
      if (getSellableCargoCount(player) <= 0) {
        player.sellingStationId = null;
        player.sellAccumulator = 0;
        break;
      }
      const earned = sellSingleUnitAtStation(state, station, player);
      if (earned <= 0) {
        player.sellingStationId = null;
        player.sellAccumulator = 0;
        break;
      }
      player.sellAccumulator -= 1;
      soldAny = true;
    }

    if (soldAny && getSellableCargoCount(player) <= 0) {
      player.sellingStationId = null;
      player.sellAccumulator = 0;
      emit({
        kind: 'info',
        text: '',
        sfx: 'trade',
        worldX: station.x,
        worldY: station.y,
      });
    }
  }
}

export interface StationCargoPreview {
  totalSellValue: number;
  relicsHeld: number;
  relicUnitPrice: number;
  relicCreditValue: number;
  items: Array<{
    id: ResourceId;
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
      id: entry.id,
      short: RESOURCES[entry.id].short,
      qualityShort: entry.quality ? QUALITY_META[entry.quality].short : undefined,
      qty: entry.amount,
      unitPrice,
    });
  }

  const relicsHeld = player.cargo.relics ?? 0;
  const relicUnitPrice = getResourcePrice(state, station.id, 'relics', 'sell', player);
  return {
    totalSellValue,
    relicsHeld,
    relicUnitPrice,
    relicCreditValue: relicsHeld * relicUnitPrice,
    items,
  };
}
