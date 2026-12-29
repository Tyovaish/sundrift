import type {
  BiomeType,
  CargoEntry,
  CargoManifest,
  ColonyFocus,
  EnemyClass,
  FactionIconId,
  PartSlotType,
  PlayerFaction,
  PlayerShip,
  QualityBuckets,
  Rarity,
  RatedResourceId,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  TechBranch,
  TechNodeDef,
  WeaponArchetype,
} from './types';

export const STATE_VERSION = 4;
export const WORLD_RADIUS = 3800;
export const PLANET_COUNT = 18;

export const BASE_SHIP_MAX_ENERGY = 18;

export interface FactionIconPreset {
  id: FactionIconId;
  label: string;
  tagline: string;
  color: string;
  accentHex: number;
}

export const FACTION_ICON_PRESETS: Record<FactionIconId, FactionIconPreset> = {
  sunburst: {
    id: 'sunburst',
    label: 'Solar Crest',
    tagline: 'Radiant Amber Star',
    color: '#e8a863',
    accentHex: 0xe8a863,
  },
  compass: {
    id: 'compass',
    label: 'Starlight Compass',
    tagline: 'Sage Frontier Rose',
    color: '#7ea88e',
    accentHex: 0x7ea88e,
  },
  anvil: {
    id: 'anvil',
    label: 'Foundry Shield',
    tagline: 'Terracotta Bastion',
    color: '#d46b54',
    accentHex: 0xd46b54,
  },
  phoenix: {
    id: 'phoenix',
    label: 'Drift Wings',
    tagline: 'Dusk-Ice Pinions',
    color: '#88b7c4',
    accentHex: 0x88b7c4,
  },
};

export const FACTION_ICON_LIST: FactionIconId[] = [
  'sunburst',
  'compass',
  'anvil',
  'phoenix',
];

export function createPlayerFaction(
  name: string,
  iconId: FactionIconId,
): PlayerFaction {
  const preset = FACTION_ICON_PRESETS[iconId] ?? FACTION_ICON_PRESETS.sunburst;
  const trimmed = name.trim().slice(0, 24);
  return {
    name: trimmed.length > 0 ? trimmed : 'Solar Vanguard',
    iconId: preset.id,
    color: preset.color,
    accentHex: preset.accentHex,
  };
}

export const QUALITY_ORDER: ResourceQuality[] = ['low', 'normal', 'high'];

export const QUALITY_RANK: Record<ResourceQuality, number> = {
  low: 0,
  normal: 1,
  high: 2,
};

export const QUALITY_META: Record<
  ResourceQuality,
  {
    label: string;
    short: string;
    color: string;
    priceMult: number;
    badgeClass: string;
  }
> = {
  low: {
    label: 'Low',
    short: 'LOW',
    color: '#a9b0c2',
    priceMult: 0.72,
    badgeClass: '',
  },
  normal: {
    label: 'Normal',
    short: 'NRM',
    color: '#7ea88e',
    priceMult: 1.0,
    badgeClass: 'sage',
  },
  high: {
    label: 'High',
    short: 'HIGH',
    color: '#e8a863',
    priceMult: 1.5,
    badgeClass: 'amber',
  },
};

export interface ResourceMeta {
  id: ResourceId;
  name: string;
  short: string;
  basePrice: number;
  raw: boolean;
  rated: boolean;
  contraband: boolean;
  color: string;
}

export const RESOURCES: Record<ResourceId, ResourceMeta> = {
  silica: {
    id: 'silica',
    name: 'Silica Ore',
    short: 'SIL',
    basePrice: 18,
    raw: true,
    rated: true,
    contraband: false,
    color: '#c9a27e',
  },
  helium: {
    id: 'helium',
    name: 'Helium-3',
    short: 'HE3',
    basePrice: 26,
    raw: true,
    rated: true,
    contraband: false,
    color: '#88b7c4',
  },
  aether: {
    id: 'aether',
    name: 'Aether Crystal',
    short: 'AET',
    basePrice: 44,
    raw: true,
    rated: true,
    contraband: false,
    color: '#b88cd8',
  },
  biospice: {
    id: 'biospice',
    name: 'Bio-Spice',
    short: 'BIO',
    basePrice: 34,
    raw: true,
    rated: true,
    contraband: false,
    color: '#7ea88e',
  },
  alloys: {
    id: 'alloys',
    name: 'Refined Alloys',
    short: 'ALY',
    basePrice: 72,
    raw: false,
    rated: true,
    contraband: false,
    color: '#d98c5f',
  },
  relics: {
    id: 'relics',
    name: 'Quantum Relics',
    short: 'QRL',
    basePrice: 98,
    raw: false,
    rated: false,
    contraband: false,
    color: '#f2e7d3',
  },
  contraband: {
    id: 'contraband',
    name: 'Drift Contraband',
    short: 'BLK',
    basePrice: 120,
    raw: false,
    rated: false,
    contraband: true,
    color: '#d46b54',
  },
};

export const RESOURCE_LIST: ResourceId[] = [
  'silica',
  'helium',
  'aether',
  'biospice',
  'alloys',
  'relics',
  'contraband',
];

export const RAW_RESOURCES: RawResourceId[] = [
  'silica',
  'helium',
  'aether',
  'biospice',
];

export const RATED_RESOURCES: RatedResourceId[] = [
  'silica',
  'helium',
  'aether',
  'biospice',
  'alloys',
];

export const COLONY_FOCUSES: Record<
  ColonyFocus,
  { name: string; short: string; desc: string; color: string }
> = {
  harvesting: {
    name: 'Harvesting',
    short: 'Harvest',
    desc: 'Harvest native resources at planet purity (Lv1-2: 1 resource, Lv3: 2 parallel). Stops when storage is full.',
    color: '#7ea88e',
  },
  refining: {
    name: 'Refining',
    short: 'Refining',
    desc: 'Refines mixed base ores into Alloys & purifies Low→Normal (Lv2) and Normal→High (Lv3) for resources only.',
    color: '#e8a863',
  },
  science: {
    name: 'Science',
    short: 'Science',
    desc: 'Synthesizes Quantum Relics from ores & alloys and researches a selected Tech Tree using Quantum Relics.',
    color: '#88b7c4',
  },
  manufacturing: {
    name: 'Manufacturing',
    short: 'Manufacture',
    desc: 'Vaults base & refined resources to build slot-specific Loot Crates (Lv1 Low, Lv2 Normal, Lv3 High).',
    color: '#d46b54',
  },
};

export const COLONY_STORAGE_CAP: Record<number, number> = {
  1: 30,
  2: 65,
  3: 120,
};

export const HARVEST_SLOTS_BY_TIER: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
};

export const FOCUS_SWITCH_BASE_COST = 150; // total = 150 + ring * 75 CR, resets colonyTier to 1

export const SCIENCE_BRANCH_SWITCH_BASE_COST = 120; // total = 120 + ring * 50 CR when changing a Science colony's tech tree focus

export const TECH_BRANCH_ORDER: TechBranch[] = ['colony', 'ship', 'relay'];

export const TECH_BRANCH_META: Record<
  TechBranch,
  { name: string; short: string; desc: string; color: string }
> = {
  colony: {
    name: 'Extraction & Colony',
    short: 'Extraction',
    desc: 'Boosts harvesting yield, automated routes, orbital defenses, refining, and manufacturing.',
    color: '#7ea88e',
  },
  ship: {
    name: 'Ship Systems',
    short: 'Ship',
    desc: 'Unlocks extra weapon, storage, and utility hardpoints, reactor energy, fuel, and advanced probes.',
    color: '#e8a863',
  },
  relay: {
    name: 'Relay & Navigation',
    short: 'Relay',
    desc: 'Expands deep-space sensors, unlocks Subspace Relay warping, faster convoys, and stealth transponders.',
    color: '#88b7c4',
  },
};

export const HARVESTING_MAX_QUALITY: Record<number, ResourceQuality> = {
  1: 'low',
  2: 'normal',
  3: 'high',
};

export const REFINING_MAX_QUALITY: Record<number, ResourceQuality> = {
  1: 'low',
  2: 'normal',
  3: 'high',
};

export const MANUFACTURING_MAX_QUALITY: Record<number, ResourceQuality> = {
  1: 'low',
  2: 'normal',
  3: 'high',
};

export interface HarvestBidSpec {
  id: 'standard' | 'overclocked';
  label: string;
  priceMult: number;
  yieldBonus: number;
  maxChance: number;
}

export const HARVEST_BID_TIERS: Record<'standard' | 'overclocked', HarvestBidSpec> = {
  standard: {
    id: 'standard',
    label: 'Standard',
    priceMult: 1.0,
    yieldBonus: 0,
    maxChance: 0.95,
  },
  overclocked: {
    id: 'overclocked',
    label: 'Overclocked',
    priceMult: 1.6,
    yieldBonus: 0.25,
    maxChance: 0.95,
  },
};

export interface RefiningAlloyRecipe {
  quality: ResourceQuality;
  minColonyTier: number;
  baseRequired: number;
  outputBase: number;
  synergyBonus: number; // +1 extra alloy when 2+ distinct base ore types are combined
}

export const REFINING_ALLOY_RECIPES: Record<ResourceQuality, RefiningAlloyRecipe> = {
  low: {
    quality: 'low',
    minColonyTier: 1,
    baseRequired: 2,
    outputBase: 1,
    synergyBonus: 1,
  },
  normal: {
    quality: 'normal',
    minColonyTier: 2,
    baseRequired: 3,
    outputBase: 1,
    synergyBonus: 1,
  },
  high: {
    quality: 'high',
    minColonyTier: 3,
    baseRequired: 4,
    outputBase: 1,
    synergyBonus: 1,
  },
};

export interface ScienceRelicRecipe {
  quality: ResourceQuality;
  baseRequired: number;
  alloyRequired: number;
  baseChance: number; // higher quality => significantly higher generation likelihood
}

export const SCIENCE_RELIC_SYNTHESIS_RECIPES: Record<ResourceQuality, ScienceRelicRecipe> = {
  low: {
    quality: 'low',
    baseRequired: 2,
    alloyRequired: 1,
    baseChance: 0.25,
  },
  normal: {
    quality: 'normal',
    baseRequired: 2,
    alloyRequired: 1,
    baseChance: 0.55,
  },
  high: {
    quality: 'high',
    baseRequired: 2,
    alloyRequired: 1,
    baseChance: 0.85,
  },
};

export interface QualityUpgradeSpec {
  fromQuality: 'low' | 'normal';
  toQuality: 'normal' | 'high';
  minColonyTier: number;
  inputCount: number; // resource-only cost (0 CR)
}

export const QUALITY_UPGRADE_SPECS: Record<'low' | 'normal', QualityUpgradeSpec> = {
  low: {
    fromQuality: 'low',
    toQuality: 'normal',
    minColonyTier: 2,
    inputCount: 2,
  },
  normal: {
    fromQuality: 'normal',
    toQuality: 'high',
    minColonyTier: 3,
    inputCount: 2,
  },
};

export interface ManufacturingCrateSlotSpec {
  slot: PartSlotType;
  label: string;
  shortLabel: string;
  baseIngredients: Array<{ id: RawResourceId; share: number }>;
  salvageBaseRes: RawResourceId;
}

export const MANUFACTURING_CRATE_SLOTS: Record<PartSlotType, ManufacturingCrateSlotSpec> = {
  weapon: {
    slot: 'weapon',
    label: 'Blaster Crate',
    shortLabel: 'Blaster',
    baseIngredients: [{ id: 'aether', share: 1 }],
    salvageBaseRes: 'aether',
  },
  thruster: {
    slot: 'thruster',
    label: 'Thruster Crate',
    shortLabel: 'Thruster',
    baseIngredients: [{ id: 'helium', share: 1 }],
    salvageBaseRes: 'helium',
  },
  hull: {
    slot: 'hull',
    label: 'Hull Plating Crate',
    shortLabel: 'Hull',
    baseIngredients: [{ id: 'silica', share: 1 }],
    salvageBaseRes: 'silica',
  },
  storage: {
    slot: 'storage',
    label: 'Cargo Bay Crate',
    shortLabel: 'Cargo Bay',
    baseIngredients: [
      { id: 'silica', share: 0.5 },
      { id: 'helium', share: 0.5 },
    ],
    salvageBaseRes: 'silica',
  },
  utility: {
    slot: 'utility',
    label: 'Utility Module Crate',
    shortLabel: 'Utility',
    baseIngredients: [
      { id: 'biospice', share: 0.5 },
      { id: 'aether', share: 0.5 },
    ],
    salvageBaseRes: 'biospice',
  },
};

export const MANUFACTURING_CRATE_SLOT_ORDER: PartSlotType[] = [
  'weapon',
  'thruster',
  'hull',
  'storage',
  'utility',
];

export interface ManufacturingBoxSpec {
  quality: ResourceQuality;
  minColonyTier: number;
  label: string;
  baseCost: number;
  alloyCost: number;
  relicCost: number;
  baseOddsLabel: string;
  relicOddsLabel: string;
}

export const MANUFACTURING_BOX_SPECS: Record<ResourceQuality, ManufacturingBoxSpec> = {
  low: {
    quality: 'low',
    minColonyTier: 1,
    label: 'Low-Grade Crate',
    baseCost: 4,
    alloyCost: 2,
    relicCost: 1,
    baseOddsLabel: '65% Dust · 35% Sage',
    relicOddsLabel: '10% Relic · 45% Sage · 45% Dust',
  },
  normal: {
    quality: 'normal',
    minColonyTier: 2,
    label: 'Normal-Grade Crate',
    baseCost: 4,
    alloyCost: 2,
    relicCost: 2,
    baseOddsLabel: '55% Sage · 45% Amber',
    relicOddsLabel: '24% Relic · 48% Amber · 28% Sage',
  },
  high: {
    quality: 'high',
    minColonyTier: 3,
    label: 'High-Grade Crate',
    baseCost: 4,
    alloyCost: 2,
    relicCost: 3,
    baseOddsLabel: '80% Amber · 20% Relic',
    relicOddsLabel: '48% Relic · 52% Amber',
  },
};

export const RARITY_META: Record<
  Rarity,
  { name: string; color: string; statMult: number; valueMult: number }
> = {
  common: { name: 'Dust', color: '#a9b0c2', statMult: 1.0, valueMult: 1.0 },
  uncommon: { name: 'Sage', color: '#7ea88e', statMult: 1.25, valueMult: 1.6 },
  rare: { name: 'Amber', color: '#e8a863', statMult: 1.55, valueMult: 2.5 },
  relic: { name: 'Relic', color: '#d46b54', statMult: 1.95, valueMult: 4.0 },
};

export const WEAPON_ARCHETYPES: Record<
  WeaponArchetype,
  {
    name: string;
    baseDamage: number;
    baseRate: number;
    range: number;
    speed: number;
    baseEnergy: number;
    color: number;
  }
> = {
  pulse: {
    name: 'Pulse Cannon',
    baseDamage: 14,
    baseRate: 2.8,
    range: 420,
    speed: 680,
    baseEnergy: 4,
    color: 0xe8a863,
  },
  flak: {
    name: 'Scatter Flak',
    baseDamage: 10,
    baseRate: 2.1,
    range: 320,
    speed: 580,
    baseEnergy: 5,
    color: 0xf2e7d3,
  },
  rail: {
    name: 'Amber Railbeam',
    baseDamage: 30,
    baseRate: 1.15,
    range: 540,
    speed: 980,
    baseEnergy: 7,
    color: 0xd46b54,
  },
  missile: {
    name: 'Micro-Missiles',
    baseDamage: 24,
    baseRate: 1.35,
    range: 500,
    speed: 440,
    baseEnergy: 6,
    color: 0x7ea88e,
  },
};

export const BIOME_PALETTES: Record<
  BiomeType,
  { primary: string; secondary: string; accent: string; halo: number }
> = {
  terracotta: { primary: '#c86c52', secondary: '#8f4739', accent: '#eab07c', halo: 0xe8a863 },
  amber_gas: { primary: '#d99a5b', secondary: '#9f653b', accent: '#f0d2a8', halo: 0xf0c987 },
  sage_bio: { primary: '#6e947e', secondary: '#406052', accent: '#b7cca8', halo: 0x7ea88e },
  dusk_ice: { primary: '#7a98a8', secondary: '#45596b', accent: '#d8e4e8', halo: 0x8fb5c7 },
  basalt: { primary: '#776d72', secondary: '#473f47', accent: '#d68265', halo: 0xd46b54 },
};

export const TECH_TREE: TechNodeDef[] = [
  // Extraction & Colony Branch
  {
    id: 'col_drills',
    branch: 'colony',
    name: 'Deep Core Harvesters',
    description: '+35% colony harvesting yield & probability boost.',
    costRelics: 2,
    requires: [],
    tier: 1,
  },
  {
    id: 'col_logistics',
    branch: 'colony',
    name: 'Automated Logistics',
    description: 'Unlocks Automated Trade Routes (+3 maximum active trade routes).',
    costRelics: 3,
    requires: [],
    tier: 1,
  },
  {
    id: 'col_freight_grid',
    branch: 'colony',
    name: 'Sector Freight Grid',
    description: '+2 maximum active trade routes for multi-colony supply chains.',
    costRelics: 5,
    requires: ['col_logistics'],
    tier: 2,
  },
  {
    id: 'col_defense',
    branch: 'colony',
    name: 'Orbital Defense Grid',
    description: 'Colonies gain +60% defense HP, stronger turrets, and tougher defense ships.',
    costRelics: 5,
    requires: ['col_drills'],
    tier: 2,
  },
  {
    id: 'col_refining',
    branch: 'colony',
    name: 'Catalytic Refineries',
    description: '+40% Refining alloy output, faster Quantum Relic synthesis, and +2 max active trade routes.',
    costRelics: 7,
    requires: ['col_logistics'],
    tier: 3,
  },
  {
    id: 'col_manufacturing',
    branch: 'colony',
    name: 'Precision Manufacturing',
    description: 'Manufacturing crates gain +10% bonus rarity odds and +25% vault capacity.',
    costRelics: 9,
    requires: ['col_defense'],
    tier: 3,
  },

  // Ship Branch
  {
    id: 'ship_twin_guns',
    branch: 'ship',
    name: 'Twin Weapon Hardpoint',
    description: 'Unlocks a 2nd Weapon slot and +4 Max Ship Energy.',
    costRelics: 2,
    requires: [],
    tier: 1,
  },
  {
    id: 'ship_hyperfuel',
    branch: 'ship',
    name: 'Hyper-Fuel Refining',
    description: '+40% Hyper-Fuel capacity, +45% fuel regen, and +3 Max Ship Energy.',
    costRelics: 3,
    requires: [],
    tier: 1,
  },
  {
    id: 'ship_hull_frame',
    branch: 'ship',
    name: 'Expanded Reactor Frame',
    description: 'Unlocks 2nd Storage & 2nd Utility slots and +6 Max Ship Energy.',
    costRelics: 5,
    requires: ['ship_twin_guns'],
    tier: 2,
  },
  {
    id: 'ship_probes',
    branch: 'ship',
    name: 'Multi-Spectrum Probes',
    description: 'Probing reveals wider fog and recovers +1 Quantum Relic per surveyed world.',
    costRelics: 5,
    requires: ['ship_hyperfuel'],
    tier: 2,
  },
  {
    id: 'ship_tri_guns',
    branch: 'ship',
    name: 'Tri-Weapon Reactor Core',
    description: 'Unlocks a 3rd Weapon hardpoint and +8 Max Ship Energy.',
    costRelics: 9,
    requires: ['ship_hull_frame'],
    tier: 3,
  },

  // Relay & Map Branch
  {
    id: 'rel_sensors',
    branch: 'relay',
    name: 'Deep Space Sensors',
    description: '+65% Fog-of-War reveal radius around your ship and colonies.',
    costRelics: 2,
    requires: [],
    tier: 1,
  },
  {
    id: 'rel_network',
    branch: 'relay',
    name: 'Subspace Relay Network',
    description: 'Allows building Relay Beacons at colonies to fast-travel across space.',
    costRelics: 4,
    requires: ['rel_sensors'],
    tier: 2,
  },
  {
    id: 'rel_convoys',
    branch: 'relay',
    name: 'Long-Haul Convoys',
    description: '+50% courier speed, +25% supply-chain route yield, and +3 max active trade routes.',
    costRelics: 7,
    requires: ['rel_network'],
    tier: 3,
  },
  {
    id: 'rel_stealth',
    branch: 'relay',
    name: 'Stealth Transponders',
    description: '-50% Bandit/Mercenary ambush chance & +15% Contraband value.',
    costRelics: 8,
    requires: ['rel_network'],
    tier: 3,
  },
];

export const PROBE_COST = 45;
export const RELAY_BUILD_COST = 240;
export const RELAY_WARP_FUEL_COST = 25;
export const BASE_MAX_ROUTES = 0;
export const ESCORT_CLEAR_COST = 140;

export const MIN_STEALTH_FACTOR = 0.35;

export const ENEMY_CLASS_VISION: Record<EnemyClass, number> = {
  scout: 235,
  pack: 260,
  standard: 285,
  dreadnought: 345,
};

export interface PlanetDefenseLevelSpec {
  level: number;
  label: string;
  credits: number;
  alloys: number;
  relics: number;
  bonusHp: number;
  turretRangeMult: number;
  turretDamage: number;
  turretCooldown: number;
  bolts: number;
  deploysFriendlyMines: boolean;
  defenseShips: number;
}

export const PLANET_DEFENSE_LEVELS: Record<number, PlanetDefenseLevelSpec> = {
  0: {
    level: 0,
    label: 'Unarmed Outpost',
    credits: 0,
    alloys: 0,
    relics: 0,
    bonusHp: 0,
    turretRangeMult: 0,
    turretDamage: 0,
    turretCooldown: 99,
    bolts: 0,
    deploysFriendlyMines: false,
    defenseShips: 0,
  },
  1: {
    level: 1,
    label: 'Orbital Auto-Turrets',
    credits: 140,
    alloys: 2,
    relics: 0,
    bonusHp: 75,
    turretRangeMult: 1.9,
    turretDamage: 18,
    turretCooldown: 1.05,
    bolts: 1,
    deploysFriendlyMines: false,
    defenseShips: 0,
  },
  2: {
    level: 2,
    label: 'Twin Defense Batteries',
    credits: 280,
    alloys: 5,
    relics: 0,
    bonusHp: 165,
    turretRangeMult: 2.25,
    turretDamage: 24,
    turretCooldown: 0.85,
    bolts: 2,
    deploysFriendlyMines: false,
    defenseShips: 0,
  },
  3: {
    level: 3,
    label: 'Defense Interceptor + Mines',
    credits: 460,
    alloys: 8,
    relics: 2,
    bonusHp: 280,
    turretRangeMult: 2.6,
    turretDamage: 30,
    turretCooldown: 0.7,
    bolts: 2,
    deploysFriendlyMines: true,
    defenseShips: 1,
  },
  4: {
    level: 4,
    label: 'Heavy Escort Squadron (2 Ships)',
    credits: 720,
    alloys: 14,
    relics: 4,
    bonusHp: 420,
    turretRangeMult: 2.9,
    turretDamage: 36,
    turretCooldown: 0.6,
    bolts: 2,
    deploysFriendlyMines: true,
    defenseShips: 2,
  },
};

export const MINE_DEFAULTS = {
  triggerRadius: 95,
  blastRadius: 132,
  maxFuse: 2.8,
  baseHp: 24,
  baseDamage: 26,
  replenishPeriod: 45,
};

export function emptyBuckets(): QualityBuckets {
  return { low: 0, normal: 0, high: 0 };
}

export function emptyCargo(): CargoManifest {
  return {
    silica: emptyBuckets(),
    helium: emptyBuckets(),
    aether: emptyBuckets(),
    biospice: emptyBuckets(),
    alloys: emptyBuckets(),
    relics: 0,
    contraband: 0,
  };
}

export function cloneCargo(manifest: CargoManifest): CargoManifest {
  return {
    silica: { ...manifest.silica },
    helium: { ...manifest.helium },
    aether: { ...manifest.aether },
    biospice: { ...manifest.biospice },
    alloys: { ...manifest.alloys },
    relics: manifest.relics,
    contraband: manifest.contraband,
  };
}

export function isRatedResource(id: ResourceId): id is RatedResourceId {
  return id !== 'relics' && id !== 'contraband';
}

export function getResourceCount(
  manifest: CargoManifest,
  id: ResourceId,
  quality?: ResourceQuality,
): number {
  if (!isRatedResource(id)) {
    return manifest[id] ?? 0;
  }
  const b = manifest[id];
  if (!b) return 0;
  if (quality) return b[quality] ?? 0;
  return (b.low ?? 0) + (b.normal ?? 0) + (b.high ?? 0);
}

export function getResourceCountAtLeastQuality(
  manifest: CargoManifest,
  id: ResourceId,
  minQuality?: ResourceQuality,
): number {
  if (!isRatedResource(id) || !minQuality) {
    return getResourceCount(manifest, id);
  }
  const minRank = QUALITY_RANK[minQuality];
  const b = manifest[id];
  if (!b) return 0;
  let total = 0;
  for (const q of QUALITY_ORDER) {
    if (QUALITY_RANK[q] >= minRank) {
      total += b[q] ?? 0;
    }
  }
  return total;
}

export function addCargo(
  manifest: CargoManifest,
  id: ResourceId,
  amount: number,
  quality: ResourceQuality = 'normal',
): void {
  const qty = Math.floor(amount);
  if (qty <= 0) return;
  if (!isRatedResource(id)) {
    manifest[id] = (manifest[id] ?? 0) + qty;
    return;
  }
  manifest[id][quality] = (manifest[id][quality] ?? 0) + qty;
}

export function removeCargo(
  manifest: CargoManifest,
  id: ResourceId,
  amount: number,
  quality?: ResourceQuality,
  minQuality?: ResourceQuality,
): number {
  let remaining = Math.floor(amount);
  if (remaining <= 0) return 0;

  if (!isRatedResource(id)) {
    const avail = manifest[id] ?? 0;
    const take = Math.min(avail, remaining);
    manifest[id] = avail - take;
    return take;
  }

  const b = manifest[id];
  if (quality) {
    const avail = b[quality] ?? 0;
    const take = Math.min(avail, remaining);
    b[quality] = avail - take;
    return take;
  }

  // Consume lowest eligible quality first (to preserve player's High quality when any quality is accepted)
  let removed = 0;
  const minRank = minQuality ? QUALITY_RANK[minQuality] : 0;
  for (const q of QUALITY_ORDER) {
    if (QUALITY_RANK[q] < minRank) continue;
    if (remaining <= 0) break;
    const avail = b[q] ?? 0;
    if (avail <= 0) continue;
    const take = Math.min(avail, remaining);
    b[q] = avail - take;
    removed += take;
    remaining -= take;
  }
  return removed;
}

export function getCargoUsed(cargo: CargoManifest): number {
  let total = 0;
  for (const id of RATED_RESOURCES) {
    const b = cargo[id];
    if (b) {
      total += (b.low ?? 0) + (b.normal ?? 0) + (b.high ?? 0);
    }
  }
  total += (cargo.relics ?? 0) + (cargo.contraband ?? 0);
  return total;
}

export function getPlayerCargoUsed(player: Pick<PlayerShip, 'cargo' | 'inventory'>): number {
  return getCargoUsed(player.cargo) + (player.inventory?.length ?? 0);
}

export function listCargoEntries(cargo: CargoManifest): CargoEntry[] {
  const entries: CargoEntry[] = [];
  for (const id of RATED_RESOURCES) {
    const b = cargo[id];
    if (!b) continue;
    for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
      if ((b[q] ?? 0) > 0) {
        entries.push({ id, quality: q, amount: b[q] });
      }
    }
  }
  if ((cargo.relics ?? 0) > 0) {
    entries.push({ id: 'relics', amount: cargo.relics });
  }
  if ((cargo.contraband ?? 0) > 0) {
    entries.push({ id: 'contraband', amount: cargo.contraband });
  }
  return entries;
}

export function minQuality(a: ResourceQuality, b: ResourceQuality): ResourceQuality {
  return QUALITY_RANK[a] <= QUALITY_RANK[b] ? a : b;
}

export function highestQualityAvailable(
  manifest: CargoManifest,
  id: RatedResourceId,
  maxQ: ResourceQuality = 'high',
): ResourceQuality | null {
  const b = manifest[id];
  if (!b) return null;
  const maxRank = QUALITY_RANK[maxQ];
  for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
    if (QUALITY_RANK[q] <= maxRank && (b[q] ?? 0) > 0) {
      return q;
    }
  }
  // If only higher quality than maxQ exists, allow using it (capped at maxQ on output)
  for (const q of ['low', 'normal', 'high'] as ResourceQuality[]) {
    if ((b[q] ?? 0) > 0) return q;
  }
  return null;
}
