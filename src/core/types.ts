export type PlayerId = string;

export type FactionIconId = 'sunburst' | 'compass' | 'anvil' | 'phoenix';

export interface PlayerFaction {
  name: string;
  iconId: FactionIconId;
  color: string;
  accentHex: number;
}

export type OwnerFactionId = 'player' | 'neutral' | 'bandit';

export type ResourceQuality = 'low' | 'normal' | 'high';

export type RawResourceId = 'silica' | 'helium' | 'aether' | 'biospice';

export type RatedResourceId = RawResourceId | 'alloys';

export type UnratedResourceId = 'relics' | 'contraband';

export type ResourceId = RatedResourceId | UnratedResourceId;

export interface QualityBuckets {
  low: number;
  normal: number;
  high: number;
}

export interface CargoManifest {
  silica: QualityBuckets;
  helium: QualityBuckets;
  aether: QualityBuckets;
  biospice: QualityBuckets;
  alloys: QualityBuckets;
  relics: number;
  contraband: number;
}

export interface CargoEntry {
  id: ResourceId;
  quality?: ResourceQuality;
  amount: number;
}

export interface ResourceDeposit {
  ratePerSec: number; // base resources/sec; emits 1 unit once accumulator reaches a whole number
  purityRating: number; // 0.15..0.90 chance to upgrade quality on each colony upgrade
  baseQuality: 'low' | 'normal'; // initial Lv 1 harvest quality
  quality: ResourceQuality; // current harvest quality (max 'high')
}

export type ColonyFocus = 'harvesting' | 'refining' | 'science' | 'manufacturing';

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
  faction: OwnerFactionId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  shield: number;
  shieldCooldown: number;
  fuel: number;
  boostCooldown?: number;
  credits: number;
  cargo: CargoManifest;
  loadout: EquippedLoadout;
  inventory: ShipPart[];
  input: ShipInputState;
  weaponCooldowns: number[];
  extractingPlanetId: string | null;
  extractAccumulator: number;
  depositingPlanetId: string | null;
  depositAccumulator: number;
  sellingStationId: string | null;
  sellAccumulator: number;
  mercenaryHeat: number; // 0..1 elevated by manual colony cargo pickups on undefended worlds
  ringHazardExposure?: number; // seconds continuously spent inside an unshielded ring
  alive: boolean;
  respawnTimer: number;
  lastDeathLostCargo: CargoManifest | null;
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
  harvestResources: RawResourceId[];
  harvestAccumulators: Partial<Record<RawResourceId, number>>;
  colonyTier: number; // 1..3
  defenseLevel: number; // 0..4 per-planet defense investment (Lv 3-4 spawn defense ships)
  defenseHp: number;
  maxDefenseHp: number;
  turretCooldown: number;
  mineReplenishTimer: number;
  defenseShipRespawnTimer: number;
  hasRelay: boolean;
  deposits: Record<RawResourceId, ResourceDeposit>;
  stockpile: CargoManifest;
  productionTimer: number;
  refiningCycleCount: number;
  supplyBonus: number; // 0..2 boosted by active inbound logistics routes
  shopParts: ShipPart[];
  hasRuins: boolean;
  ruinsClaimed: boolean;
}

export interface StationMarketMod {
  buyMult: number; // multiplier on price when player buys from station (station selling)
  sellMult: number; // multiplier on price when player sells to station (station buying)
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
  marketMods?: Partial<Record<ResourceId, StationMarketMod>>;
}

export type EnemyKind =
  | 'bandit'
  | 'smuggler'
  | 'patrol'
  | 'bounty'
  | 'trader'
  | 'mercenary'
  | 'defense_ship'
  | 'escort_npc';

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
  homePlanetId?: string;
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
  eventId?: string;
  stolenCargo: CargoEntry[];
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
  resource?: { id: ResourceId; quality?: ResourceQuality; amount: number };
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

export interface TradeRoute {
  id: string;
  ownerId: PlayerId;
  fromPlanetId: string;
  toPlanetId: string;
  resourceId: ResourceId;
  quality?: ResourceQuality;
  active: boolean;
  disrupted: boolean;
  disruptTimer: number;
  courierProgress: number; // 0..1
  courierDirection: 1 | -1;
  totalGenerated: number;
}

export type WorldEventKind = 'named_raider' | 'debris_field' | 'escort_convoy';

export type WorldEventPhase = 'uninvestigated' | 'active' | 'completed' | 'failed';

export type EventDifficulty = 'low' | 'medium' | 'high';

export interface WorldEvent {
  id: string;
  kind: WorldEventKind;
  phase: WorldEventPhase;
  difficulty: EventDifficulty;
  ring: number; // 1..4
  x: number;
  y: number;
  title: string;
  description: string;
  expiresIn: number; // seconds before an uninvestigated signal drifts away
  tracked: boolean;

  // Named Raider fields
  raiderName?: string;
  raiderShipId?: string;

  // Debris Salvage Field fields
  salvageStarted?: boolean;
  salvageProgress?: number; // 0..1
  salvageDuration?: number; // seconds (default 3.5)
  hasTrap?: boolean;
  trapTriggered?: boolean;

  // NPC Escort Convoy fields
  escortShipId?: string;
  escortShipName?: string;
  destLocationId?: string;
  escortStarted?: boolean;
  escortStartDist?: number;
  escortWavesSpawned?: number; // 0..3

  // Instant payout preview / scaling
  rewardCredits: number;
  rewardRelics: number;
  rewardPartRarity?: Rarity;
  rewardResources?: Array<{ id: ResourceId; quality?: ResourceQuality; amount: number }>;
}

export type TechBranch = 'extraction' | 'ship' | 'exploration';

export interface TechNodeDef {
  id: string;
  branch: TechBranch;
  name: string;
  description: string;
  costRelics: number;
  requires: string[];
  tier: number;
}

export interface LootPopupEvent {
  kind: 'credits' | 'resource' | 'part';
  amount?: number;
  resourceId?: ResourceId;
  quality?: ResourceQuality;
  partName?: string;
  rarity?: Rarity;
}

export interface ResearchBannerEvent {
  techId: string;
  name: string;
  description: string;
  branch: TechBranch;
}

export interface GameEvent {
  id: string;
  time: number;
  kind: 'info' | 'loot' | 'alert' | 'event' | 'combat' | 'colony' | 'warp';
  text: string;
  suppressToast?: boolean;
  lootPopup?: LootPopupEvent;
  researchCompleted?: ResearchBannerEvent;
  sfx?:
    | 'laser'
    | 'hit'
    | 'explode'
    | 'probe'
    | 'extract'
    | 'loot'
    | 'trade'
    | 'warp'
    | 'alert'
    | 'victory';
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
  playerFaction: PlayerFaction;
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
  routeRoundRobin: Record<string, number>;
  worldEvents: WorldEvent[];
  eventSpawnCooldown: number;
  unlockedTechs: string[];
  techProgress: Record<string, number>;
  activeResearchTechId: string | null;
  activeResearchPlanetId: string | null;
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
  | {
      type: 'colonize_planet';
      playerId: PlayerId;
      planetId: string;
      focus: ColonyFocus;
      harvestResource?: RawResourceId;
    }
  | { type: 'set_colony_focus'; playerId: PlayerId; planetId: string; focus: ColonyFocus }
  | { type: 'toggle_harvest_resource'; playerId: PlayerId; planetId: string; resourceId: RawResourceId }
  | { type: 'upgrade_colony'; playerId: PlayerId; planetId: string }
  | { type: 'upgrade_planet_defense'; playerId: PlayerId; planetId: string }
  | { type: 'toggle_extraction'; playerId: PlayerId; planetId: string }
  | { type: 'toggle_deposit'; playerId: PlayerId; planetId: string }
  | { type: 'toggle_station_sell'; playerId: PlayerId; stationId: string }
  | {
      type: 'deposit_colony_cargo';
      playerId: PlayerId;
      planetId: string;
      resourceId: ResourceId;
      quality?: ResourceQuality;
      amount: number;
    }
  | {
      type: 'extract_colony_cargo';
      playerId: PlayerId;
      planetId: string;
      resourceId: ResourceId;
      quality?: ResourceQuality;
      amount: number;
    }
  | {
      type: 'craft_equipment_box';
      playerId: PlayerId;
      planetId: string;
      slot: PartSlotType;
      quality: ResourceQuality;
      useQuantumRelic: boolean;
    }
  | {
      type: 'trade_resource';
      playerId: PlayerId;
      locationId: string;
      resourceId: ResourceId;
      quality?: ResourceQuality;
      amount: number;
      action: 'buy' | 'sell';
    }
  | { type: 'sell_all_cargo'; playerId: PlayerId; locationId: string }
  | { type: 'repair_ship'; playerId: PlayerId; locationId: string }
  | { type: 'equip_part'; playerId: PlayerId; partId: string; slotIndex?: number }
  | { type: 'unequip_part'; playerId: PlayerId; slot: PartSlotType; slotIndex: number }
  | { type: 'scrap_part'; playerId: PlayerId; partId: string }
  | { type: 'sell_part'; playerId: PlayerId; locationId: string; partId: string }
  | { type: 'buy_shop_part'; playerId: PlayerId; locationId: string; partId: string }
  | {
      type: 'create_route';
      playerId: PlayerId;
      fromPlanetId: string;
      toPlanetId: string;
      resourceId: ResourceId;
      quality?: ResourceQuality;
    }
  | { type: 'delete_route'; playerId: PlayerId; routeId: string }
  | { type: 'escort_clear_raid'; playerId: PlayerId; routeId: string }
  | { type: 'set_science_target'; playerId: PlayerId; planetId: string; techId: string | null }
  | { type: 'fund_science_research'; playerId: PlayerId; planetId: string; amount?: number }
  | { type: 'build_relay'; playerId: PlayerId; planetId: string }
  | { type: 'relay_warp'; playerId: PlayerId; targetLocationId: string }
  | { type: 'track_event'; playerId: PlayerId; eventId: string | null }
  | { type: 'start_escort'; playerId: PlayerId; eventId: string }
  | { type: 'start_salvage'; playerId: PlayerId; eventId: string }
  | { type: 'dismiss_event'; playerId: PlayerId; eventId: string }
  | { type: 'dismiss_death'; playerId: PlayerId }
  | { type: 'dismiss_victory'; playerId: PlayerId };
