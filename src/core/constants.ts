import type {
  BiomeType,
  ColonyFocus,
  EnemyClass,
  FactionId,
  Rarity,
  ResourceId,
  TechNodeDef,
  WeaponArchetype,
} from './types';

export const STATE_VERSION = 3;
export const WORLD_RADIUS = 3800;
export const PLANET_COUNT = 18;

export const BASE_SHIP_MAX_ENERGY = 18;

export interface FactionMeta {
  id: FactionId;
  name: string;
  tagline: string;
  ideology: string;
  color: string;
  accentHex: number;
  perks: string[];
  colonizeCostMult: number;
  probeCostMult: number;
  extractSpeedMult: number;
  extractYieldMult: number;
  weaponDamageMult: number;
  scienceRefiningMult: number;
  contrabandProfitMult: number;
  bountyRewardMult: number;
  lootRarityBonus: number;
  speedMult: number;
  canStripMine: boolean;
  epilogue: string;
}

export const FACTIONS: Record<FactionId, FactionMeta> = {
  solstice: {
    id: 'solstice',
    name: 'Solstice Accord',
    tagline: 'Peaceful Progress & Science',
    ideology: 'Unite the frontier through science, clean refining, and peaceful colonization.',
    color: '#7ea88e',
    accentHex: 0x7ea88e,
    perks: [
      '-35% planet colonization cost & -25% probe cost',
      '+30% Science & Refining colony output',
      'Enhanced Diplomatic Assimilation of rival worlds',
    ],
    colonizeCostMult: 0.65,
    probeCostMult: 0.75,
    extractSpeedMult: 1.0,
    extractYieldMult: 1.0,
    weaponDamageMult: 1.0,
    scienceRefiningMult: 1.3,
    contrabandProfitMult: 1.0,
    bountyRewardMult: 1.0,
    lootRarityBonus: 0.0,
    speedMult: 1.0,
    canStripMine: false,
    epilogue:
      'Under the quiet banner of the Solstice Accord, all eighteen worlds now share open supply chains, glowing relay towers, and a lasting golden dusk.',
  },
  meridian: {
    id: 'meridian',
    name: 'Iron Meridian',
    tagline: 'Total Extraction & Manufacturing',
    ideology: 'Harvest every core, ignite every refinery, and manufacture unstoppable gear.',
    color: '#d46b54',
    accentHex: 0xd46b54,
    perks: [
      '+35% colony extraction speed & +25% ore yield',
      'Unlock Strip-Mine action on owned worlds for massive bursts',
      '+20% weapon & planetary siege damage',
    ],
    colonizeCostMult: 1.0,
    probeCostMult: 1.0,
    extractSpeedMult: 1.35,
    extractYieldMult: 1.25,
    weaponDamageMult: 1.2,
    scienceRefiningMult: 1.0,
    contrabandProfitMult: 1.0,
    bountyRewardMult: 1.0,
    lootRarityBonus: 0.06,
    speedMult: 0.96,
    canStripMine: true,
    epilogue:
      'The refineries and foundries of Iron Meridian burn across every horizon. Every vein has been tapped, every supply chain linked, and the entire frontier answers to your fleet.',
  },
  vesper: {
    id: 'vesper',
    name: 'Vesper Freebooters',
    tagline: 'Mercenary Smugglers & Bounties',
    ideology: 'Rule the drift through black-market networks, fast hulls, and paid contracts.',
    color: '#e8a863',
    accentHex: 0xe8a863,
    perks: [
      '+35% profit on Black-Market Contraband',
      '+40% Bounty payouts & +15% Rare/Relic loot odds',
      '+15% Hyper-Fuel speed & stealthier smuggling runs',
    ],
    colonizeCostMult: 0.9,
    probeCostMult: 0.9,
    extractSpeedMult: 1.05,
    extractYieldMult: 1.0,
    weaponDamageMult: 1.08,
    scienceRefiningMult: 0.95,
    contrabandProfitMult: 1.35,
    bountyRewardMult: 1.4,
    lootRarityBonus: 0.15,
    speedMult: 1.15,
    canStripMine: false,
    epilogue:
      'Every port, relay, and shadow lane now flies the Vesper lantern. Legal freight and midnight contraband alike pay tribute to the Freebooter syndicate.',
  },
};

export interface ResourceMeta {
  id: ResourceId;
  name: string;
  short: string;
  basePrice: number;
  raw: boolean;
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
    contraband: false,
    color: '#c9a27e',
  },
  helium: {
    id: 'helium',
    name: 'Helium-3',
    short: 'HE3',
    basePrice: 26,
    raw: true,
    contraband: false,
    color: '#88b7c4',
  },
  aether: {
    id: 'aether',
    name: 'Aether Crystal',
    short: 'AET',
    basePrice: 44,
    raw: true,
    contraband: false,
    color: '#e5b878',
  },
  biospice: {
    id: 'biospice',
    name: 'Bio-Spice',
    short: 'BIO',
    basePrice: 34,
    raw: true,
    contraband: false,
    color: '#7ea88e',
  },
  alloys: {
    id: 'alloys',
    name: 'Refined Alloys',
    short: 'ALY',
    basePrice: 72,
    raw: false,
    contraband: false,
    color: '#d98c5f',
  },
  relics: {
    id: 'relics',
    name: 'Quantum Relics',
    short: 'QRL',
    basePrice: 98,
    raw: false,
    contraband: false,
    color: '#f2e7d3',
  },
  contraband: {
    id: 'contraband',
    name: 'Drift Contraband',
    short: 'BLK',
    basePrice: 120,
    raw: false,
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

export const RAW_RESOURCES: ('silica' | 'helium' | 'aether' | 'biospice')[] = [
  'silica',
  'helium',
  'aether',
  'biospice',
];

export const COLONY_FOCUSES: Record<
  ColonyFocus,
  { name: string; short: string; desc: string; color: string }
> = {
  extraction: {
    name: 'Resource Extraction',
    short: 'Extract',
    desc: 'Collects native raw ores & gases over time. Fly by to pick up cargo or route to Refining.',
    color: '#c9a27e',
  },
  refining: {
    name: 'Refining',
    short: 'Refining',
    desc: 'Processes raw ores into Refined Alloys. Best fed by Extraction routes and routed into Manufacturing.',
    color: '#e8a863',
  },
  science: {
    name: 'Science',
    short: 'Science',
    desc: 'Generates Research Points (RP) for Tech Trees and synthesizes Quantum Relics.',
    color: '#88b7c4',
  },
  manufacturing: {
    name: 'Manufacturing',
    short: 'Manufacture',
    desc: 'Produces superior weapons & ship equipment to buy on-planet. Best quality when fed by Refining routes.',
    color: '#d46b54',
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
  // Colony Branch
  {
    id: 'col_drills',
    branch: 'colony',
    name: 'Deep Core Drills',
    description: '+35% colony resource extraction & passive stockpile rate.',
    costRp: 25,
    costCredits: 180,
    requires: [],
    tier: 1,
  },
  {
    id: 'col_logistics',
    branch: 'colony',
    name: 'Automated Logistics',
    description: '+2 maximum active Trade, Refining & Manufacturing routes.',
    costRp: 45,
    costCredits: 320,
    requires: ['col_drills'],
    tier: 2,
  },
  {
    id: 'col_defense',
    branch: 'colony',
    name: 'Orbital Defense Grid',
    description: 'Colonies gain +60% defense HP and stronger turrets.',
    costRp: 65,
    costCredits: 480,
    requires: ['col_drills'],
    tier: 2,
  },
  {
    id: 'col_refining',
    branch: 'colony',
    name: 'Catalytic Refineries',
    description: '+40% Refining alloy output & faster Diplomatic Assimilation.',
    costRp: 85,
    costCredits: 600,
    requires: ['col_logistics'],
    tier: 3,
  },
  {
    id: 'col_manufacturing',
    branch: 'colony',
    name: 'Precision Manufacturing',
    description: 'Manufacturing colonies stock higher-rarity weapons & equipment 40% faster.',
    costRp: 110,
    costCredits: 820,
    requires: ['col_defense'],
    tier: 3,
  },

  // Ship Branch
  {
    id: 'ship_twin_guns',
    branch: 'ship',
    name: 'Twin Weapon Hardpoint',
    description: 'Unlocks a 2nd Weapon slot and +4 Max Ship Energy.',
    costRp: 30,
    costCredits: 220,
    requires: [],
    tier: 1,
  },
  {
    id: 'ship_hull_frame',
    branch: 'ship',
    name: 'Expanded Reactor Frame',
    description: 'Unlocks 2nd Storage & 2nd Utility slots and +6 Max Ship Energy.',
    costRp: 50,
    costCredits: 360,
    requires: ['ship_twin_guns'],
    tier: 2,
  },
  {
    id: 'ship_hyperfuel',
    branch: 'ship',
    name: 'Hyper-Fuel Refining',
    description: '+40% Hyper-Fuel capacity, +45% fuel regen, and +3 Max Ship Energy.',
    costRp: 55,
    costCredits: 380,
    requires: [],
    tier: 1,
  },
  {
    id: 'ship_probes',
    branch: 'ship',
    name: 'Multi-Spectrum Probes',
    description: 'Probing reveals wider fog and grants +15 bonus RP per world.',
    costRp: 75,
    costCredits: 520,
    requires: ['ship_hyperfuel'],
    tier: 2,
  },
  {
    id: 'ship_tri_guns',
    branch: 'ship',
    name: 'Tri-Weapon Reactor Core',
    description: 'Unlocks a 3rd Weapon hardpoint and +8 Max Ship Energy.',
    costRp: 120,
    costCredits: 950,
    requires: ['ship_hull_frame'],
    tier: 3,
  },

  // Relay & Map Branch
  {
    id: 'rel_sensors',
    branch: 'relay',
    name: 'Deep Space Sensors',
    description: '+65% Fog-of-War reveal radius around your ship and colonies.',
    costRp: 25,
    costCredits: 160,
    requires: [],
    tier: 1,
  },
  {
    id: 'rel_network',
    branch: 'relay',
    name: 'Subspace Relay Network',
    description: 'Allows building Relay Beacons at colonies to fast-travel across space.',
    costRp: 55,
    costCredits: 420,
    requires: ['rel_sensors'],
    tier: 2,
  },
  {
    id: 'rel_convoys',
    branch: 'relay',
    name: 'Long-Haul Convoys',
    description: '+50% courier speed & +25% supply-chain route yield.',
    costRp: 80,
    costCredits: 580,
    requires: ['rel_network'],
    tier: 3,
  },
  {
    id: 'rel_stealth',
    branch: 'relay',
    name: 'Stealth Transponders',
    description: '-50% Bandit/Mercenary ambush chance & +15% Contraband value.',
    costRp: 95,
    costCredits: 700,
    requires: ['rel_network'],
    tier: 3,
  },
];

export const PROBE_COST = 45;
export const RELAY_BUILD_COST = 240;
export const RELAY_WARP_FUEL_COST = 25;
export const BASE_MAX_ROUTES = 3;
export const ESCORT_CLEAR_COST = 140;

export const MIN_STEALTH_FACTOR = 0.35;

export const ENEMY_CLASS_VISION: Record<EnemyClass, number> = {
  scout: 255,
  pack: 280,
  standard: 310,
  dreadnought: 365,
};

export interface PlanetDefenseLevelSpec {
  level: number;
  label: string;
  credits: number;
  alloys: number;
  bonusHp: number;
  turretRangeMult: number;
  turretDamage: number;
  turretCooldown: number;
  bolts: number;
  deploysFriendlyMines: boolean;
}

export const PLANET_DEFENSE_LEVELS: Record<number, PlanetDefenseLevelSpec> = {
  0: {
    level: 0,
    label: 'Unarmed Outpost',
    credits: 0,
    alloys: 0,
    bonusHp: 0,
    turretRangeMult: 0,
    turretDamage: 0,
    turretCooldown: 99,
    bolts: 0,
    deploysFriendlyMines: false,
  },
  1: {
    level: 1,
    label: 'Orbital Auto-Turrets',
    credits: 140,
    alloys: 2,
    bonusHp: 75,
    turretRangeMult: 1.9,
    turretDamage: 18,
    turretCooldown: 1.05,
    bolts: 1,
    deploysFriendlyMines: false,
  },
  2: {
    level: 2,
    label: 'Twin Defense Batteries',
    credits: 280,
    alloys: 5,
    bonusHp: 165,
    turretRangeMult: 2.25,
    turretDamage: 24,
    turretCooldown: 0.85,
    bolts: 2,
    deploysFriendlyMines: false,
  },
  3: {
    level: 3,
    label: 'Citadel Grid + Mines',
    credits: 460,
    alloys: 9,
    bonusHp: 280,
    turretRangeMult: 2.6,
    turretDamage: 30,
    turretCooldown: 0.7,
    bolts: 2,
    deploysFriendlyMines: true,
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

export function emptyCargo(): Record<ResourceId, number> {
  return {
    silica: 0,
    helium: 0,
    aether: 0,
    biospice: 0,
    alloys: 0,
    relics: 0,
    contraband: 0,
  };
}
