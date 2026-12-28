import type {
  BiomeType,
  ColonyFocus,
  FactionId,
  Rarity,
  ResourceId,
  TechNodeDef,
  WeaponArchetype,
} from './types';

export const STATE_VERSION = 1;
export const WORLD_RADIUS = 3800;
export const PLANET_COUNT = 18;

export interface FactionMeta {
  id: FactionId;
  name: string;
  tagline: string;
  ideology: string;
  color: string;
  accentHex: number;
  perks: string[];
  colonizeCostMult: number;
  extractSpeedMult: number;
  extractYieldMult: number;
  weaponDamageMult: number;
  scienceCultureMult: number;
  contrabandProfitMult: number;
  bountyRewardMult: number;
  lootRarityBonus: number;
  speedMult: number;
  freeProbes: boolean;
  canStripMine: boolean;
  epilogue: string;
}

export const FACTIONS: Record<FactionId, FactionMeta> = {
  solstice: {
    id: 'solstice',
    name: 'Solstice Accord',
    tagline: 'Peaceful Progress & Harmony',
    ideology: 'Unite the frontier through science, culture, and peaceful colonization.',
    color: '#7ea88e',
    accentHex: 0x7ea88e,
    perks: [
      '-35% planet colonization cost & free probes',
      '+30% Science & Culture colony production',
      'Enhanced Diplomatic Assimilation of rival worlds',
    ],
    colonizeCostMult: 0.65,
    extractSpeedMult: 1.0,
    extractYieldMult: 1.0,
    weaponDamageMult: 1.0,
    scienceCultureMult: 1.3,
    contrabandProfitMult: 1.0,
    bountyRewardMult: 1.0,
    lootRarityBonus: 0.0,
    speedMult: 1.0,
    freeProbes: true,
    canStripMine: false,
    epilogue:
      'Under the quiet banner of the Solstice Accord, all eighteen worlds now share open trade lanes, glowing relay towers, and a lasting golden dusk.',
  },
  meridian: {
    id: 'meridian',
    name: 'Iron Meridian',
    tagline: 'Total Extraction & Industry',
    ideology: 'Harvest every core, ignite every foundry, and forge an unbreakable sector.',
    color: '#d46b54',
    accentHex: 0xd46b54,
    perks: [
      '+45% orbital extraction speed & +25% ore yield',
      'Unlock Strip-Mine action for massive resource bursts',
      '+20% weapon & planetary siege damage',
    ],
    colonizeCostMult: 1.0,
    extractSpeedMult: 1.45,
    extractYieldMult: 1.25,
    weaponDamageMult: 1.2,
    scienceCultureMult: 1.0,
    contrabandProfitMult: 1.0,
    bountyRewardMult: 1.0,
    lootRarityBonus: 0.05,
    speedMult: 0.96,
    freeProbes: false,
    canStripMine: true,
    epilogue:
      'The smelters of Iron Meridian burn across every horizon. Every vein has been tapped, every forge linked, and the entire frontier answers to your fleet.',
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
    extractSpeedMult: 1.05,
    extractYieldMult: 1.0,
    weaponDamageMult: 1.08,
    scienceCultureMult: 0.95,
    contrabandProfitMult: 1.35,
    bountyRewardMult: 1.4,
    lootRarityBonus: 0.15,
    speedMult: 1.15,
    freeProbes: false,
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
    name: 'Alloy Parts',
    short: 'ALY',
    basePrice: 68,
    raw: false,
    contraband: false,
    color: '#d98c5f',
  },
  relics: {
    id: 'relics',
    name: 'Quantum Relics',
    short: 'QRL',
    basePrice: 95,
    raw: false,
    contraband: false,
    color: '#f2e7d3',
  },
  contraband: {
    id: 'contraband',
    name: 'Drift Contraband',
    short: 'BLK',
    basePrice: 118,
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
    desc: 'Harvests native raw ores & gases into planetary stockpile and feeds routes.',
    color: '#c9a27e',
  },
  industrial: {
    name: 'Industrialization',
    short: 'Industry',
    desc: 'Refines raw resources into Alloy Parts and fabricates loot-style ship parts.',
    color: '#d46b54',
  },
  science: {
    name: 'Science',
    short: 'Science',
    desc: 'Generates Research Points (RP) and synthesizes Quantum Relics.',
    color: '#88b7c4',
  },
  culture: {
    name: 'Culture',
    short: 'Culture',
    desc: 'Earns passive Credits, boosts trade margins, deters raids, and aids assimilation.',
    color: '#7ea88e',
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
  { name: string; baseDamage: number; baseRate: number; range: number; speed: number; color: number }
> = {
  pulse: {
    name: 'Pulse Cannon',
    baseDamage: 14,
    baseRate: 2.8,
    range: 420,
    speed: 680,
    color: 0xe8a863,
  },
  flak: {
    name: 'Scatter Flak',
    baseDamage: 10,
    baseRate: 2.1,
    range: 320,
    speed: 580,
    color: 0xf2e7d3,
  },
  rail: {
    name: 'Amber Railbeam',
    baseDamage: 30,
    baseRate: 1.15,
    range: 540,
    speed: 980,
    color: 0xd46b54,
  },
  missile: {
    name: 'Micro-Missiles',
    baseDamage: 24,
    baseRate: 1.35,
    range: 500,
    speed: 440,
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
    description: '+35% planetary extraction & colony mining output.',
    costRp: 25,
    costCredits: 180,
    requires: [],
    tier: 1,
  },
  {
    id: 'col_logistics',
    branch: 'colony',
    name: 'Automated Logistics',
    description: '+2 maximum active Trade & Manufacturing routes.',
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
    id: 'col_culture',
    branch: 'colony',
    name: 'Cultural Broadcasts',
    description: 'Doubles Diplomatic Assimilation speed & +25% Culture income.',
    costRp: 85,
    costCredits: 600,
    requires: ['col_logistics'],
    tier: 3,
  },
  {
    id: 'col_foundry',
    branch: 'colony',
    name: 'Overdrive Foundries',
    description: 'Industrial colonies craft higher-rarity ship parts 40% faster.',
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
    description: 'Unlocks a 2nd Weapon slot on your ship chassis.',
    costRp: 30,
    costCredits: 220,
    requires: [],
    tier: 1,
  },
  {
    id: 'ship_hull_frame',
    branch: 'ship',
    name: 'Expanded Hull Frame',
    description: 'Unlocks a 2nd Storage slot and a 2nd Utility slot.',
    costRp: 50,
    costCredits: 360,
    requires: ['ship_twin_guns'],
    tier: 2,
  },
  {
    id: 'ship_hyperfuel',
    branch: 'ship',
    name: 'Hyper-Fuel Refining',
    description: '+40% Hyper-Fuel capacity and +45% fuel recharge speed.',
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
    name: 'Tri-Weapon Array',
    description: 'Unlocks a 3rd Weapon hardpoint for maximum broadside firepower.',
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
    description: '+50% Trade/Manufacturing courier speed & +25% route payout.',
    costRp: 80,
    costCredits: 580,
    requires: ['rel_network'],
    tier: 3,
  },
  {
    id: 'rel_stealth',
    branch: 'relay',
    name: 'Stealth Transponders',
    description: '-50% Bandit/Smuggler route ambush frequency & +15% Contraband value.',
    costRp: 95,
    costCredits: 700,
    requires: ['rel_network'],
    tier: 3,
  },
];

export const PROBE_COST = 35;
export const RELAY_BUILD_COST = 240;
export const RELAY_WARP_FUEL_COST = 25;
export const BASE_MAX_ROUTES = 3;
export const ESCORT_CLEAR_COST = 140;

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
