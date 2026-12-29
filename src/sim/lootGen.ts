import {
  BASE_SHIP_MAX_ENERGY,
  getCargoUsed,
  getPlayerCargoUsed,
  MANUFACTURING_CRATE_SLOTS,
  MIN_STEALTH_FACTOR,
  RARITY_META,
  WEAPON_ARCHETYPES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  ComputedShipStats,
  EquippedLoadout,
  PartModifiers,
  PartSlotType,
  PlayerShip,
  Rarity,
  RawResourceId,
  ResourceQuality,
  ShipPart,
  WeaponArchetype,
} from '../core/types';

export { getCargoUsed, getPlayerCargoUsed };

const PART_SLOTS: PartSlotType[] = ['weapon', 'storage', 'thruster', 'hull', 'utility'];
const WEAPON_TYPES: WeaponArchetype[] = ['pulse', 'flak', 'rail', 'missile'];

const SLOT_BASE_NAMES: Record<Exclude<PartSlotType, 'weapon'>, string[]> = {
  storage: ['Cargo Bay', 'Ore Hold', 'Smuggler Vault', 'Modular Pod'],
  thruster: ['Drift Thruster', 'Ion Drive', 'Hyper-Burner', 'Vector Jet'],
  hull: ['Ceramic Plating', 'Composite Bulkhead', 'Aegis Frame', 'Reactive Armor'],
  utility: [
    'Deep Scanner',
    'Core Harvester',
    'Relay Booster',
    'Signal Dampener',
    'Cloak Emitter',
    'Thermal Shroud',
  ],
};

const AFFIX_PREFIXES = [
  'Tuned',
  'Overclocked',
  'Reinforced',
  'Nomad',
  'Precision',
  'Frontier',
  'Dusk-Forged',
  'Sovereign',
];


function clampTier(tier: number): number {
  return Math.max(1, Math.min(4, Math.round(tier)));
}

function rollRarity(rng: SeededRng, rarityBonus = 0): Rarity {
  const bonus = Math.max(0, Math.min(0.6, rarityBonus));
  const roll = rng.next();
  const relicChance = 0.03 + bonus * 0.32;
  const rareChance = 0.13 + bonus * 0.45;
  const uncommonChance = 0.30 + bonus * 0.15;

  if (roll < relicChance) return 'relic';
  if (roll < relicChance + rareChance) return 'rare';
  if (roll < relicChance + rareChance + uncommonChance) return 'uncommon';
  return 'common';
}

export function generateShipPart(
  rng: SeededRng,
  id: string,
  tier: number,
  rarityBonus = 0,
  forcedSlot?: PartSlotType,
  forcedRarity?: Rarity,
): ShipPart {
  const t = clampTier(tier);
  const slot = forcedSlot ?? rng.pick(PART_SLOTS);
  const rarity = forcedRarity ?? rollRarity(rng, rarityBonus);
  const rarityMeta = RARITY_META[rarity];
  const tierScale = 1 + (t - 1) * 0.38;
  const mult = rarityMeta.statMult * tierScale;

  const stats: PartModifiers = {};
  let weaponArchetype: WeaponArchetype | undefined;
  let baseName = '';
  let affixLabel: string | undefined;
  let energyCost = 4;

  if (rarity !== 'common') {
    affixLabel = rng.pick(AFFIX_PREFIXES);
  }

  if (slot === 'weapon') {
    weaponArchetype = rng.pick(WEAPON_TYPES);
    const arch = WEAPON_ARCHETYPES[weaponArchetype];
    baseName = arch.name;
    energyCost = arch.baseEnergy + (t - 1) * 2;
    stats.damage = Math.round(arch.baseDamage * mult * rng.range(0.92, 1.1));
    stats.fireRate = Number(
      (
        arch.baseRate *
        (1 + (rarityMeta.statMult - 1) * 0.28) *
        rng.range(0.95, 1.08)
      ).toFixed(2),
    );
    stats.range = Math.round(arch.range * (1 + (t - 1) * 0.06) * rng.range(0.96, 1.06));
    stats.projectileSpeed = Math.round(arch.speed * (1 + (t - 1) * 0.05));
  } else if (slot === 'storage') {
    baseName = rng.pick(SLOT_BASE_NAMES.storage);
    energyCost = 2 + t;
    stats.cargoCapacity = Math.round(10 * mult * rng.range(0.9, 1.15));
    if (rarity === 'rare' || rarity === 'relic' || rng.next() < 0.35) {
      stats.miningRate = Number((0.25 * mult).toFixed(2));
    }
    if (rarity === 'relic' || (rarity === 'rare' && rng.next() < 0.4)) {
      stats.contrabandBonus = Number((0.06 * rarityMeta.statMult).toFixed(2));
    }
  } else if (slot === 'thruster') {
    baseName = rng.pick(SLOT_BASE_NAMES.thruster);
    energyCost = 4 + t;
    stats.speedBonus = Math.round(22 * mult * rng.range(0.9, 1.12));
    stats.boostBonus = Math.round(36 * mult * rng.range(0.9, 1.12));
    stats.fuelCapacity = Math.round(16 * mult);
    stats.fuelRegen = Number((2.2 * mult).toFixed(1));
    if (rarity !== 'common' && rng.next() < 0.25) {
      affixLabel = rng.pick(['Shadow', 'Whisper']);
      stats.stealthReduction = Number(
        Math.min(0.22, 0.08 + (t - 1) * 0.03 + (rarityMeta.statMult - 1) * 0.06).toFixed(2),
      );
    }
  } else if (slot === 'hull') {
    baseName = rng.pick(SLOT_BASE_NAMES.hull);
    energyCost = 3 + t;
    stats.maxHp = Math.round(34 * mult * rng.range(0.92, 1.12));
    stats.maxShield = Math.round(14 * mult * rng.range(0.9, 1.15));
    if (rarity === 'rare' || rarity === 'relic' || rng.next() < 0.3) {
      stats.hullRegen = Number((0.8 * mult).toFixed(1));
    }
    if (rarity !== 'common' && rng.next() < 0.25) {
      affixLabel = rng.pick(['Shadow', 'Whisper']);
      stats.stealthReduction = Number(
        Math.min(0.22, 0.08 + (t - 1) * 0.03 + (rarityMeta.statMult - 1) * 0.06).toFixed(2),
      );
    } else if (rng.next() < (rarity === 'common' ? 0.16 : 0.32)) {
      stats.maxEnergy = rng.int(2, 4);
      affixLabel = 'Reactor Cell';
    }
  } else {
    baseName = rng.pick(SLOT_BASE_NAMES.utility);
    energyCost = 3 + t;
    const focusRoll = rng.next();
    if (focusRoll < 0.35) {
      baseName = rng.pick(['Signal Dampener', 'Cloak Emitter', 'Thermal Shroud']);
      stats.stealthReduction = Number(
        Math.min(0.35, 0.12 + (t - 1) * 0.04 + (rarityMeta.statMult - 1) * 0.12).toFixed(2),
      );
      stats.scanRadius = Math.round(55 * mult);
      if (rng.next() < 0.35) {
        stats.contrabandBonus = Number((0.06 * rarityMeta.statMult).toFixed(2));
      }
    } else if (focusRoll < 0.6) {
      stats.miningRate = Number((0.55 * mult).toFixed(2));
      stats.scanRadius = Math.round(65 * mult);
    } else if (focusRoll < 0.82) {
      stats.scanRadius = Math.round(120 * mult);
      stats.fuelRegen = Number((1.8 * mult).toFixed(1));
    } else {
      stats.contrabandBonus = Number(
        (0.09 * rarityMeta.statMult * (1 + (t - 1) * 0.15)).toFixed(2),
      );
      stats.scanRadius = Math.round(70 * mult);
    }
    if (rng.next() < (rarity === 'common' ? 0.22 : 0.42)) {
      stats.maxEnergy = rng.int(2, 4);
      affixLabel = 'Reactor Cell';
    }
  }

  const name = affixLabel ? `${affixLabel} ${baseName} Mk.${t}` : `${baseName} Mk.${t}`;
  const value = Math.round((55 + t * 42) * rarityMeta.valueMult);

  return {
    id,
    name,
    slot,
    rarity,
    tier: t,
    energyCost,
    weaponArchetype,
    stats,
    affixLabel,
    value,
  };
}

export function generateLootBoxPart(
  rng: SeededRng,
  id: string,
  colonyTier: number,
  slot: PartSlotType,
  boxQuality: ResourceQuality,
  useQuantumRelic: boolean,
  hasPrecisionMfg = false,
): ShipPart {
  const techShift = hasPrecisionMfg ? 0.1 : 0;
  const roll = rng.next();
  let rarity: Rarity = 'common';

  if (boxQuality === 'low') {
    const uncommonOdds = 0.35 + techShift;
    rarity = roll < uncommonOdds ? 'uncommon' : 'common';
  } else if (boxQuality === 'normal') {
    const rareOdds = 0.45 + techShift;
    rarity = roll < rareOdds ? 'rare' : 'uncommon';
  } else {
    // High-grade crate: Quantum Relics unlock a chance for Relic-tier gear
    if (useQuantumRelic) {
      const relicOdds = 0.42 + techShift;
      rarity = roll < relicOdds ? 'relic' : 'rare';
    } else {
      rarity = 'rare';
    }
  }

  const baseTier =
    boxQuality === 'high'
      ? Math.max(3, colonyTier + 1)
      : boxQuality === 'normal'
        ? Math.max(2, colonyTier)
        : Math.max(1, colonyTier);

  return generateShipPart(rng, id, clampTier(baseTier), 0, slot, rarity);
}

export interface PartSalvageYield {
  baseRes: RawResourceId;
  baseQty: number;
  alloyQty: number;
  quality: ResourceQuality;
}

export function getPartSalvageYield(part: ShipPart): PartSalvageYield {
  const slotSpec = MANUFACTURING_CRATE_SLOTS[part.slot];
  const baseRes: RawResourceId = slotSpec ? slotSpec.salvageBaseRes : 'silica';
  const quality: ResourceQuality =
    part.rarity === 'relic' || part.rarity === 'rare'
      ? 'high'
      : part.rarity === 'uncommon'
        ? 'normal'
        : 'low';
  const baseQty = Math.max(1, Math.min(3, Math.ceil(part.tier * 0.75)));
  const alloyQty = part.rarity === 'relic' ? 2 : part.rarity === 'rare' || part.tier >= 3 ? 1 : 1;
  return {
    baseRes,
    baseQty,
    alloyQty,
    quality,
  };
}

export function createStarterLoadout(): EquippedLoadout {
  const pulse = WEAPON_ARCHETYPES.pulse;
  const starterWeapon: ShipPart = {
    id: 'starter_wpn',
    name: 'Frontier Pulse Cannon Mk.1',
    slot: 'weapon',
    rarity: 'common',
    tier: 1,
    energyCost: pulse.baseEnergy,
    weaponArchetype: 'pulse',
    stats: {
      damage: pulse.baseDamage,
      fireRate: pulse.baseRate,
      range: pulse.range,
      projectileSpeed: pulse.speed,
    },
    value: 60,
  };

  const starterStorage: ShipPart = {
    id: 'starter_sto',
    name: 'Standard Cargo Pod Mk.1',
    slot: 'storage',
    rarity: 'common',
    tier: 1,
    energyCost: 2,
    stats: {
      cargoCapacity: 10,
    },
    value: 45,
  };

  const starterThruster: ShipPart = {
    id: 'starter_thr',
    name: 'Drift Ion Thruster Mk.1',
    slot: 'thruster',
    rarity: 'common',
    tier: 1,
    energyCost: 3,
    stats: {
      speedBonus: 14,
      boostBonus: 22,
      fuelCapacity: 12,
      fuelRegen: 1.5,
    },
    value: 50,
  };

  const starterHull: ShipPart = {
    id: 'starter_hull',
    name: 'Frontier Hull Plate Mk.1',
    slot: 'hull',
    rarity: 'common',
    tier: 1,
    energyCost: 2,
    stats: {
      maxHp: 24,
      maxShield: 12,
    },
    value: 50,
  };

  const starterUtility: ShipPart = {
    id: 'starter_util',
    name: 'Survey Transponder Mk.1',
    slot: 'utility',
    rarity: 'common',
    tier: 1,
    energyCost: 2,
    stats: {
      miningRate: 0.3,
      scanRadius: 60,
    },
    value: 45,
  };

  return {
    weapon: [starterWeapon],
    storage: [starterStorage],
    thruster: [starterThruster],
    hull: [starterHull],
    utility: [starterUtility],
  };
}

export function computeShipStats(
  player: PlayerShip,
  unlockedTechs: string[],
): ComputedShipStats {
  const techSet = new Set(unlockedTechs);
  const weaponSlots = techSet.has('ship_tri_guns')
    ? 3
    : techSet.has('ship_twin_guns')
      ? 2
      : 1;
  const storageSlots = techSet.has('ship_storage_bay') ? 2 : 1;
  const utilitySlots = techSet.has('ship_utility_bay') ? 2 : 1;

  let maxHp = 120;
  let maxShield = 30;
  let maxEnergy = BASE_SHIP_MAX_ENERGY;
  let usedEnergy = 0;
  let hullRegen = 0;
  let speed = 225;
  let boostSpeed = 390;
  let fuelMax = 100;
  let fuelRegen = 11;
  let cargoCapacity = 24;
  let miningRate = 1.8;
  let scanRadius = 420;
  let contrabandBonus = 0;
  let stealthReduction = 0;
  const weapons: ShipPart[] = [];

  const applyPartStats = (part: ShipPart | null | undefined): void => {
    if (!part) return;
    const s = part.stats;
    if (s.maxHp) maxHp += s.maxHp;
    if (s.maxShield) maxShield += s.maxShield;
    if (s.maxEnergy) maxEnergy += s.maxEnergy;
    if (s.hullRegen) hullRegen += s.hullRegen;
    if (s.speedBonus) speed += s.speedBonus;
    if (s.boostBonus) boostSpeed += s.boostBonus;
    if (s.fuelCapacity) fuelMax += s.fuelCapacity;
    if (s.fuelRegen) fuelRegen += s.fuelRegen;
    if (s.cargoCapacity) cargoCapacity += s.cargoCapacity;
    if (s.miningRate) miningRate += s.miningRate;
    if (s.scanRadius) scanRadius += s.scanRadius;
    if (s.contrabandBonus) contrabandBonus += s.contrabandBonus;
    if (s.stealthReduction) stealthReduction += s.stealthReduction;
  };

  for (let i = 0; i < weaponSlots; i++) {
    const w = player.loadout.weapon[i];
    if (w) {
      weapons.push(w);
      applyPartStats(w);
    }
  }
  for (let i = 0; i < storageSlots; i++) {
    applyPartStats(player.loadout.storage[i]);
  }
  for (let i = 0; i < 1; i++) {
    applyPartStats(player.loadout.thruster[i]);
  }
  for (let i = 0; i < 1; i++) {
    applyPartStats(player.loadout.hull[i]);
  }
  for (let i = 0; i < utilitySlots; i++) {
    applyPartStats(player.loadout.utility[i]);
  }

  for (const arr of Object.values(player.loadout)) {
    for (const part of arr) {
      if (part) {
        usedEnergy += part.energyCost ?? 0;
      }
    }
  }

  // Tech bonuses (split into dedicated Energy & Fuel vs Slots vs Colony vs Relay trees)
  if (techSet.has('energy_core_1')) maxEnergy += 5;
  if (techSet.has('energy_core_2')) maxEnergy += 7;
  if (techSet.has('energy_core_3')) maxEnergy += 10;
  if (techSet.has('ship_hyperfuel')) {
    fuelMax *= 1.4;
    fuelRegen *= 1.45;
  }
  if (techSet.has('col_drills')) {
    miningRate *= 1.35;
  }
  if (techSet.has('rel_sensors')) {
    scanRadius *= 1.65;
  }
  if (techSet.has('rel_stealth')) {
    contrabandBonus += 0.15;
    stealthReduction += 0.18;
  }

  const stealthFactor = Number(
    Math.max(MIN_STEALTH_FACTOR, 1 - stealthReduction).toFixed(2),
  );

  return {
    maxHp: Math.round(maxHp),
    maxShield: Math.round(maxShield),
    maxEnergy: Math.round(maxEnergy),
    usedEnergy: Math.round(usedEnergy),
    hullRegen: Number(hullRegen.toFixed(2)),
    speed: Math.round(speed),
    boostSpeed: Math.round(boostSpeed),
    fuelMax: Math.round(fuelMax),
    fuelRegen: Number(fuelRegen.toFixed(1)),
    cargoCapacity: Math.round(cargoCapacity),
    miningRate: Number(miningRate.toFixed(2)),
    scanRadius: Math.round(scanRadius),
    contrabandBonus: Number(contrabandBonus.toFixed(2)),
    stealthFactor,
    weapons,
    weaponSlots,
    storageSlots,
    utilitySlots,
  };
}

export function canEquipPart(
  player: PlayerShip,
  unlockedTechs: string[],
  part: ShipPart,
  slotIndex?: number,
): { ok: boolean; resultingEnergy: number; maxEnergy: number; reason?: string } {
  const stats = computeShipStats(player, unlockedTechs);
  const maxSlots =
    part.slot === 'weapon'
      ? stats.weaponSlots
      : part.slot === 'storage'
        ? stats.storageSlots
        : part.slot === 'utility'
          ? stats.utilitySlots
          : 1;

  const arr = player.loadout[part.slot];
  let targetIdx = 0;
  if (slotIndex !== undefined && slotIndex >= 0 && slotIndex < maxSlots) {
    targetIdx = slotIndex;
  } else {
    let emptyIdx = -1;
    for (let i = 0; i < maxSlots; i++) {
      if (!arr[i]) {
        emptyIdx = i;
        break;
      }
    }
    targetIdx = emptyIdx !== -1 ? emptyIdx : 0;
  }

  const replaced = arr[targetIdx] ?? null;
  const resultingEnergy =
    stats.usedEnergy - (replaced?.energyCost ?? 0) + part.energyCost;
  const newMaxEnergy =
    stats.maxEnergy - (replaced?.stats.maxEnergy ?? 0) + (part.stats.maxEnergy ?? 0);
  const ok = resultingEnergy <= newMaxEnergy;

  return {
    ok,
    resultingEnergy,
    maxEnergy: newMaxEnergy,
    reason: ok
      ? undefined
      : `Exceeds ship energy (${resultingEnergy}/${newMaxEnergy}⚡).`,
  };
}

export interface PartStatDelta {
  label: string;
  delta: number;
  formatted: string;
  isBetter: boolean;
}

export interface PartComparison {
  verdict: 'better' | 'sidegrade' | 'lower';
  scoreDiff: number;
  deltas: PartStatDelta[];
}

export function computePartScore(part: ShipPart): number {
  const s = part.stats;
  let score = 0;
  if (part.slot === 'weapon') {
    const dps = (s.damage ?? 0) * (s.fireRate ?? 1);
    score += dps * 2.2 + (s.range ?? 0) * 0.08;
  }
  score += (s.maxHp ?? 0) * 1.15;
  score += (s.maxShield ?? 0) * 1.65;
  score += (s.hullRegen ?? 0) * 20;
  score += (s.cargoCapacity ?? 0) * 4.2;
  score += (s.speedBonus ?? 0) * 1.6;
  score += (s.boostBonus ?? 0) * 1.1;
  score += (s.fuelCapacity ?? 0) * 0.9;
  score += (s.fuelRegen ?? 0) * 6;
  score += (s.miningRate ?? 0) * 32;
  score += (s.scanRadius ?? 0) * 0.25;
  score += (s.contrabandBonus ?? 0) * 180;
  score += (s.stealthReduction ?? 0) * 220;
  score += (s.maxEnergy ?? 0) * 14;
  return Number(score.toFixed(2));
}

export function compareParts(
  candidate: ShipPart,
  equipped: ShipPart | null,
): PartComparison {
  if (!equipped) {
    return {
      verdict: 'better',
      scoreDiff: computePartScore(candidate),
      deltas: [],
    };
  }

  const cs = candidate.stats;
  const es = equipped.stats;
  const deltas: PartStatDelta[] = [];

  const pushNum = (
    label: string,
    candVal: number | undefined,
    eqVal: number | undefined,
    digits = 0,
    suffix = '',
    higherIsBetter = true,
  ): void => {
    const c = candVal ?? 0;
    const e = eqVal ?? 0;
    const diff = Number((c - e).toFixed(digits));
    if (Math.abs(diff) < (digits > 0 ? 0.01 : 0.5)) return;
    const sign = diff > 0 ? '+' : '';
    const valStr = digits > 0 ? diff.toFixed(digits) : String(Math.round(diff));
    deltas.push({
      label,
      delta: diff,
      formatted: `${sign}${valStr}${suffix} ${label}`,
      isBetter: higherIsBetter ? diff > 0 : diff < 0,
    });
  };

  if (candidate.slot === 'weapon' || equipped.slot === 'weapon') {
    const cDps = (cs.damage ?? 0) * (cs.fireRate ?? 1);
    const eDps = (es.damage ?? 0) * (es.fireRate ?? 1);
    pushNum('DPS', cDps, eDps, 0);
    pushNum('DMG', cs.damage, es.damage, 0);
    pushNum('RNG', cs.range, es.range, 0);
  }

  pushNum('HP', cs.maxHp, es.maxHp, 0);
  pushNum('SHD', cs.maxShield, es.maxShield, 0);
  pushNum('HP/s', cs.hullRegen, es.hullRegen, 1);
  pushNum('Cargo', cs.cargoCapacity, es.cargoCapacity, 0);
  pushNum('SPD', cs.speedBonus, es.speedBonus, 0);
  pushNum('Boost', cs.boostBonus, es.boostBonus, 0);
  pushNum('Fuel', cs.fuelCapacity, es.fuelCapacity, 0);
  pushNum('Fuel/s', cs.fuelRegen, es.fuelRegen, 1);
  pushNum('Mine', cs.miningRate, es.miningRate, 2);
  pushNum('Scan', cs.scanRadius, es.scanRadius, 0);
  pushNum('Stealth', (cs.stealthReduction ?? 0) * 100, (es.stealthReduction ?? 0) * 100, 0, '%');
  pushNum('BlackMkt', (cs.contrabandBonus ?? 0) * 100, (es.contrabandBonus ?? 0) * 100, 0, '%');
  pushNum('Max⚡', cs.maxEnergy, es.maxEnergy, 0);
  pushNum('⚡', candidate.energyCost, equipped.energyCost, 0, '', false);

  const scoreDiff = Number((computePartScore(candidate) - computePartScore(equipped)).toFixed(2));
  const threshold = Math.max(3, computePartScore(equipped) * 0.04);
  const verdict: PartComparison['verdict'] =
    scoreDiff > threshold
      ? 'better'
      : scoreDiff < -threshold
        ? 'lower'
        : 'sidegrade';

  return { verdict, scoreDiff, deltas };
}

export function formatPartSummary(part: ShipPart): string {
  const s = part.stats;
  const pieces: string[] = [`⚡${part.energyCost}`];
  if (s.maxEnergy !== undefined) pieces.push(`+${s.maxEnergy}⚡ Max`);
  if (s.damage !== undefined) pieces.push(`${s.damage} DMG`);
  if (s.fireRate !== undefined) pieces.push(`${s.fireRate}/s`);
  if (s.range !== undefined) pieces.push(`${s.range} RNG`);
  if (s.cargoCapacity !== undefined) pieces.push(`+${s.cargoCapacity} Cargo`);
  if (s.speedBonus !== undefined) pieces.push(`+${s.speedBonus} SPD`);
  if (s.boostBonus !== undefined) pieces.push(`+${s.boostBonus} Boost`);
  if (s.fuelCapacity !== undefined) pieces.push(`+${s.fuelCapacity} Fuel`);
  if (s.fuelRegen !== undefined) pieces.push(`+${s.fuelRegen} Fuel/s`);
  if (s.maxHp !== undefined) pieces.push(`+${s.maxHp} HP`);
  if (s.maxShield !== undefined) pieces.push(`+${s.maxShield} SHD`);
  if (s.hullRegen !== undefined) pieces.push(`+${s.hullRegen} HP/s`);
  if (s.miningRate !== undefined) pieces.push(`+${s.miningRate} Mine`);
  if (s.scanRadius !== undefined) pieces.push(`+${s.scanRadius} Scan`);
  if (s.contrabandBonus !== undefined) {
    pieces.push(`+${Math.round(s.contrabandBonus * 100)}% BlackMkt`);
  }
  if (s.stealthReduction !== undefined && s.stealthReduction > 0) {
    pieces.push(`-${Math.round(s.stealthReduction * 100)}% Detect`);
  }
  return pieces.join(', ');
}
