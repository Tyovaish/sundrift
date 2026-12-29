import {
  BASE_SHIP_MAX_ENERGY,
  getCargoUsed,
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
  ResourceQuality,
  ShipPart,
  WeaponArchetype,
} from '../core/types';

export { getCargoUsed };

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

const RARITY_UPGRADE_CHAIN: Rarity[] = ['common', 'uncommon', 'rare', 'relic'];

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
  boxQuality: ResourceQuality,
  useQuantumRelic: boolean,
  hasPrecisionMfg = false,
): ShipPart {
  const techShift = hasPrecisionMfg ? 0.1 : 0;
  const roll = rng.next();
  let rarity: Rarity = 'common';

  if (boxQuality === 'low') {
    if (useQuantumRelic) {
      const relicOdds = 0.1 + techShift * 0.5;
      const uncommonOdds = 0.45 + techShift * 0.5;
      if (roll < relicOdds) rarity = 'relic';
      else if (roll < relicOdds + uncommonOdds) rarity = 'uncommon';
      else rarity = 'common';
    } else {
      const uncommonOdds = 0.35 + techShift;
      rarity = roll < uncommonOdds ? 'uncommon' : 'common';
    }
  } else if (boxQuality === 'normal') {
    if (useQuantumRelic) {
      const relicOdds = 0.24 + techShift * 0.6;
      const rareOdds = 0.48 + techShift * 0.4;
      if (roll < relicOdds) rarity = 'relic';
      else if (roll < relicOdds + rareOdds) rarity = 'rare';
      else rarity = 'uncommon';
    } else {
      const rareOdds = 0.45 + techShift;
      rarity = roll < rareOdds ? 'rare' : 'uncommon';
    }
  } else {
    // high quality crate
    const relicOdds = (useQuantumRelic ? 0.48 : 0.2) + techShift;
    rarity = roll < relicOdds ? 'relic' : 'rare';
  }

  const baseTier =
    boxQuality === 'high'
      ? Math.max(3, colonyTier + 1)
      : boxQuality === 'normal'
        ? Math.max(2, colonyTier)
        : Math.max(1, colonyTier);

  return generateShipPart(rng, id, clampTier(baseTier), 0, undefined, rarity);
}

export interface EquipmentUpgradeSpec {
  canUpgrade: boolean;
  credits: number;
  alloys: number;
  relics: number;
  mode: 'tier' | 'rarity' | 'maxed';
  nextLabel: string;
}

export function getEquipmentUpgradeSpec(part: ShipPart): EquipmentUpgradeSpec {
  if (part.tier < 4) {
    const nextTier = part.tier + 1;
    return {
      canUpgrade: true,
      credits: 100 * part.tier,
      alloys: part.tier * 2,
      relics: part.tier + 1,
      mode: 'tier',
      nextLabel: `Upgrade to Mk.${nextTier} (+25% stats)`,
    };
  }
  const rIdx = RARITY_UPGRADE_CHAIN.indexOf(part.rarity);
  if (rIdx >= 0 && rIdx < RARITY_UPGRADE_CHAIN.length - 1) {
    const nextRarity = RARITY_UPGRADE_CHAIN[rIdx + 1];
    return {
      canUpgrade: true,
      credits: 420,
      alloys: 6,
      relics: 4,
      mode: 'rarity',
      nextLabel: `Ascend to ${RARITY_META[nextRarity].name} (+25% stats)`,
    };
  }
  return {
    canUpgrade: false,
    credits: 0,
    alloys: 0,
    relics: 0,
    mode: 'maxed',
    nextLabel: 'Maximum Tier & Rarity',
  };
}

export function applyEquipmentUpgrade(part: ShipPart): boolean {
  const spec = getEquipmentUpgradeSpec(part);
  if (!spec.canUpgrade) return false;

  const scale = 1.25;
  const s = part.stats;
  if (s.damage !== undefined) s.damage = Math.round(s.damage * scale);
  if (s.fireRate !== undefined) s.fireRate = Number((s.fireRate * 1.1).toFixed(2));
  if (s.range !== undefined) s.range = Math.round(s.range * 1.06);
  if (s.projectileSpeed !== undefined) s.projectileSpeed = Math.round(s.projectileSpeed * 1.05);
  if (s.cargoCapacity !== undefined) s.cargoCapacity = Math.round(s.cargoCapacity * scale);
  if (s.speedBonus !== undefined) s.speedBonus = Math.round(s.speedBonus * scale);
  if (s.boostBonus !== undefined) s.boostBonus = Math.round(s.boostBonus * scale);
  if (s.fuelCapacity !== undefined) s.fuelCapacity = Math.round(s.fuelCapacity * scale);
  if (s.fuelRegen !== undefined) s.fuelRegen = Number((s.fuelRegen * scale).toFixed(1));
  if (s.maxHp !== undefined) s.maxHp = Math.round(s.maxHp * scale);
  if (s.maxShield !== undefined) s.maxShield = Math.round(s.maxShield * scale);
  if (s.maxEnergy !== undefined) s.maxEnergy = s.maxEnergy + 1;
  if (s.miningRate !== undefined) s.miningRate = Number((s.miningRate * scale).toFixed(2));
  if (s.scanRadius !== undefined) s.scanRadius = Math.round(s.scanRadius * 1.18);
  if (s.hullRegen !== undefined) s.hullRegen = Number((s.hullRegen * scale).toFixed(1));
  if (s.contrabandBonus !== undefined) {
    s.contrabandBonus = Number((s.contrabandBonus * 1.2).toFixed(2));
  }
  if (s.stealthReduction !== undefined) {
    s.stealthReduction = Number(Math.min(0.35, s.stealthReduction + 0.04).toFixed(2));
  }

  if (spec.mode === 'tier') {
    part.tier += 1;
    if (/Mk\.\d+/.test(part.name)) {
      part.name = part.name.replace(/Mk\.\d+/, `Mk.${part.tier}`);
    } else {
      part.name = `${part.name} Mk.${part.tier}`;
    }
  } else if (spec.mode === 'rarity') {
    const rIdx = RARITY_UPGRADE_CHAIN.indexOf(part.rarity);
    part.rarity = RARITY_UPGRADE_CHAIN[rIdx + 1];
    if (!part.name.startsWith('Quantum ')) {
      part.name = `Quantum ${part.name}`;
    }
  }

  part.value = Math.round(part.value * 1.35);
  return true;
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
  const storageSlots = techSet.has('ship_hull_frame') ? 2 : 1;
  const utilitySlots = techSet.has('ship_hull_frame') ? 2 : 1;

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

  // Tech bonuses
  if (techSet.has('ship_twin_guns')) maxEnergy += 4;
  if (techSet.has('ship_hull_frame')) maxEnergy += 6;
  if (techSet.has('ship_hyperfuel')) {
    fuelMax *= 1.4;
    fuelRegen *= 1.45;
    maxEnergy += 3;
  }
  if (techSet.has('ship_tri_guns')) maxEnergy += 8;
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
