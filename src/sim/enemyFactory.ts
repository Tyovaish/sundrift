import {
  ENEMY_CLASS_VISION,
  MINE_DEFAULTS,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  CargoEntry,
  EnemyBreakablePart,
  EnemyClass,
  EnemyKind,
  EnemyShip,
  GameState,
  OwnerFactionId,
  Planet,
  PlayerShip,
  ResourceQuality,
  ShipDisposition,
  SpaceMine,
  WeaponArchetype,
} from '../core/types';
import { computeShipStats } from './lootGen';

export function qualityForRing(ring: number): ResourceQuality {
  if (ring >= 3) return 'high';
  if (ring === 2) return 'normal';
  return 'low';
}

export function tierDifficultyScale(tier: number): number {
  if (tier <= 1) return 1.0;
  if (tier === 2) return 1.08;
  if (tier === 3) return 1.32;
  return 1.65;
}

export function getEffectiveVisionRadius(
  enemy: EnemyShip,
  player: PlayerShip,
  unlockedTechs: string[],
): number {
  const stats = computeShipStats(player, unlockedTechs);
  const base =
    enemy.visionRadius > 0
      ? enemy.visionRadius
      : ENEMY_CLASS_VISION[enemy.enemyClass ?? 'standard'];
  return Math.max(90, Math.round(base * stats.stealthFactor));
}

export function createDreadnoughtBreakableParts(): EnemyBreakablePart[] {
  return [
    {
      id: 'port_cannon',
      label: 'Port Heavy Battery',
      offsetX: 6,
      offsetY: 22,
      hpThreshold: 0.78,
      broken: false,
      effect: 'damage',
    },
    {
      id: 'starboard_missile',
      label: 'Starboard Missile Pod',
      offsetX: 6,
      offsetY: -22,
      hpThreshold: 0.56,
      broken: false,
      effect: 'missile',
    },
    {
      id: 'shield_pylon',
      label: 'Aegis Shield Pylon',
      offsetX: -14,
      offsetY: 18,
      hpThreshold: 0.36,
      broken: false,
      effect: 'aoe_shield',
    },
    {
      id: 'thruster_wing',
      label: 'Aft Thruster Wing',
      offsetX: -14,
      offsetY: -18,
      hpThreshold: 0.18,
      broken: false,
      effect: 'speed',
    },
  ];
}

export interface CreateEnemyOptions {
  id: string;
  name: string;
  kind: EnemyKind;
  enemyClass?: EnemyClass;
  weaponArchetype?: WeaponArchetype;
  faction: OwnerFactionId;
  disposition: ShipDisposition;
  provoked?: boolean;
  aiState?: EnemyShip['aiState'];
  visionRadius?: number;
  squadId?: string;
  homePlanetId?: string;
  contrabandScanner?: boolean;
  aoeShieldRadius?: number;
  aoeShieldDps?: number;
  breakableParts?: EnemyBreakablePart[];
  x: number;
  y: number;
  angle: number;
  hp: number;
  maxShield: number;
  speed: number;
  damage: number;
  range: number;
  fireRate: number;
  fireCooldown?: number;
  tier: number;
  homeX: number;
  homeY: number;
  destX?: number;
  destY?: number;
  routeRaidId?: string;
  eventId?: string;
  stolenCargo?: CargoEntry[];
}

export function createEnemyShip(opts: CreateEnemyOptions): EnemyShip {
  const enemyClass: EnemyClass = opts.enemyClass ?? 'standard';
  const defaultVision =
    opts.kind === 'bounty'
      ? 380
      : opts.kind === 'mercenary'
        ? 340
        : opts.kind === 'smuggler'
          ? 250
          : ENEMY_CLASS_VISION[enemyClass];
  const weaponArchetype: WeaponArchetype =
    opts.weaponArchetype ?? (opts.kind === 'bounty' ? 'rail' : 'pulse');

  return {
    id: opts.id,
    name: opts.name,
    kind: opts.kind,
    enemyClass,
    weaponArchetype,
    faction: opts.faction,
    disposition: opts.disposition,
    provoked: opts.provoked ?? false,
    aiState: opts.aiState ?? (opts.provoked ? 'chasing' : 'patrol'),
    visionRadius: opts.visionRadius ?? defaultVision,
    loseInterestTimer: 0,
    disengageCooldown: 0,
    squadId: opts.squadId,
    homePlanetId: opts.homePlanetId,
    contrabandScanner: opts.contrabandScanner,
    contrabandAggro: false,
    aoeShieldRadius: opts.aoeShieldRadius,
    aoeShieldDps: opts.aoeShieldDps,
    aoeTickAccum: 0,
    breakableParts: opts.breakableParts,
    x: opts.x,
    y: opts.y,
    vx: 0,
    vy: 0,
    angle: opts.angle,
    hp: opts.hp,
    maxHp: opts.hp,
    shield: opts.maxShield,
    maxShield: opts.maxShield,
    shieldCooldown: 0,
    speed: opts.speed,
    damage: opts.damage,
    range: opts.range,
    fireRate: opts.fireRate,
    fireCooldown: opts.fireCooldown ?? 0.45,
    tier: opts.tier,
    homeX: opts.homeX,
    homeY: opts.homeY,
    destX: opts.destX,
    destY: opts.destY,
    routeRaidId: opts.routeRaidId,
    eventId: opts.eventId,
    stolenCargo: opts.stolenCargo ?? [],
  };
}

export function createDefenseShip(
  planet: Planet,
  factionName: string,
  nextId: (p: string) => string,
  index: number,
  hasDefenseTech: boolean,
): EnemyShip {
  const isHeavy = (planet.defenseLevel ?? 0) >= 4;
  const techMult = hasDefenseTech ? 1.3 : 1.0;
  const angle = (index * Math.PI) + 0.6;
  const orbitDist = planet.orbitRadius + 32;
  const shortName = factionName.split(' ')[0] || 'Colony';

  return createEnemyShip({
    id: nextId('defship'),
    name: isHeavy
      ? `${shortName} Escort Frigate`
      : `${shortName} Defense Interceptor`,
    kind: 'defense_ship',
    enemyClass: 'standard',
    weaponArchetype: isHeavy ? (index === 0 ? 'missile' : 'rail') : 'pulse',
    faction: 'player',
    disposition: 'friendly',
    provoked: false,
    homePlanetId: planet.id,
    x: Math.round(planet.x + Math.cos(angle) * orbitDist),
    y: Math.round(planet.y + Math.sin(angle) * orbitDist),
    angle: angle + Math.PI * 0.5,
    hp: Math.round((isHeavy ? 190 : 130) * techMult),
    maxShield: Math.round((isHeavy ? 85 : 55) * techMult),
    speed: isHeavy ? 235 : 210,
    damage: Math.round((isHeavy ? 22 : 15) * (hasDefenseTech ? 1.2 : 1.0)),
    range: isHeavy ? 420 : 365,
    fireRate: isHeavy ? 2.1 : 1.85,
    fireCooldown: 0.25,
    tier: isHeavy ? 3 : 2,
    homeX: planet.x,
    homeY: planet.y,
    stolenCargo: [],
  });
}

export function createScoutShip(
  rng: SeededRng,
  nextId: (p: string) => string,
  tier: number,
  x: number,
  y: number,
  dest?: { x: number; y: number },
): EnemyShip {
  const scale = tierDifficultyScale(tier);
  const hp = Math.round((36 + tier * 18) * scale);
  return createEnemyShip({
    id: nextId('enemy'),
    name: tier >= 4 ? 'Void Viper' : tier >= 3 ? 'Dusk Viper' : 'Dust Dart',
    kind: 'bandit',
    enemyClass: 'scout',
    weaponArchetype: tier >= 4 ? 'rail' : 'pulse',
    faction: 'bandit',
    disposition: 'hostile',
    x,
    y,
    angle: rng.range(0, Math.PI * 2),
    hp,
    maxShield: tier >= 3 ? Math.round((16 + tier * 6) * scale) : 0,
    speed: 205 + tier * 13,
    damage: Math.round((5 + tier * 2.5) * scale),
    range: tier >= 4 ? 340 : 295,
    fireRate: Number((1.65 * (tier >= 3 ? 1.12 : 1)).toFixed(2)),
    tier,
    homeX: x,
    homeY: y,
    destX: dest?.x,
    destY: dest?.y,
    stolenCargo:
      rng.next() < 0.35
        ? [
            {
              id: rng.pick(['silica', 'helium'] as const),
              quality: qualityForRing(tier),
              amount: 1,
            },
          ]
        : [],
  });
}

export function createPackSquad(
  rng: SeededRng,
  nextId: (p: string) => string,
  tier: number,
  centerX: number,
  centerY: number,
  dest: { x: number; y: number },
  count = 3,
): EnemyShip[] {
  const squadId = nextId('squad');
  const heading = Math.atan2(dest.y - centerY, dest.x - centerX);
  const scale = tierDifficultyScale(tier);
  const ships: EnemyShip[] = [];

  for (let i = 0; i < count; i++) {
    const spreadAngle = heading + (i === 0 ? 0 : i % 2 === 1 ? 2.3 : -2.3);
    const offsetDist = i === 0 ? 0 : 48 + Math.floor((i - 1) / 2) * 32;
    const x = Math.round(centerX + Math.cos(spreadAngle) * offsetDist);
    const y = Math.round(centerY + Math.sin(spreadAngle) * offsetDist);
    const hp = Math.round((48 + tier * 24) * scale);
    const usesMissile = (i === 0 && tier >= 2) || (i === 1 && tier >= 4);
    const usesRail = !usesMissile && tier >= 4 && i === 2;
    ships.push(
      createEnemyShip({
        id: nextId('enemy'),
        name:
          i === 0
            ? tier >= 4
              ? 'Apex Pack Alpha'
              : 'Pack Alpha'
            : tier >= 4
              ? 'Apex Wingman'
              : 'Pack Wingman',
        kind: 'bandit',
        enemyClass: 'pack',
        weaponArchetype: usesMissile ? 'missile' : usesRail ? 'rail' : 'pulse',
        faction: 'bandit',
        disposition: 'hostile',
        squadId,
        x,
        y,
        angle: heading,
        hp,
        maxShield: tier >= 2 ? Math.round((16 + tier * 6) * scale) : 0,
        speed: 155 + tier * 11,
        damage: Math.round((usesMissile ? 10 + tier * 3.2 : 6 + tier * 2.4) * scale),
        range: usesMissile ? 425 : usesRail ? 400 : 325,
        fireRate: usesMissile ? 0.85 : 1.35,
        tier,
        homeX: centerX,
        homeY: centerY,
        destX: dest.x,
        destY: dest.y,
        stolenCargo:
          i === 0 && rng.next() < 0.45
            ? [
                {
                  id: rng.pick(['silica', 'helium', 'alloys'] as const),
                  quality: qualityForRing(tier),
                  amount: 1,
                },
              ]
            : [],
      }),
    );
  }
  return ships;
}

export function createDreadnoughtShip(
  rng: SeededRng,
  nextId: (p: string) => string,
  tier: number,
  x: number,
  y: number,
  dest?: { x: number; y: number },
): EnemyShip {
  const clampedTier = Math.max(2, Math.min(4, tier));
  const scale = tierDifficultyScale(clampedTier);
  const hp = Math.round((260 + clampedTier * 95) * scale);
  const maxShield = Math.round((85 + clampedTier * 30) * scale);
  return createEnemyShip({
    id: nextId('enemy'),
    name: clampedTier >= 4 ? 'Obsidian Behemoth' : 'Iron Dreadnought',
    kind: 'bandit',
    enemyClass: 'dreadnought',
    weaponArchetype: 'missile',
    faction: 'bandit',
    disposition: 'hostile',
    aoeShieldRadius: clampedTier >= 4 ? 135 : 120,
    aoeShieldDps: Math.round((14 + clampedTier * 4) * scale),
    breakableParts: createDreadnoughtBreakableParts(),
    x,
    y,
    angle: rng.range(0, Math.PI * 2),
    hp,
    maxShield,
    speed: 92 + clampedTier * 7,
    damage: Math.round((20 + clampedTier * 7) * scale),
    range: clampedTier >= 4 ? 490 : 460,
    fireRate: clampedTier >= 4 ? 1.1 : 0.98,
    tier: clampedTier,
    homeX: x,
    homeY: y,
    destX: dest?.x,
    destY: dest?.y,
    stolenCargo: [
      { id: 'alloys', quality: 'high', amount: rng.int(1, 2) },
      { id: 'relics', amount: clampedTier >= 4 ? 2 : 1 },
    ],
  });
}

export function spawnPlanetMines(
  state: GameState,
  planet: Planet,
  owner: OwnerFactionId,
  count: number,
  rng: SeededRng,
  nextId: (p: string) => string,
): SpaceMine[] {
  const created: SpaceMine[] = [];
  const baseAngle = rng.range(0, Math.PI * 2);
  const step = (Math.PI * 2) / Math.max(1, count);

  for (let i = 0; i < count; i++) {
    const orbitAngle = baseAngle + i * step + rng.range(-0.18, 0.18);
    const orbitRadius = planet.orbitRadius + 12 + (i % 2) * 32;
    const orbitSpeed = (i % 2 === 0 ? 1 : -1) * rng.range(0.14, 0.24);
    const mine: SpaceMine = {
      id: nextId('mine'),
      planetId: planet.id,
      owner,
      orbitAngle,
      orbitRadius,
      orbitSpeed,
      x: planet.x + Math.cos(orbitAngle) * orbitRadius,
      y: planet.y + Math.sin(orbitAngle) * orbitRadius,
      hp: MINE_DEFAULTS.baseHp + planet.ring * 6,
      maxHp: MINE_DEFAULTS.baseHp + planet.ring * 6,
      triggerRadius: MINE_DEFAULTS.triggerRadius,
      blastRadius: MINE_DEFAULTS.blastRadius,
      damage: MINE_DEFAULTS.baseDamage + planet.ring * 9,
      armed: false,
      fuseTimer: MINE_DEFAULTS.maxFuse,
      maxFuse: MINE_DEFAULTS.maxFuse,
    };
    state.mines.push(mine);
    created.push(mine);
  }
  return created;
}
