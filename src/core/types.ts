export type PlayerId = string;

export type FactionId = 'solstice' | 'meridian' | 'vesper';

export type OwnerFactionId = FactionId | 'neutral' | 'bandit';

export type ResourceId =
  | 'silica'
  | 'helium'
  | 'aether'
  | 'biospice'
  | 'alloys'
  | 'relics'
  | 'contraband';

export type ColonyFocus = 'extraction' | 'refining' | 'science' | 'manufacturing';

export type BiomeType = 'terracotta' | 'amber_gas' | 'sage_bio' | 'dusk_ice' | 'basalt';

export type PartSlotType = 'weapon' | 'storage' | 'thruster' | 'hull' | 'utility';

export type WeaponArchetype = 'pulse' | 'flak' | 'rail' | 'missile';

export type Rarity = 'common' | 'uncommon' | 'rare' | 'relic';

export interface Vec2 {
  x: number;
  y: number;
}

export interface PartModifiers {
  damage?: number;
  fireRate?: number; // shots per second
  range?: number;
  projectileSpeed?: number;
  cargoCapacity?: number;
  speedBonus?: number;
  boostBonus?: number;
  fuelCapacity?: number;
  fuelRegen?: number;
  maxHp?: number;
  maxShield?: number;
  maxEnergy?: number;
  miningRate?: number;
  scanRadius?: number;
  hullRegen?: number;
  contrabandBonus?: number;
  stealthReduction?: number; // 0..0.35 fractional reduction to enemy detection radius
}

export interface ShipPart {
  id: string;
  name: string;
  slot: PartSlotType;
  rarity: Rarity;
  tier: number; // 1..4
  energyCost: number;
  weaponArchetype?: WeaponArchetype;
  stats: PartModifiers;
  affixLabel?: string;
  value: number; // credit value
}

export interface EquippedLoadout {
  weapon: (ShipPart | null)[];
  storage: (ShipPart | null)[];
  thruster: (ShipPart | null)[];
  hull: (ShipPart | null)[];
  utility: (ShipPart | null)[];
}

export interface ShipInputState {
  moveX: number; // -1..1
  moveY: number; // -1..1
  boost: boolean;
  focusEnemyId: string | null;
}

export interface ComputedShipStats {
  maxHp: number;
  maxShield: number;
  maxEnergy: number;
  usedEnergy: number;
  hullRegen: number;
  speed: number;
  boostSpeed: number;
  fuelMax: number;
  fuelRegen: number;
  cargoCapacity: number;
  miningRate: number;
  scanRadius: number;
  contrabandBonus: number;
  stealthFactor: number; // 0.35..1.0 multiplier on enemy visionRadius
  weapons: ShipPart[];
  weaponSlots: number;
  storageSlots: number;
  utilitySlots: number;
}

export interface PlayerShip {
  id: PlayerId;
  callsign: string;
  faction: FactionId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  shield: number;
  shieldCooldown: number;
  fuel: number;
  credits: number;
  researchPoints: number;
  cargo: Record<ResourceId, number>;
  loadout: EquippedLoadout;
  inventory: ShipPart[];
  input: ShipInputState;
  weaponCooldowns: number[];
  extractingPlanetId: string | null; // active drive-by colony cargo pickup planet
  extractAccumulator: number;
  mercenaryHeat: number; // 0..1 elevated by colony drive-by cargo pickups
  alive: boolean;
  respawnTimer: number;
  lastDeathLostCargo: Record<ResourceId, number> | null;
  lastDeathLostEquipment: ShipPart[];
  deathModalPending: boolean;
  stats: {
    enemiesDestroyed: number;
    bountiesClaimed: number;
    planetsColonized: number;
    creditsEarned: number;
    deaths: number;
  };
}

export interface Planet {
  id: string;
  name: string;
  ring: number; // 1..4
  biome: BiomeType;
  x: number;
  y: number;
  radius: number;
  orbitRadius: number;
  discovered: boolean;
  probed: boolean;
  owner: OwnerFactionId;
  focus: ColonyFocus;
  colonyTier: number; // 1..3
  defenseLevel: number; // 0..3 per-planet defense investment
  defenseHp: number;
  maxDefenseHp: number;
  turretCooldown: number;
  mineReplenishTimer: number;
  hasRelay: boolean;
  assimilationProgress: number; // 0..100 for diplomatic conversion
  stripMined: boolean;
  richness: Record<'silica' | 'helium' | 'aether' | 'biospice', number>; // 0..1
  stockpile: Record<ResourceId, number>;
  productionTimer: number;
  craftTimer: number;
  supplyBonus: number; // 0..2 boosted by Extraction->Refining->Manufacturing supply chain
  shopParts: ShipPart[];
  hasRuins: boolean;
  ruinsClaimed: boolean;
}

export interface Station {
  id: string;
  name: string;
  ring: number;
  x: number;
  y: number;
  radius: number;
  orbitRadius: number;
  discovered: boolean;
  isBlackMarket: boolean;
  hasRelay: boolean;
  shopParts: ShipPart[];
}

export type EnemyKind = 'bandit' | 'smuggler' | 'patrol' | 'bounty' | 'trader' | 'mercenary';

export type EnemyClass = 'standard' | 'scout' | 'pack' | 'dreadnought';

export type EnemyAiState = 'patrol' | 'chasing' | 'returning';

export type ShipDisposition = 'friendly' | 'neutral' | 'hostile';

export interface EnemyBreakablePart {
  id: string;
  label: string;
  offsetX: number;
  offsetY: number;
  hpThreshold: number; // 0..1 fraction of maxHp at which piece breaks off
  broken: boolean;
  effect: 'damage' | 'missile' | 'aoe_shield' | 'speed';
}

export interface EnemyShip {
  id: string;
  name: string;
  kind: EnemyKind;
  enemyClass: EnemyClass;
  weaponArchetype: WeaponArchetype;
  faction: OwnerFactionId;
  disposition: ShipDisposition;
  provoked: boolean;
  aiState: EnemyAiState;
  visionRadius: number;
  loseInterestTimer: number;
  disengageCooldown: number;
  squadId?: string;
  contrabandScanner?: boolean;
  contrabandAggro?: boolean;
  aoeShieldRadius?: number;
  aoeShieldDps?: number;
  aoeTickAccum?: number;
  breakableParts?: EnemyBreakablePart[];
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  shieldCooldown: number;
  speed: number;
  damage: number;
  range: number;
  fireRate: number;
  fireCooldown: number;
  tier: number;
  homeX: number;
  homeY: number;
  destX?: number;
  destY?: number;
  routeRaidId?: string;
  bountyQuestId?: string;
  stolenCargo: Partial<Record<ResourceId, number>>;
}

export interface SpaceMine {
  id: string;
  planetId: string;
  owner: OwnerFactionId;
  orbitAngle: number;
  orbitRadius: number;
  orbitSpeed: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  triggerRadius: number;
  blastRadius: number;
  damage: number;
  armed: boolean;
  fuseTimer: number;
  maxFuse: number;
}

export interface Projectile {
  id: string;
  ownerId: string;
  fromPlayer: boolean;
  fromFriendlyPlanet?: boolean;
  faction: OwnerFactionId;
  archetype: WeaponArchetype;
  x: number;
  y: number;
  vx: number;
  vy: number;
  damage: number;
  ttl: number;
  targetId?: string;
}

export interface LootDrop {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ttl: number;
  credits?: number;
  part?: ShipPart;
  resource?: { id: ResourceId; amount: number };
}

export interface ProbeEntity {
  id: string;
  playerId: PlayerId;
  targetPlanetId: string;
  x: number;
  y: number;
  startX: number;
  startY: number;
  progress: number; // 0..1
}

export type RouteKind = 'trade' | 'refining' | 'manufacturing';

export interface TradeRoute {
  id: string;
  ownerId: PlayerId;
  kind: RouteKind;
  fromPlanetId: string;
  toPlanetId: string;
  resourceId: ResourceId;
  active: boolean;
  disrupted: boolean;
  disruptTimer: number;
  courierProgress: number; // 0..1
  courierDirection: 1 | -1;
  totalGenerated: number;
}

export type QuestKind = 'delivery' | 'smuggle' | 'conquest' | 'bounty';

export interface Quest {
  id: string;
  kind: QuestKind;
  title: string;
  description: string;
  targetPlanetId: string;
  sourcePlanetId?: string;
  resourceId?: ResourceId;
  amountRequired?: number;
  bountyTargetName?: string;
  bountySpawned?: boolean;
  rewardCredits: number;
  rewardRp: number;
  rewardPartRarity?: Rarity;
  accepted: boolean;
  completed: boolean;
  tracked: boolean;
}

export type TechBranch = 'colony' | 'ship' | 'relay';

export interface TechNodeDef {
  id: string;
  branch: TechBranch;
  name: string;
  description: string;
  costRp: number;
  costCredits: number;
  requires: string[];
  tier: number;
}

export interface GameEvent {
  id: string;
  time: number;
  kind: 'info' | 'loot' | 'alert' | 'quest' | 'combat' | 'colony' | 'warp';
  text: string;
  sfx?: 'laser' | 'hit' | 'explode' | 'probe' | 'extract' | 'loot' | 'trade' | 'warp' | 'alert' | 'victory';
  worldX?: number;
  worldY?: number;
}

export interface DiscoveryPulse {
  x: number;
  y: number;
  radius: number;
}

export interface GameState {
  version: number;
  seed: number;
  tick: number;
  elapsed: number;
  paused: boolean;
  worldRadius: number;
  localPlayerId: PlayerId;
  players: Record<PlayerId, PlayerShip>;
  planets: Planet[];
  stations: Station[];
  enemies: EnemyShip[];
  mines: SpaceMine[];
  projectiles: Projectile[];
  lootDrops: LootDrop[];
  probes: ProbeEntity[];
  routes: TradeRoute[];
  quests: Quest[];
  unlockedTechs: string[];
  fogRevealPoints: DiscoveryPulse[];
  victoryAchieved: boolean;
  victoryDismissed: boolean;
  nextEntitySeq: number;
  raidCooldown: number;
  patrolSpawnCooldown: number;
}

export type GameCommand =
  | { type: 'set_input'; playerId: PlayerId; input: ShipInputState }
  | { type: 'attack_ship'; playerId: PlayerId; shipId: string }
  | { type: 'attack_route'; playerId: PlayerId; routeId: string }
  | { type: 'launch_probe'; playerId: PlayerId; planetId: string }
  | { type: 'colonize_planet'; playerId: PlayerId; planetId: string; focus: ColonyFocus }
  | { type: 'set_colony_focus'; playerId: PlayerId; planetId: string; focus: ColonyFocus }
  | { type: 'upgrade_colony'; playerId: PlayerId; planetId: string }
  | { type: 'upgrade_planet_defense'; playerId: PlayerId; planetId: string }
  | { type: 'strip_mine'; playerId: PlayerId; planetId: string }
  | { type: 'assimilate_planet'; playerId: PlayerId; planetId: string }
  | { type: 'collect_stockpile'; playerId: PlayerId; planetId: string }
  | { type: 'trade_resource'; playerId: PlayerId; locationId: string; resourceId: ResourceId; amount: number; action: 'buy' | 'sell' }
  | { type: 'sell_all_cargo'; playerId: PlayerId; locationId: string }
  | { type: 'repair_ship'; playerId: PlayerId; locationId: string }
  | { type: 'equip_part'; playerId: PlayerId; partId: string; slotIndex?: number }
  | { type: 'unequip_part'; playerId: PlayerId; slot: PartSlotType; slotIndex: number }
  | { type: 'scrap_part'; playerId: PlayerId; partId: string }
  | { type: 'buy_shop_part'; playerId: PlayerId; locationId: string; partId: string }
  | { type: 'create_route'; playerId: PlayerId; kind: RouteKind; fromPlanetId: string; toPlanetId: string; resourceId: ResourceId }
  | { type: 'delete_route'; playerId: PlayerId; routeId: string }
  | { type: 'escort_clear_raid'; playerId: PlayerId; routeId: string }
  | { type: 'unlock_tech'; playerId: PlayerId; techId: string }
  | { type: 'build_relay'; playerId: PlayerId; planetId: string }
  | { type: 'relay_warp'; playerId: PlayerId; targetLocationId: string }
  | { type: 'accept_quest'; playerId: PlayerId; questId: string }
  | { type: 'track_quest'; playerId: PlayerId; questId: string }
  | { type: 'refresh_quests'; playerId: PlayerId }
  | { type: 'dismiss_death'; playerId: PlayerId }
  | { type: 'dismiss_victory'; playerId: PlayerId };
