import {
  addCargo,
  getMaxSafeRing,
  getRingBoundaryRadius,
  getPlayerCargoUsed,
  RAW_RESOURCES,
  RESOURCES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  EventDifficulty,
  GameEvent,
  GameState,
  PlayerShip,
  Rarity,
  ResourceId,
  ResourceQuality,
  WorldEvent,
  WorldEventKind,
} from '../core/types';
import { getLocationById } from './economy';
import {
  createDreadnoughtBreakableParts,
  createEnemyShip,
  qualityForRing,
} from './enemyFactory';
import { computeShipStats, generateShipPart } from './lootGen';

export const EVENT_INVESTIGATE_RADIUS = 420;
export const DEBRIS_SALVAGE_RADIUS = 140;
export const ESCORT_INTERACT_RADIUS = 165;
export const MAX_ACTIVE_WORLD_EVENTS = 2;

const RAIDER_NAMES = [
  'Kael "Redshift" Vane',
  'Mirella Voss',
  'Captain Torin Hale',
  'Nyx of the Ashen Wake',
  'Warden Dax Krill',
  'Sable Marlowe',
  'Orin "Ironjaw" Kest',
  'Vespera Nine',
  'Corsair Rennick',
  'Valkyrie Kor',
];

const ESCORT_SHIP_NAMES = [
  'SS Saffron Lark',
  'Freighter Marigold',
  'Courier Halcyon',
  'Surveyor Aurelia',
  'Bark Dusthaven',
  'Hauler Tamarind',
  'Envoy Farlight',
  'Tender Nacre',
];

const DEBRIS_NAMES = [
  'Shattered Convoy Hulk',
  'Derelict Ore Barge',
  'Drifting Relay Wreck',
  'Corsair Salvage Cache',
  'Burned-Out Freighter',
  'Sunken Prospector Rig',
];

const RING_BANDS: Record<number, { minR: number; maxR: number }> = {
  1: { minR: 480, maxR: 860 },
  2: { minR: 1180, maxR: 1750 },
  3: { minR: 2050, maxR: 2680 },
  4: { minR: 2950, maxR: 3550 },
};

function getLocalPlayer(state: GameState): PlayerShip | undefined {
  return state.players[state.localPlayerId] ?? Object.values(state.players)[0];
}

function getLiveEvents(state: GameState): WorldEvent[] {
  return (state.worldEvents ?? []).filter(
    (e) => e.phase === 'uninvestigated' || e.phase === 'active',
  );
}

function rollDifficultyForRing(rng: SeededRng, ring: number): EventDifficulty {
  const r = rng.next();
  if (ring <= 1) {
    if (r < 0.62) return 'low';
    if (r < 0.94) return 'medium';
    return 'high';
  }
  if (ring === 2) {
    if (r < 0.34) return 'low';
    if (r < 0.76) return 'medium';
    return 'high';
  }
  if (ring === 3) {
    if (r < 0.12) return 'low';
    if (r < 0.52) return 'medium';
    return 'high';
  }
  // Ring 4
  return r < 0.32 ? 'medium' : 'high';
}

function computeEventRewards(
  rng: SeededRng,
  ring: number,
  difficulty: EventDifficulty,
  kind: WorldEventKind,
): {
  rewardCredits: number;
  rewardRelics: number;
  rewardPartRarity?: Rarity;
  rewardResources: Array<{ id: ResourceId; quality?: ResourceQuality; amount: number }>;
} {
  const ore = rng.pick(RAW_RESOURCES);
  if (difficulty === 'low') {
    const rewardResources: Array<{ id: ResourceId; quality?: ResourceQuality; amount: number }> = [
      { id: ore, quality: 'low', amount: 3 + ring },
    ];
    if (kind === 'debris_field') {
      rewardResources.push({ id: 'alloys', quality: 'low', amount: 1 + Math.min(2, ring) });
    }
    return {
      rewardCredits: 110 + ring * 45,
      rewardRelics: 0,
      rewardPartRarity: undefined,
      rewardResources,
    };
  }

  if (difficulty === 'medium') {
    const rewardResources: Array<{ id: ResourceId; quality?: ResourceQuality; amount: number }> = [
      { id: 'alloys', quality: 'normal', amount: 2 + ring },
      { id: ore, quality: 'normal', amount: 2 + ring },
    ];
    return {
      rewardCredits: 210 + ring * 85,
      rewardRelics: 1,
      rewardPartRarity: ring >= 3 ? 'rare' : 'uncommon',
      rewardResources,
    };
  }

  // high difficulty: gear pieces + Quantum Relics + high credits
  const rewardResources: Array<{ id: ResourceId; quality?: ResourceQuality; amount: number }> = [
    { id: 'alloys', quality: 'high', amount: 2 + ring },
  ];
  return {
    rewardCredits: 340 + ring * 130,
    rewardRelics: Math.max(2, Math.min(4, ring + 1)),
    rewardPartRarity: ring >= 4 ? 'relic' : 'rare',
    rewardResources,
  };
}

function pickOpenSpacePoint(
  state: GameState,
  rng: SeededRng,
  ring: number,
  nearPlayer?: { x: number; y: number; minDist: number; maxDist: number },
): { x: number; y: number } {
  const safeLimit = getRingBoundaryRadius(getMaxSafeRing(state.unlockedTechs), state.worldRadius) - 60;
  const baseBand = RING_BANDS[ring] ?? RING_BANDS[1];
  const band = { minR: Math.min(baseBand.minR, safeLimit - 100), maxR: Math.min(baseBand.maxR, safeLimit) };
  const obstacles = [
    ...state.planets.map((p) => ({ x: p.x, y: p.y, r: p.orbitRadius + 140 })),
    ...state.stations.map((s) => ({ x: s.x, y: s.y, r: s.orbitRadius + 140 })),
    ...getLiveEvents(state).map((ev) => ({ x: ev.x, y: ev.y, r: 420 })),
  ];

  for (let attempt = 0; attempt < 48; attempt++) {
    let x: number;
    let y: number;
    if (nearPlayer) {
      const a = rng.range(0, Math.PI * 2);
      const d = rng.range(nearPlayer.minDist, nearPlayer.maxDist);
      x = Math.round(nearPlayer.x + Math.cos(a) * d);
      y = Math.round(nearPlayer.y + Math.sin(a) * d);
      const rOrigin = Math.hypot(x, y);
      if (rOrigin < 340 || rOrigin > Math.min(state.worldRadius - 220, safeLimit)) continue;
    } else {
      const a = rng.range(0, Math.PI * 2);
      const r = rng.range(band.minR, band.maxR);
      x = Math.round(Math.cos(a) * r);
      y = Math.round(Math.sin(a) * r);
    }

    let clear = true;
    for (const ob of obstacles) {
      if (Math.hypot(x - ob.x, y - ob.y) < ob.r) {
        clear = false;
        break;
      }
    }
    if (clear) return { x, y };
  }

  const fallbackAngle = rng.range(0, Math.PI * 2);
  const fallbackR = (band.minR + band.maxR) * 0.5;
  return {
    x: Math.round(Math.cos(fallbackAngle) * fallbackR),
    y: Math.round(Math.sin(fallbackAngle) * fallbackR),
  };
}

function pickEscortDestination(
  state: GameState,
  x: number,
  y: number,
  rng: SeededRng,
  preferredDifficulty?: EventDifficulty,
): { id: string; name: string; x: number; y: number; orbitRadius: number; dist: number } {
  const safeLimit = getRingBoundaryRadius(getMaxSafeRing(state.unlockedTechs), state.worldRadius);
  const friendlyPorts = [
    ...state.planets
      .filter((p) => p.discovered && p.owner !== 'bandit' && Math.hypot(p.x, p.y) <= safeLimit)
      .map((p) => ({
        id: p.id,
        name: p.name,
        x: p.x,
        y: p.y,
        orbitRadius: p.orbitRadius,
        dist: Math.hypot(p.x - x, p.y - y),
      })),
    ...state.stations
      .filter((s) => s.discovered && Math.hypot(s.x, s.y) <= safeLimit)
      .map((s) => ({
        id: s.id,
        name: s.name,
        x: s.x,
        y: s.y,
        orbitRadius: s.orbitRadius,
        dist: Math.hypot(s.x - x, s.y - y),
      })),
  ];

  const pool =
    friendlyPorts.length > 0
      ? friendlyPorts
      : [
          {
            id: state.planets[0].id,
            name: state.planets[0].name,
            x: state.planets[0].x,
            y: state.planets[0].y,
            orbitRadius: state.planets[0].orbitRadius,
            dist: Math.hypot(state.planets[0].x - x, state.planets[0].y - y),
          },
        ];

  if (preferredDifficulty === 'low') {
    const shortPool = pool.filter((loc) => loc.dist >= 420 && loc.dist <= 1050);
    if (shortPool.length > 0) return rng.pick(shortPool);
  } else if (preferredDifficulty === 'medium') {
    const medPool = pool.filter((loc) => loc.dist >= 1050 && loc.dist <= 1650);
    if (medPool.length > 0) return rng.pick(medPool);
  } else if (preferredDifficulty === 'high') {
    const longPool = pool.filter((loc) => loc.dist >= 1650);
    if (longPool.length > 0) return rng.pick(longPool);
  }

  const ideal = pool.filter((loc) => loc.dist >= 550 && loc.dist <= 2400);
  if (ideal.length > 0) return rng.pick(ideal);

  const farEnough = pool.filter((loc) => loc.dist >= 420);
  if (farEnough.length > 0) return rng.pick(farEnough);
  return pool[0];
}

function pickEventKind(state: GameState, rng: SeededRng): WorldEventKind {
  const live = getLiveEvents(state);
  const allKinds: WorldEventKind[] = ['named_raider', 'debris_field', 'escort_convoy'];
  const missing = allKinds.filter((k) => !live.some((e) => e.kind === k));
  if (missing.length > 0) return rng.pick(missing);
  return rng.pick(allKinds);
}

export function createWorldEvent(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
  options?: {
    kind?: WorldEventKind;
    ring?: number;
    difficulty?: EventDifficulty;
    nearPlayer?: { x: number; y: number; minDist: number; maxDist: number };
  },
): WorldEvent {
  const player = getLocalPlayer(state);
  const playerRing = player
    ? Math.max(1, Math.min(4, Math.ceil(Math.hypot(player.x, player.y) / 950)))
    : 1;
  const maxEventRing = Math.max(1, Math.min(4, getMaxSafeRing(state.unlockedTechs)));
  const ring = Math.min(
    maxEventRing,
    options?.ring ??
      Math.max(1, Math.min(4, playerRing + (rng.next() < 0.25 ? 1 : 0))),
  );
  const kind = options?.kind ?? pickEventKind(state, rng);
  const pos = pickOpenSpacePoint(state, rng, ring, options?.nearPlayer);

  if (kind === 'named_raider') {
    const difficulty = options?.difficulty ?? rollDifficultyForRing(rng, ring);
    const rewards = computeEventRewards(rng, ring, difficulty, kind);
    const raiderName = rng.pick(RAIDER_NAMES);
    const threatNote =
      difficulty === 'high'
        ? 'Heavy raider boss + escort wing.'
        : difficulty === 'medium'
          ? 'Armed raider + wingman.'
          : 'Solo frontier raider.';
    return {
      id: nextId('wev'),
      kind,
      phase: 'uninvestigated',
      difficulty,
      ring,
      x: pos.x,
      y: pos.y,
      title: `Wanted: ${raiderName}`,
      description: `${threatNote} Defeat ${raiderName} in Ring ${ring} to claim bounty payout.`,
      expiresIn: 300,
      tracked: false,
      raiderName,
      ...rewards,
    };
  }

  if (kind === 'debris_field') {
    const difficulty = options?.difficulty ?? rollDifficultyForRing(rng, ring);
    const rewards = computeEventRewards(rng, ring, difficulty, kind);
    const debrisName = rng.pick(DEBRIS_NAMES);
    const hasTrap = difficulty !== 'low';
    return {
      id: nextId('wev'),
      kind,
      phase: 'uninvestigated',
      difficulty,
      ring,
      x: pos.x,
      y: pos.y,
      title: debrisName,
      description: hasTrap
        ? `Wreckage detected in Ring ${ring} (scavenger signatures nearby). Fly inside the ring and choose EXTRACT to begin salvage.`
        : `Safe drifting wreckage in Ring ${ring}. Fly inside the ring and choose EXTRACT to recover salvage.`,
      expiresIn: 290,
      tracked: false,
      salvageStarted: false,
      salvageProgress: 0,
      salvageDuration: 3.5,
      hasTrap,
      trapTriggered: false,
      ...rewards,
    };
  }

  // escort_convoy — difficulty derives directly from escort distance (unless explicitly overridden)
  const dest = pickEscortDestination(state, pos.x, pos.y, rng, options?.difficulty);
  const distDifficulty: EventDifficulty =
    dest.dist >= 1650 || (ring >= 3 && dest.dist >= 1350)
      ? 'high'
      : dest.dist >= 1050 || ring >= 2
        ? 'medium'
        : 'low';
  const difficulty = options?.difficulty ?? distDifficulty;
  const rewards = computeEventRewards(rng, ring, difficulty, kind);
  const shipName = rng.pick(ESCORT_SHIP_NAMES);
  return {
    id: nextId('wev'),
    kind: 'escort_convoy',
    phase: 'uninvestigated',
    difficulty,
    ring,
    x: pos.x,
    y: pos.y,
    title: `Escort: ${shipName}`,
    description: `${shipName} needs armed escort ${Math.round(dest.dist)}m to ${dest.name}. Fly into its circle and tap ESCORT.`,
    expiresIn: 310,
    tracked: false,
    escortShipName: shipName,
    destLocationId: dest.id,
    escortStarted: false,
    escortStartDist: Math.max(200, dest.dist),
    escortWavesSpawned: 0,
    ...rewards,
  };
}

export function spawnInitialWorldEvent(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
): WorldEvent {
  const player = getLocalPlayer(state);
  const ev = createWorldEvent(state, rng, nextId, {
    kind: 'debris_field',
    ring: 1,
    difficulty: 'low',
    nearPlayer: player
      ? { x: player.x, y: player.y, minDist: 560, maxDist: 860 }
      : undefined,
  });
  state.worldEvents.push(ev);
  return ev;
}

export function trackWorldEvent(state: GameState, eventId: string | null): void {
  for (const ev of state.worldEvents) {
    ev.tracked = Boolean(
      eventId &&
        ev.id === eventId &&
        (ev.phase === 'uninvestigated' || ev.phase === 'active'),
    );
  }
}

export function dismissWorldEvent(
  state: GameState,
  eventId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const ev = state.worldEvents.find((e) => e.id === eventId);
  if (!ev || (ev.phase !== 'uninvestigated' && ev.phase !== 'active')) return false;
  if (ev.kind === 'escort_convoy' && ev.phase === 'active' && ev.escortStarted) {
    return false;
  }

  ev.phase = 'failed';
  ev.tracked = false;

  if (ev.escortShipId) {
    state.enemies = state.enemies.filter((e) => e.id !== ev.escortShipId);
  }

  emit({
    kind: 'info',
    text: '',
    suppressToast: true,
  });
  return true;
}

function awardEventPayout(
  state: GameState,
  player: PlayerShip,
  ev: WorldEvent,
  worldX: number,
  worldY: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const stats = computeShipStats(player, state.unlockedTechs);

  if (ev.rewardCredits > 0) {
    player.credits += ev.rewardCredits;
    player.stats.creditsEarned += ev.rewardCredits;
    emit({
      kind: 'loot',
      text: '',
      suppressToast: true,
      lootPopup: { kind: 'credits', amount: ev.rewardCredits },
      sfx: 'victory',
      worldX: player.x,
      worldY: player.y,
    });
  }

  for (const resReward of ev.rewardResources ?? []) {
    if (resReward.amount <= 0) continue;
    const free = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(player));
    const direct = Math.min(free, resReward.amount);
    const drop = resReward.amount - direct;
    const q = resReward.quality ?? 'low';
    if (direct > 0) {
      addCargo(player.cargo, resReward.id, direct, q);
      emit({
        kind: 'loot',
        text: '',
        suppressToast: true,
        lootPopup: {
          kind: 'resource',
          resourceId: resReward.id,
          amount: direct,
          quality: RESOURCES[resReward.id].rated ? q : undefined,
        },
        worldX: player.x,
        worldY: player.y,
      });
    }
    if (drop > 0) {
      const a = rng.range(0, Math.PI * 2);
      state.lootDrops.push({
        id: nextId('loot'),
        x: worldX + Math.cos(a) * 18,
        y: worldY + Math.sin(a) * 18,
        vx: Math.cos(a) * 34,
        vy: Math.sin(a) * 34,
        ttl: 85,
        resource: { id: resReward.id, quality: q, amount: drop },
      });
    }
  }

  if (ev.rewardRelics > 0) {
    const free = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(player));
    const direct = Math.min(free, ev.rewardRelics);
    const drop = ev.rewardRelics - direct;
    if (direct > 0) {
      addCargo(player.cargo, 'relics', direct);
      emit({
        kind: 'loot',
        text: '',
        suppressToast: true,
        lootPopup: {
          kind: 'resource',
          resourceId: 'relics',
          amount: direct,
        },
        worldX: player.x,
        worldY: player.y,
      });
    }
    if (drop > 0) {
      state.lootDrops.push({
        id: nextId('loot'),
        x: worldX + 14,
        y: worldY - 12,
        vx: 26,
        vy: -22,
        ttl: 85,
        resource: { id: 'relics', amount: drop },
      });
    }
  }

  if (ev.rewardPartRarity) {
    const tier = Math.max(1, Math.min(4, ev.ring));
    const part = generateShipPart(
      rng,
      nextId('part'),
      tier,
      ev.difficulty === 'high' ? 0.3 : 0.1,
      undefined,
      ev.rewardPartRarity,
    );
    if (getPlayerCargoUsed(player) < stats.cargoCapacity) {
      player.inventory.push(part);
      emit({
        kind: 'loot',
        text: '',
        suppressToast: true,
        lootPopup: {
          kind: 'part',
          partName: part.name,
          rarity: part.rarity,
        },
        sfx: 'loot',
        worldX: player.x,
        worldY: player.y,
      });
    } else {
      state.lootDrops.push({
        id: nextId('loot'),
        x: worldX - 18,
        y: worldY + 14,
        vx: -28,
        vy: 24,
        ttl: 85,
        part,
      });
    }
  }
}

function revealWorldEvent(
  state: GameState,
  ev: WorldEvent,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  ev.phase = 'active';

  if (ev.kind === 'named_raider') {
    const tier = Math.max(1, Math.min(4, ev.ring));
    const diffMult = ev.difficulty === 'high' ? 1.45 : ev.difficulty === 'medium' ? 1.15 : 0.85;
    const maxHp = Math.round((150 + tier * 105) * diffMult);
    const maxShield = Math.round((30 + tier * 20) * diffMult);
    const isHeavy = ev.difficulty === 'high' || tier >= 4;
    const boss = createEnemyShip({
      id: nextId('enemy'),
      name: ev.raiderName ?? 'Wanted Raider',
      kind: 'bounty',
      enemyClass: isHeavy ? 'dreadnought' : 'standard',
      weaponArchetype: ev.difficulty === 'high' ? 'missile' : ev.difficulty === 'medium' ? 'rail' : 'pulse',
      aoeShieldRadius: ev.difficulty === 'high' ? 105 : undefined,
      aoeShieldDps: ev.difficulty === 'high' ? 12 + tier * 2 : undefined,
      breakableParts: isHeavy ? createDreadnoughtBreakableParts() : undefined,
      faction: 'bandit',
      disposition: 'hostile',
      provoked: false,
      x: ev.x,
      y: ev.y,
      angle: rng.range(0, Math.PI * 2),
      hp: maxHp,
      maxShield,
      speed: 162 + tier * 12,
      damage: Math.round((11 + tier * 4) * diffMult),
      range: 410,
      fireRate: ev.difficulty === 'high' ? 1.85 : 1.55,
      fireCooldown: 0.55,
      tier,
      homeX: ev.x,
      homeY: ev.y,
      eventId: ev.id,
      stolenCargo:
        ev.difficulty === 'low'
          ? []
          : [{ id: 'alloys', quality: qualityForRing(tier), amount: rng.int(1, 2) }],
    });
    state.enemies.push(boss);
    ev.raiderShipId = boss.id;

    // Spawn wingmen based on difficulty
    const wingmanCount = ev.difficulty === 'high' ? 2 : ev.difficulty === 'medium' ? 1 : 0;
    if (wingmanCount > 0) {
      spawnEventAmbush(
        state,
        ev,
        ev.x,
        ev.y,
        wingmanCount,
        'Raider Escort',
        rng,
        nextId,
        emit,
      );
    }

    emit({
      kind: 'alert',
      text: '',
      suppressToast: true,
      sfx: 'alert',
      worldX: ev.x,
      worldY: ev.y,
    });
    return;
  }

  if (ev.kind === 'debris_field') {
    ev.salvageStarted = false;
    ev.salvageProgress = 0;
    ev.salvageDuration = ev.salvageDuration ?? 3.5;
    emit({
      kind: 'event',
      text: '',
      suppressToast: true,
      sfx: 'probe',
      worldX: ev.x,
      worldY: ev.y,
    });
    return;
  }

  // escort_convoy
  const dest = ev.destLocationId ? getLocationById(state, ev.destLocationId) : null;
  const tier = Math.max(1, Math.min(4, ev.ring));
  const escortShip = createEnemyShip({
    id: nextId('enemy'),
    name: ev.escortShipName ?? 'Stranded Freighter',
    kind: 'escort_npc',
    enemyClass: 'standard',
    weaponArchetype: 'pulse',
    faction: 'player',
    disposition: 'friendly',
    provoked: false,
    x: ev.x,
    y: ev.y,
    angle: dest ? Math.atan2(dest.y - ev.y, dest.x - ev.x) : 0,
    hp: 165 + tier * 55,
    maxShield: 55 + tier * 20,
    speed: 132,
    damage: 10,
    range: 280,
    fireRate: 1.0,
    fireCooldown: 0.6,
    tier,
    homeX: ev.x,
    homeY: ev.y,
    destX: dest?.x,
    destY: dest?.y,
    eventId: ev.id,
    stolenCargo: [],
  });
  state.enemies.push(escortShip);
  ev.escortShipId = escortShip.id;
  ev.escortStarted = false;
  ev.escortStartDist = dest
    ? Math.max(200, Math.hypot(dest.x - ev.x, dest.y - ev.y))
    : 900;

  emit({
    kind: 'event',
    text: '',
    suppressToast: true,
    sfx: 'probe',
    worldX: ev.x,
    worldY: ev.y,
  });
}

export function startSalvageEvent(
  state: GameState,
  player: PlayerShip,
  eventId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!player.alive) return false;
  const ev = state.worldEvents.find(
    (e) => e.id === eventId && e.kind === 'debris_field' && e.phase === 'active',
  );
  if (!ev) return false;

  const dist = Math.hypot(player.x - ev.x, player.y - ev.y);
  if (dist > DEBRIS_SALVAGE_RADIUS + 20) return false;

  if (ev.salvageStarted) {
    ev.salvageStarted = false;
    return true;
  }

  ev.salvageStarted = true;
  emit({
    kind: 'event',
    text: '',
    suppressToast: true,
    sfx: 'extract',
    worldX: ev.x,
    worldY: ev.y,
  });
  return true;
}

export function startEscortEvent(
  state: GameState,
  player: PlayerShip,
  eventId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!player.alive) return false;
  const ev = state.worldEvents.find(
    (e) => e.id === eventId && e.kind === 'escort_convoy' && e.phase === 'active',
  );
  if (!ev || ev.escortStarted) return false;

  const ship = state.enemies.find((e) => e.id === ev.escortShipId && e.hp > 0);
  if (!ship) return false;

  const dist = Math.hypot(player.x - ship.x, player.y - ship.y);
  if (dist > ESCORT_INTERACT_RADIUS + 30) return false;

  ev.escortStarted = true;
  ev.tracked = true;
  for (const other of state.worldEvents) {
    if (other.id !== ev.id) other.tracked = false;
  }

  const dest = ev.destLocationId ? getLocationById(state, ev.destLocationId) : null;
  if (dest) {
    ship.destX = dest.x;
    ship.destY = dest.y;
    ev.escortStartDist = Math.max(200, Math.hypot(dest.x - ship.x, dest.y - ship.y));
  }

  emit({
    kind: 'event',
    text: '',
    suppressToast: true,
    sfx: 'probe',
    worldX: ship.x,
    worldY: ship.y,
  });
  return true;
}

function spawnEventAmbush(
  state: GameState,
  ev: WorldEvent,
  centerX: number,
  centerY: number,
  count: number,
  label: string,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const tier = Math.max(1, Math.min(4, ev.ring));
  const diffScale = ev.difficulty === 'high' ? 1.3 : ev.difficulty === 'medium' ? 1.05 : 0.85;
  for (let i = 0; i < count; i++) {
    const a = rng.range(0, Math.PI * 2);
    const offset = rng.range(240, 340);
    const ex = centerX + Math.cos(a) * offset;
    const ey = centerY + Math.sin(a) * offset;
    const raider = createEnemyShip({
      id: nextId('enemy'),
      name: label,
      kind: 'bandit',
      enemyClass: 'standard',
      weaponArchetype: (tier >= 3 || ev.difficulty === 'high') && i === 0 ? 'missile' : 'pulse',
      faction: 'bandit',
      disposition: 'hostile',
      provoked: true,
      aiState: 'chasing',
      x: ex,
      y: ey,
      angle: a + Math.PI,
      hp: Math.round((56 + tier * 32) * diffScale),
      maxShield: Math.round((12 + tier * 9) * diffScale),
      speed: 158 + tier * 10,
      damage: Math.round((7 + tier * 3) * diffScale),
      range: 345,
      fireRate: 1.35,
      fireCooldown: 0.5,
      tier,
      homeX: centerX,
      homeY: centerY,
      eventId: ev.id,
      stolenCargo:
        i === 0
          ? [{ id: rng.pick(RAW_RESOURCES), quality: qualityForRing(tier), amount: 1 }]
          : [],
    });
    state.enemies.push(raider);
  }

  emit({
    kind: 'alert',
    text: '',
    suppressToast: true,
    sfx: 'alert',
    worldX: centerX,
    worldY: centerY,
  });
}

export function onEventEnemyKilled(
  state: GameState,
  enemy: EnemyShip,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!enemy.eventId) return;
  const ev = state.worldEvents.find((e) => e.id === enemy.eventId);
  if (!ev || ev.phase !== 'active') return;

  const player = getLocalPlayer(state);

  if (ev.kind === 'named_raider' && ev.raiderShipId === enemy.id) {
    ev.phase = 'completed';
    ev.tracked = false;
    if (player) {
      player.stats.bountiesClaimed += 1;
      awardEventPayout(state, player, ev, enemy.x, enemy.y, rng, nextId, emit);
    }
    return;
  }

  if (ev.kind === 'escort_convoy' && ev.escortShipId === enemy.id) {
    ev.phase = 'failed';
    ev.tracked = false;
    state.lootDrops.push({
      id: nextId('loot'),
      x: enemy.x,
      y: enemy.y,
      vx: 18,
      vy: 14,
      ttl: 65,
      resource: { id: 'alloys', quality: qualityForRing(ev.ring), amount: 1 },
    });
    emit({
      kind: 'alert',
      text: '',
      suppressToast: true,
      sfx: 'explode',
      worldX: enemy.x,
      worldY: enemy.y,
    });
  }
}

export function getNearbyInteractableEvent(
  state: GameState,
  player: PlayerShip,
): { event: WorldEvent; dist: number; inInteractRange: boolean } | null {
  let best: { event: WorldEvent; dist: number; inInteractRange: boolean } | null = null;
  for (const ev of state.worldEvents ?? []) {
    if (ev.phase !== 'active') continue;
    if (ev.kind === 'debris_field') {
      const dist = Math.hypot(player.x - ev.x, player.y - ev.y);
      if (dist <= DEBRIS_SALVAGE_RADIUS * 1.45 && (!best || dist < best.dist)) {
        best = { event: ev, dist, inInteractRange: dist <= DEBRIS_SALVAGE_RADIUS + 15 };
      }
    } else if (ev.kind === 'escort_convoy') {
      const ship = state.enemies.find((e) => e.id === ev.escortShipId && e.hp > 0);
      if (!ship) continue;
      const dist = Math.hypot(player.x - ship.x, player.y - ship.y);
      if (dist <= ESCORT_INTERACT_RADIUS * 1.45 && (!best || dist < best.dist)) {
        best = { event: ev, dist, inInteractRange: dist <= ESCORT_INTERACT_RADIUS + 20 };
      }
    }
  }
  return best;
}

export function tickWorldEvents(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!Array.isArray(state.worldEvents)) {
    state.worldEvents = [];
  }

  const players = Object.values(state.players).filter((p) => p.alive);
  const localPlayer = getLocalPlayer(state);

  // 1. Update live events
  for (const ev of state.worldEvents) {
    if (ev.phase === 'completed' || ev.phase === 'failed') continue;

    if (ev.phase === 'uninvestigated') {
      ev.expiresIn -= dt;
      if (ev.expiresIn <= 0) {
        ev.phase = 'failed';
        ev.tracked = false;
        continue;
      }

      const arrived = players.some(
        (p) => Math.hypot(p.x - ev.x, p.y - ev.y) <= EVENT_INVESTIGATE_RADIUS,
      );
      if (arrived) {
        revealWorldEvent(state, ev, rng, nextId, emit);
      }
      continue;
    }

    // phase === 'active'
    if (ev.kind === 'named_raider') {
      const boss = state.enemies.find((e) => e.id === ev.raiderShipId && e.hp > 0);
      if (boss) {
        ev.x = boss.x;
        ev.y = boss.y;
      } else {
        ev.phase = 'uninvestigated';
        ev.raiderShipId = undefined;
        ev.expiresIn = Math.max(ev.expiresIn, 180);
      }
      continue;
    }

    if (ev.kind === 'debris_field') {
      const salvagingPlayer = players.find(
        (p) => Math.hypot(p.x - ev.x, p.y - ev.y) <= DEBRIS_SALVAGE_RADIUS + 15,
      );
      if (!salvagingPlayer) {
        ev.salvageStarted = false;
        continue;
      }
      // Require explicit player decision to extract (start_salvage)
      if (!ev.salvageStarted) {
        continue;
      }

      const duration = Math.max(1.5, ev.salvageDuration ?? 3.5);
      ev.salvageProgress = Math.min(1, (ev.salvageProgress ?? 0) + dt / duration);

      // Scavenger trap at 40% salvage for medium/high difficulty fields
      if (ev.hasTrap && !ev.trapTriggered && ev.salvageProgress >= 0.4) {
        ev.trapTriggered = true;
        const trapCount = ev.difficulty === 'high' ? 3 : ev.ring >= 3 ? 2 : 1;
        spawnEventAmbush(
          state,
          ev,
          ev.x,
          ev.y,
          trapCount,
          'Wreck Scavenger',
          rng,
          nextId,
          emit,
        );
      }

      if (ev.salvageProgress >= 1) {
        ev.phase = 'completed';
        ev.tracked = false;
        ev.salvageStarted = false;
        awardEventPayout(state, salvagingPlayer, ev, ev.x, ev.y, rng, nextId, emit);
      }
      continue;
    }

    if (ev.kind === 'escort_convoy') {
      const ship = state.enemies.find((e) => e.id === ev.escortShipId && e.hp > 0);
      if (!ship) {
        ev.phase = 'failed';
        ev.tracked = false;
        continue;
      }

      ev.x = ship.x;
      ev.y = ship.y;

      if (!ev.escortStarted) {
        ship.vx *= 0.85;
        ship.vy *= 0.85;
        ev.expiresIn -= dt * 0.5;
        if (ev.expiresIn <= 0) {
          ev.phase = 'failed';
          ev.tracked = false;
          state.enemies = state.enemies.filter((e) => e.id !== ship.id);
        }
        continue;
      }

      const dest = ev.destLocationId ? getLocationById(state, ev.destLocationId) : null;
      if (!dest) {
        ev.phase = 'failed';
        ev.tracked = false;
        continue;
      }

      const dx = dest.x - ship.x;
      const dy = dest.y - ship.y;
      const distToDest = Math.hypot(dx, dy);

      if (distToDest <= dest.orbitRadius + 55) {
        ev.phase = 'completed';
        ev.tracked = false;
        state.enemies = state.enemies.filter((e) => e.id !== ship.id);
        if (localPlayer) {
          awardEventPayout(state, localPlayer, ev, dest.x, dest.y, rng, nextId, emit);
        }
        continue;
      }

      const nearestPlayerDist = players.reduce(
        (best, p) => Math.min(best, Math.hypot(p.x - ship.x, p.y - ship.y)),
        Infinity,
      );
      const paceFactor = nearestPlayerDist > 420 ? 0.35 : 1.0;
      const desiredSpeed = ship.speed * paceFactor;
      const inv = 1 / Math.max(1, distToDest);
      const targetVx = dx * inv * desiredSpeed;
      const targetVy = dy * inv * desiredSpeed;
      ship.vx += (targetVx - ship.vx) * Math.min(1, 3.5 * dt);
      ship.vy += (targetVy - ship.vy) * Math.min(1, 3.5 * dt);
      ship.x += ship.vx * dt;
      ship.y += ship.vy * dt;
      ship.angle = Math.atan2(dy, dx);
      ev.x = ship.x;
      ev.y = ship.y;

      const startDist = Math.max(250, ev.escortStartDist ?? 900);
      const progress = Math.max(0, Math.min(1, 1 - distToDest / startDist));
      const waves = ev.escortWavesSpawned ?? 0;
      const maxWaves = ev.difficulty === 'high' ? 3 : ev.difficulty === 'medium' ? 2 : 1;

      if (waves === 0 && progress >= 0.28) {
        ev.escortWavesSpawned = 1;
        spawnEventAmbush(
          state,
          ev,
          ship.x,
          ship.y,
          ev.difficulty === 'high' ? 2 : 1,
          'Convoy Raider',
          rng,
          nextId,
          emit,
        );
      } else if (maxWaves >= 2 && waves === 1 && progress >= 0.58) {
        ev.escortWavesSpawned = 2;
        spawnEventAmbush(
          state,
          ev,
          ship.x,
          ship.y,
          ev.difficulty === 'high' ? 2 : 1,
          'Convoy Interceptor',
          rng,
          nextId,
          emit,
        );
      } else if (maxWaves >= 3 && waves === 2 && progress >= 0.82) {
        ev.escortWavesSpawned = 3;
        spawnEventAmbush(
          state,
          ev,
          ship.x,
          ship.y,
          2,
          'Convoy Striker',
          rng,
          nextId,
          emit,
        );
      }
    }
  }

  if (state.worldEvents.length > 0) {
    state.worldEvents = state.worldEvents.filter(
      (e) => e.phase === 'uninvestigated' || e.phase === 'active',
    );
  }

  // 2. Reduced frequency periodic signal spawning (up to MAX_ACTIVE_WORLD_EVENTS = 2)
  const liveCount = state.worldEvents.length;
  if (liveCount < MAX_ACTIVE_WORLD_EVENTS) {
    state.eventSpawnCooldown = (state.eventSpawnCooldown ?? 90) - dt;
    if (state.eventSpawnCooldown <= 0) {
      const ev = createWorldEvent(state, rng, nextId);
      state.worldEvents.push(ev);
      state.eventSpawnCooldown = rng.range(150, 220);
      emit({
        kind: 'event',
        text: '',
        suppressToast: true,
        sfx: 'probe',
        worldX: ev.x,
        worldY: ev.y,
      });
    }
  }
}
