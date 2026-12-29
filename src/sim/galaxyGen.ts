import {
  addCargo,
  createPlayerFaction,
  emptyCargo,
  PLANET_DEFENSE_LEVELS,
  RAW_RESOURCES,
  STATE_VERSION,
  WORLD_RADIUS,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  BiomeType,
  ColonyFocus,
  EnemyShip,
  GameState,
  OwnerFactionId,
  Planet,
  PlayerFaction,
  PlayerId,
  PlayerShip,
  RawResourceId,
  ResourceDeposit,
  ResourceQuality,
  ShipPart,
  Station,
} from '../core/types';
import { getBestDepositResource } from './colonies';
import {
  createDreadnoughtShip,
  createEnemyShip,
  createPackSquad,
  createScoutShip,
  qualityForRing,
  spawnPlanetMines,
} from './enemyFactory';
import {
  computeShipStats,
  createStarterLoadout,
  generateShipPart,
} from './lootGen';
import { generatePlanetQuestChains } from './quests';

const PLANET_NAMES = [
  'Solace Prime',
  'Ochre Reach',
  'Vellamo',
  'Cinder Bay',
  'Kestrel Drift',
  'Marigold V',
  'Thistle',
  'Saffron Gate',
  'Aurelia',
  'Basalt Nine',
  'Veridian',
  'Halcyon',
  'Dusthaven',
  'Myrrh',
  'Eos Crossing',
  'Tamarind',
  'Obsidian Well',
  'Farlight',
  'Caldera',
  'Nacre',
];

const BIOMES: BiomeType[] = [
  'terracotta',
  'amber_gas',
  'sage_bio',
  'dusk_ice',
  'basalt',
];

const RING_SPECS: {
  ring: number;
  count: number;
  minR: number;
  maxR: number;
}[] = [
  { ring: 1, count: 4, minR: 480, maxR: 760 },
  { ring: 2, count: 5, minR: 1250, maxR: 1650 },
  { ring: 3, count: 5, minR: 2150, maxR: 2600 },
  { ring: 4, count: 4, minR: 3050, maxR: 3500 },
];

function rollPurityForRing(
  rng: SeededRng,
  ring: number,
  isPrimaryBiomeRes: boolean,
): ResourceQuality {
  const r = rng.next() + (isPrimaryBiomeRes ? 0.16 : 0);
  if (ring === 1) {
    if (r >= 0.92) return 'high';
    if (r >= 0.45) return 'normal';
    return 'low';
  }
  if (ring === 2) {
    if (r >= 0.78) return 'high';
    if (r >= 0.32) return 'normal';
    return 'low';
  }
  if (ring === 3) {
    if (r >= 0.56) return 'high';
    if (r >= 0.18) return 'normal';
    return 'low';
  }
  // Ring 4
  if (r >= 0.42) return 'high';
  if (r >= 0.1) return 'normal';
  return 'low';
}

function makeDeposits(
  rng: SeededRng,
  biome: BiomeType,
  ring: number,
  isHomeworld: boolean,
): Record<RawResourceId, ResourceDeposit> {
  const primarySet = new Set<RawResourceId>();
  if (biome === 'terracotta') primarySet.add('silica');
  if (biome === 'amber_gas') primarySet.add('helium');
  if (biome === 'sage_bio') primarySet.add('biospice');
  if (biome === 'dusk_ice') {
    primarySet.add('aether');
    primarySet.add('helium');
  }
  if (biome === 'basalt') {
    primarySet.add('silica');
    primarySet.add('aether');
  }

  const deposits = {} as Record<RawResourceId, ResourceDeposit>;
  for (const res of RAW_RESOURCES) {
    const isPrimary = primarySet.has(res);
    const probability = isPrimary
      ? Number(rng.range(0.68, 0.95).toFixed(2))
      : Number(rng.range(0.25, 0.55).toFixed(2));
    const purity = rollPurityForRing(rng, ring, isPrimary);
    deposits[res] = { probability, purity };
  }

  if (isHomeworld) {
    deposits.silica = {
      probability: Math.max(deposits.silica.probability, 0.84),
      purity: deposits.silica.purity === 'low' ? 'normal' : deposits.silica.purity,
    };
    deposits.helium = {
      probability: Math.max(deposits.helium.probability, 0.65),
      purity: deposits.helium.purity,
    };
  }

  return deposits;
}

function defaultFocusForBiome(biome: BiomeType, rng: SeededRng): ColonyFocus {
  if (biome === 'terracotta' || biome === 'basalt') {
    return rng.next() < 0.65 ? 'harvesting' : 'manufacturing';
  }
  if (biome === 'amber_gas') {
    return rng.next() < 0.6 ? 'refining' : 'harvesting';
  }
  if (biome === 'dusk_ice') {
    return 'science';
  }
  return rng.next() < 0.55 ? 'refining' : 'science';
}

function generateShopParts(
  rng: SeededRng,
  nextId: (p: string) => string,
  tier: number,
  rarityBonus: number,
): ShipPart[] {
  const count = rng.int(3, 4);
  const parts: ShipPart[] = [];
  for (let i = 0; i < count; i++) {
    parts.push(generateShipPart(rng, nextId('part'), tier, rarityBonus));
  }
  return parts;
}

function findNonOverlappingPoint(
  rng: SeededRng,
  minR: number,
  maxR: number,
  baseAngle: number,
  jitterAngle: number,
  existing: { x: number; y: number }[],
  minSpacing: number,
): { x: number; y: number } {
  for (let attempt = 0; attempt < 60; attempt++) {
    const a = baseAngle + rng.range(-jitterAngle, jitterAngle);
    const r = rng.range(minR, maxR);
    const x = Math.round(Math.cos(a) * r);
    const y = Math.round(Math.sin(a) * r);
    let ok = true;
    for (const p of existing) {
      if (Math.hypot(x - p.x, y - p.y) < minSpacing) {
        ok = false;
        break;
      }
    }
    if (ok) return { x, y };
  }
  for (let step = 0; step < 36; step++) {
    const a = baseAngle + (step * Math.PI * 2) / 36;
    const r = (minR + maxR) * 0.5;
    const x = Math.round(Math.cos(a) * r);
    const y = Math.round(Math.sin(a) * r);
    if (existing.every((p) => Math.hypot(x - p.x, y - p.y) >= minSpacing * 0.75)) {
      return { x, y };
    }
  }
  return {
    x: Math.round(Math.cos(baseAngle) * ((minR + maxR) * 0.5)),
    y: Math.round(Math.sin(baseAngle) * ((minR + maxR) * 0.5)),
  };
}

export function revealFogAt(
  state: GameState,
  x: number,
  y: number,
  radius: number,
): void {
  for (const pt of state.fogRevealPoints) {
    const dist = Math.hypot(pt.x - x, pt.y - y);
    if (dist + radius * 0.35 <= pt.radius) {
      for (const p of state.planets) {
        if (!p.discovered && Math.hypot(p.x - x, p.y - y) <= radius) {
          p.discovered = true;
        }
      }
      for (const s of state.stations) {
        if (!s.discovered && Math.hypot(s.x - x, s.y - y) <= radius) {
          s.discovered = true;
        }
      }
      return;
    }
  }

  const mergeTarget = state.fogRevealPoints.find(
    (pt) => Math.hypot(pt.x - x, pt.y - y) < radius * 0.28,
  );
  if (mergeTarget) {
    mergeTarget.x = Math.round((mergeTarget.x + x) * 0.5);
    mergeTarget.y = Math.round((mergeTarget.y + y) * 0.5);
    mergeTarget.radius = Math.max(mergeTarget.radius, radius);
  } else {
    state.fogRevealPoints.push({
      x: Math.round(x),
      y: Math.round(y),
      radius: Math.round(radius),
    });
    if (state.fogRevealPoints.length > 260) {
      state.fogRevealPoints.shift();
    }
  }

  for (const p of state.planets) {
    if (!p.discovered && Math.hypot(p.x - x, p.y - y) <= radius) {
      p.discovered = true;
    }
  }
  for (const s of state.stations) {
    if (!s.discovered && Math.hypot(s.x - x, s.y - y) <= radius) {
      s.discovered = true;
    }
  }
}

export function createPlayerShip(
  id: PlayerId,
  callsign: string,
  x: number,
  y: number,
  unlockedTechs: string[],
): PlayerShip {
  const loadout = createStarterLoadout();
  const ship: PlayerShip = {
    id,
    callsign,
    faction: 'player',
    x,
    y,
    vx: 0,
    vy: 0,
    angle: 0,
    hp: 120,
    shield: 30,
    shieldCooldown: 0,
    fuel: 100,
    credits: 300,
    researchPoints: 15,
    cargo: emptyCargo(),
    loadout,
    inventory: [],
    input: {
      moveX: 0,
      moveY: 0,
      boost: false,
      focusEnemyId: null,
    },
    weaponCooldowns: [0],
    extractingPlanetId: null,
    extractAccumulator: 0,
    mercenaryHeat: 0,
    alive: true,
    respawnTimer: 0,
    lastDeathLostCargo: null,
    lastDeathLostEquipment: [],
    deathModalPending: false,
    stats: {
      enemiesDestroyed: 0,
      bountiesClaimed: 0,
      planetsColonized: 1,
      creditsEarned: 0,
      deaths: 0,
    },
  };

  const computed = computeShipStats(ship, unlockedTechs);
  ship.hp = computed.maxHp;
  ship.shield = computed.maxShield;
  ship.fuel = computed.fuelMax;
  return ship;
}

export function createInitialGameState(
  playerFaction: PlayerFaction = createPlayerFaction('Solar Vanguard', 'sunburst'),
  seed?: number,
  callsign = 'Drifter-1',
): GameState {
  const resolvedSeed =
    seed ?? Math.floor((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0);
  const rng = new SeededRng(resolvedSeed);

  let entitySeq = 1;
  const nextId = (prefix: string): string => `${prefix}_${entitySeq++}`;

  const planets: Planet[] = [];
  const occupied: { x: number; y: number }[] = [];
  let nameIdx = 0;

  for (const spec of RING_SPECS) {
    const angleOffset = rng.range(0, Math.PI * 2);
    const step = (Math.PI * 2) / spec.count;

    for (let i = 0; i < spec.count; i++) {
      const isHomeworld = spec.ring === 1 && i === 0;
      const baseAngle = angleOffset + i * step;
      const pos = findNonOverlappingPoint(
        rng,
        spec.minR,
        spec.maxR,
        baseAngle,
        step * 0.28,
        occupied,
        360,
      );
      occupied.push(pos);

      const biome = rng.pick(BIOMES);
      const radius = isHomeworld ? 48 : rng.int(36, 52);
      const orbitRadius = radius + 74;

      let owner: OwnerFactionId = 'neutral';
      let defenseLevel = 0;
      let defenseHp = 0;
      let maxDefenseHp = 0;
      let discovered = false;
      let probed = false;
      let hasRelay = false;
      let focus = defaultFocusForBiome(biome, rng);

      if (isHomeworld) {
        owner = 'player';
        defenseLevel = 1;
        const bonusHp = PLANET_DEFENSE_LEVELS[defenseLevel]?.bonusHp ?? 0;
        const defHp = 100 + spec.ring * 45 + bonusHp;
        defenseHp = defHp;
        maxDefenseHp = defHp;
        discovered = true;
        probed = true;
        hasRelay = true;
        focus = 'harvesting';
      } else if (spec.ring === 1) {
        owner = 'neutral';
        defenseLevel = 0;
        discovered = i === 1;
      } else {
        // Outer rings: Neutral frontier worlds + Raider Holdouts (no AI factions)
        if (rng.next() < 0.48) {
          owner = 'bandit';
          defenseLevel = Math.min(3, Math.max(1, spec.ring - 1));
          const bonusHp = PLANET_DEFENSE_LEVELS[defenseLevel]?.bonusHp ?? 0;
          const baseDef = 100 + spec.ring * 45 + bonusHp;
          defenseHp = baseDef;
          maxDefenseHp = baseDef;
        } else {
          owner = 'neutral';
          defenseLevel = 0;
        }
      }

      const name = PLANET_NAMES[nameIdx % PLANET_NAMES.length];
      nameIdx++;

      const deposits = makeDeposits(rng, biome, spec.ring, isHomeworld);
      const initialStockpile = emptyCargo();
      if (isHomeworld) {
        addCargo(initialStockpile, 'silica', 6, deposits.silica.purity);
        addCargo(initialStockpile, 'helium', 4, deposits.helium.purity);
      }

      const factionPrefix = playerFaction.name.split(' ')[0] || 'Frontier';
      const planetObj: Planet = {
        id: nextId('planet'),
        name: isHomeworld ? `${factionPrefix} Haven` : name,
        ring: spec.ring,
        biome,
        x: pos.x,
        y: pos.y,
        radius,
        orbitRadius,
        discovered,
        probed,
        owner,
        focus,
        harvestResource: 'silica',
        colonyTier: 1,
        defenseLevel,
        defenseHp,
        maxDefenseHp,
        turretCooldown: 0,
        mineReplenishTimer: 0,
        defenseShipRespawnTimer: 0,
        hasRelay,
        deposits,
        stockpile: initialStockpile,
        productionTimer: 0,
        refiningCycleCount: 0,
        upkeepTimer: 0,
        debt: 0,
        supplyBonus: 0,
        shopParts: [],
        hasRuins: !isHomeworld && rng.next() < 0.36,
        ruinsClaimed: false,
      };
      planetObj.harvestResource = isHomeworld
        ? 'silica'
        : getBestDepositResource(planetObj);
      planets.push(planetObj);
    }
  }

  // 3 Space Stations (the ONLY places to sell resources & trade Quantum Relics for RP)
  const stationDefs = [
    {
      name: 'Solace Trade Station',
      ring: 1,
      minR: 500,
      maxR: 680,
      discovered: true,
      isBlackMarket: false,
      hasRelay: true,
    },
    {
      name: 'Shadow Bazaar',
      ring: 2,
      minR: 1320,
      maxR: 1580,
      discovered: false,
      isBlackMarket: true,
      hasRelay: false,
    },
    {
      name: 'Frontier Trade Spire',
      ring: 3,
      minR: 2220,
      maxR: 2520,
      discovered: false,
      isBlackMarket: false,
      hasRelay: false,
    },
  ];

  const stations: Station[] = stationDefs.map((def, idx) => {
    const pos = findNonOverlappingPoint(
      rng,
      def.minR,
      def.maxR,
      rng.range(0, Math.PI * 2) + idx * 2.1,
      0.8,
      occupied,
      320,
    );
    occupied.push(pos);
    return {
      id: nextId('station'),
      name: def.name,
      ring: def.ring,
      x: pos.x,
      y: pos.y,
      radius: 34,
      orbitRadius: 112,
      discovered: def.discovered,
      isBlackMarket: def.isBlackMarket,
      hasRelay: def.hasRelay,
      shopParts: generateShopParts(rng, nextId, def.ring, def.isBlackMarket ? 0.25 : 0.12),
    };
  });

  const homeworld = planets[0];
  const localPlayerId: PlayerId = 'player-1';
  const spawnX = homeworld.x + homeworld.orbitRadius + 24;
  const spawnY = homeworld.y;
  const localPlayer = createPlayerShip(localPlayerId, callsign, spawnX, spawnY, []);

  const enemies: EnemyShip[] = [];
  const factionShort = playerFaction.name.split(' ')[0] || 'Frontier';

  const pickDest = (): { x: number; y: number } => {
    const allPorts = [...planets, ...stations];
    const target = rng.pick(allPorts);
    return { x: target.x, y: target.y };
  };

  const pickHostileDest = (): { x: number; y: number } => {
    const safePorts = [...planets, ...stations].filter(
      (loc) => loc.id !== homeworld.id && Math.hypot(loc.x - homeworld.x, loc.y - homeworld.y) > 700,
    );
    const target = rng.pick(safePorts.length > 0 ? safePorts : planets.slice(1));
    return { x: target.x, y: target.y };
  };

  // Friendly player-faction traders & patrols (4 ships across Rings 1-2)
  for (let i = 0; i < 4; i++) {
    const isPatrol = i >= 2;
    const anchor = i === 0 ? homeworld : stations[i % stations.length];
    const a = rng.range(0, Math.PI * 2);
    const dist = rng.range(160, 320);
    const ex = Math.round(anchor.x + Math.cos(a) * dist);
    const ey = Math.round(anchor.y + Math.sin(a) * dist);
    const dest = pickDest();
    const maxShield = isPatrol ? 36 : 20;
    const hp = isPatrol ? 105 : 85;
    enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: isPatrol ? `${factionShort} Cruiser` : `${factionShort} Freighter`,
        kind: isPatrol ? 'patrol' : 'trader',
        enemyClass: 'standard',
        weaponArchetype: 'pulse',
        faction: 'player',
        disposition: 'friendly',
        provoked: false,
        contrabandScanner: isPatrol || i === 1,
        x: ex,
        y: ey,
        angle: a,
        hp,
        maxShield,
        speed: isPatrol ? 155 : 125,
        damage: isPatrol ? 12 : 8,
        range: 340,
        fireRate: 1.35,
        fireCooldown: 0.4,
        tier: isPatrol ? 2 : 1,
        homeX: anchor.x,
        homeY: anchor.y,
        destX: dest.x,
        destY: dest.y,
        stolenCargo: isPatrol
          ? [{ id: 'alloys', quality: 'normal', amount: rng.int(1, 2) }]
          : [
              {
                id: rng.pick(['silica', 'helium', 'alloys'] as const),
                quality: 'low',
                amount: rng.int(2, 4),
              },
            ],
      }),
    );
  }

  // Neutral independent traders across Rings 1-3 (4 ships)
  for (let i = 0; i < 4; i++) {
    const ring = (i % 3) + 1;
    const a = rng.range(0, Math.PI * 2);
    const r =
      ring === 1
        ? rng.range(520, 760)
        : rng.range(1150 + (ring - 2) * 800, 1650 + (ring - 2) * 800);
    const ex = Math.round(Math.cos(a) * r);
    const ey = Math.round(Math.sin(a) * r);
    const dest = pickDest();
    const maxShield = 22 + ring * 6;
    const hp = 80 + ring * 22;
    const cargoPool = ['silica', 'helium', 'biospice', 'aether', 'alloys'] as const;
    enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: rng.pick(['Free Hauler', 'Drift Merchant', 'Nomad Tanker', 'Guild Courier']),
        kind: 'trader',
        enemyClass: 'standard',
        weaponArchetype: 'pulse',
        faction: 'neutral',
        disposition: 'neutral',
        provoked: false,
        x: ex,
        y: ey,
        angle: a + Math.PI * 0.5,
        hp,
        maxShield,
        speed: 120 + ring * 8,
        damage: 8 + ring * 2,
        range: 320,
        fireRate: 1.2,
        fireCooldown: 0.5,
        tier: ring,
        homeX: ex,
        homeY: ey,
        destX: dest.x,
        destY: dest.y,
        stolenCargo: [
          {
            id: rng.pick(cargoPool),
            quality: qualityForRing(ring),
            amount: rng.int(2, 4),
          },
          {
            id: rng.pick(['alloys', 'helium'] as const),
            quality: qualityForRing(ring),
            amount: rng.int(1, 2),
          },
        ],
      }),
    );
  }

  // Ring 1: 2 mild bandits placed far from homeworld
  for (let i = 0; i < 2; i++) {
    const farAngle =
      Math.atan2(-homeworld.y, -homeworld.x) + (i === 0 ? -0.45 : 0.45);
    const r = rng.range(640, 860);
    const ex = Math.round(Math.cos(farAngle) * r);
    const ey = Math.round(Math.sin(farAngle) * r);
    const dest = pickHostileDest();
    if (i === 0) {
      enemies.push(createScoutShip(rng, nextId, 1, ex, ey, dest));
    } else {
      enemies.push(
        createEnemyShip({
          id: nextId('enemy'),
          name: 'Dust Skiff',
          kind: 'bandit',
          enemyClass: 'standard',
          weaponArchetype: 'pulse',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: false,
          x: ex,
          y: ey,
          angle: farAngle,
          hp: 65,
          maxShield: 0,
          speed: 145,
          damage: 7,
          range: 310,
          fireRate: 1.2,
          fireCooldown: 0.5,
          tier: 1,
          homeX: ex,
          homeY: ey,
          destX: dest.x,
          destY: dest.y,
          stolenCargo: [
            {
              id: rng.pick(['silica', 'helium'] as const),
              quality: 'low',
              amount: rng.int(1, 3),
            },
          ],
        }),
      );
    }
  }

  // Ring 2 scout raider
  {
    const a = rng.range(0, Math.PI * 2);
    const r = rng.range(1250, 1650);
    enemies.push(
      createScoutShip(
        rng,
        nextId,
        2,
        Math.round(Math.cos(a) * r),
        Math.round(Math.sin(a) * r),
        pickHostileDest(),
      ),
    );
  }

  // Raider Garrison patrols on Bandit Holdout planets
  let gaveAoeMissile = false;
  for (const planet of planets) {
    if (planet.ring >= 2 && planet.owner === 'bandit') {
      const tier = planet.ring;
      const hp = 80 + tier * 38;
      const maxShield = 26 + tier * 14;
      const a = rng.range(0, Math.PI * 2);
      const ex = planet.x + Math.cos(a) * (planet.orbitRadius + 60);
      const ey = planet.y + Math.sin(a) * (planet.orbitRadius + 60);
      const useSpecial = !gaveAoeMissile && (planet.ring === 2 || planet.ring === 3);
      if (useSpecial) gaveAoeMissile = true;
      enemies.push(
        createEnemyShip({
          id: nextId('enemy'),
          name: 'Raider Garrison',
          kind: 'patrol',
          enemyClass: 'standard',
          weaponArchetype: useSpecial || tier >= 3 ? 'missile' : 'pulse',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: false,
          aoeShieldRadius: useSpecial ? 95 : undefined,
          aoeShieldDps: useSpecial ? 12 : undefined,
          x: ex,
          y: ey,
          angle: a + Math.PI / 2,
          hp,
          maxShield,
          speed: 155 + tier * 10,
          damage: 9 + tier * 4,
          range: 350,
          fireRate: 1.4,
          fireCooldown: 0.4,
          tier,
          homeX: planet.x,
          homeY: planet.y,
          stolenCargo: [{ id: 'alloys', quality: qualityForRing(tier), amount: rng.int(1, 2) }],
        }),
      );
    }
  }

  // Deep-space roaming bandits & smugglers in Rings 2-4
  for (let i = 0; i < 3; i++) {
    const ring = i === 0 && !gaveAoeMissile ? 2 : rng.int(2, 4);
    const a = rng.range(0, Math.PI * 2);
    const r = rng.range(1150 + (ring - 2) * 800, 1650 + (ring - 2) * 850);
    const ex = Math.round(Math.cos(a) * r);
    const ey = Math.round(Math.sin(a) * r);
    const dest = pickDest();
    const isSmuggler = rng.next() < 0.45;
    const hp = 75 + ring * 42;
    const useAoeFallback = i === 0 && !gaveAoeMissile;
    if (useAoeFallback) gaveAoeMissile = true;
    const maxShield = isSmuggler || useAoeFallback ? 20 + ring * 8 : 0;
    enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: isSmuggler ? 'Shadow Smuggler' : 'Dusk Raider',
        kind: isSmuggler ? 'smuggler' : 'bandit',
        enemyClass: 'standard',
        weaponArchetype: useAoeFallback ? 'missile' : 'pulse',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: false,
        aoeShieldRadius: useAoeFallback ? 95 : undefined,
        aoeShieldDps: useAoeFallback ? 12 : undefined,
        x: ex,
        y: ey,
        angle: a,
        hp,
        maxShield,
        speed: 165 + ring * 12,
        damage: 10 + ring * 4,
        range: 340,
        fireRate: 1.45,
        fireCooldown: 0.5,
        tier: ring,
        homeX: ex,
        homeY: ey,
        destX: dest.x,
        destY: dest.y,
        stolenCargo: isSmuggler
          ? [{ id: 'contraband', amount: rng.int(1, 3) }]
          : [
              {
                id: rng.pick(['silica', 'aether', 'alloys'] as const),
                quality: qualityForRing(ring),
                amount: rng.int(1, 3),
              },
            ],
      }),
    );
  }

  // Ring 2-3 Pack Squad
  {
    const packAngle = rng.range(0, Math.PI * 2);
    const packR = rng.range(1450, 2350);
    const packX = Math.round(Math.cos(packAngle) * packR);
    const packY = Math.round(Math.sin(packAngle) * packR);
    enemies.push(...createPackSquad(rng, nextId, 2, packX, packY, pickDest(), 3));
  }

  // Ring 3-4 Dreadnought
  {
    const dreadAngle = rng.range(0, Math.PI * 2);
    const dreadR = rng.range(2450, 3250);
    const dreadX = Math.round(Math.cos(dreadAngle) * dreadR);
    const dreadY = Math.round(Math.sin(dreadAngle) * dreadR);
    enemies.push(createDreadnoughtShip(rng, nextId, 3, dreadX, dreadY, pickDest()));
  }

  const state: GameState = {
    version: STATE_VERSION,
    seed: resolvedSeed,
    tick: 0,
    elapsed: 0,
    paused: false,
    worldRadius: WORLD_RADIUS,
    playerFaction,
    localPlayerId,
    players: {
      [localPlayerId]: localPlayer,
    },
    planets,
    stations,
    enemies,
    mines: [],
    projectiles: [],
    lootDrops: [],
    probes: [],
    routes: [],
    quests: [],
    unlockedTechs: [],
    fogRevealPoints: [],
    victoryAchieved: false,
    victoryDismissed: false,
    nextEntitySeq: entitySeq,
    raidCooldown: 45,
    patrolSpawnCooldown: 12,
  };

  const seqNextId = (prefix: string): string => `${prefix}_${state.nextEntitySeq++}`;

  // Orbital mines around Raider Holdouts and Ring 2-4 neutral hazards
  for (const p of planets) {
    if (p.owner === 'bandit') {
      spawnPlanetMines(state, p, 'bandit', Math.min(5, 2 + p.ring), rng, seqNextId);
    } else if (p.owner === 'neutral' && p.ring >= 2) {
      spawnPlanetMines(state, p, 'bandit', Math.min(4, p.ring), rng, seqNextId);
    }
  }

  revealFogAt(state, homeworld.x, homeworld.y, 460);
  revealFogAt(state, stations[0].x, stations[0].y, 380);
  revealFogAt(state, localPlayer.x, localPlayer.y, 480);

  generatePlanetQuestChains(state, rng, seqNextId);

  return state;
}
