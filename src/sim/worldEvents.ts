import {
  addCargo,
  getPlayerCargoUsed,
  RARITY_META,
  RAW_RESOURCES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  GameEvent,
  GameState,
  PlayerShip,
  Rarity,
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
export const MAX_ACTIVE_WORLD_EVENTS = 3;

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

function pickOpenSpacePoint(
  state: GameState,
  rng: SeededRng,
  ring: number,
  nearPlayer?: { x: number; y: number; minDist: number; maxDist: number },
): { x: number; y: number } {
  const band = RING_BANDS[ring] ?? RING_BANDS[1];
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
      if (rOrigin < 340 || rOrigin > state.worldRadius - 220) continue;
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
): { id: string; name: string; x: number; y: number; orbitRadius: number } {
  const friendlyPorts = [
    ...state.planets
      .filter((p) => p.discovered && p.owner !== 'bandit')
      .map((p) => ({
        id: p.id,
        name: p.name,
        x: p.x,
        y: p.y,
        orbitRadius: p.orbitRadius,
      })),
    ...state.stations
      .filter((s) => s.discovered)
      .map((s) => ({
        id: s.id,
        name: s.name,
        x: s.x,
        y: s.y,
        orbitRadius: s.orbitRadius,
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
          },
        ];

  // Prefer a destination between 750 and 1650 units away for a snappy, exciting escort run
  const ideal = pool.filter((loc) => {
    const d = Math.hypot(loc.x - x, loc.y - y);
    return d >= 700 && d <= 1700;
  });
  if (ideal.length > 0) return rng.pick(ideal);

  const farEnough = pool.filter((loc) => Math.hypot(loc.x - x, loc.y - y) >= 450);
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
    nearPlayer?: { x: number; y: number; minDist: number; maxDist: number };
  },
): WorldEvent {
  const player = getLocalPlayer(state);
  const playerRing = player
    ? Math.max(1, Math.min(4, Math.ceil(Math.hypot(player.x, player.y) / 950)))
    : 1;
  const ring =
    options?.ring ??
    Math.max(1, Math.min(4, playerRing + (rng.next() < 0.35 ? 1 : 0)));
  const kind = options?.kind ?? pickEventKind(state, rng);
  const pos = pickOpenSpacePoint(state, rng, ring, options?.nearPlayer);

  const rarity: Rarity =
    ring >= 4 ? 'relic' : ring === 3 ? 'rare' : ring === 2 ? 'uncommon' : 'common';

  if (kind === 'named_raider') {
    const raiderName = rng.pick(RAIDER_NAMES);
    return {
      id: nextId('wev'),
      kind,
      phase: 'uninvestigated',
      ring,
      x: pos.x,
      y: pos.y,
      title: `Wanted: ${raiderName}`,
      description: `High-value raider ${raiderName} spotted in Ring ${ring}. Destroy them for instant bounty credits, Quantum Relics, and gear.`,
      expiresIn: 270,
      tracked: false,
      raiderName,
      rewardCredits: 260 + ring * 130,
      rewardRelics: Math.max(1, ring),
      rewardPartRarity: ring >= 2 ? rarity : 'uncommon',
    };
  }

  if (kind === 'debris_field') {
    const debrisName = rng.pick(DEBRIS_NAMES);
    const hasTrap = ring >= 2 ? rng.next() < 0.55 : false;
    return {
      id: nextId('wev'),
      kind,
      phase: 'uninvestigated',
      ring,
      x: pos.x,
      y: pos.y,
      title: debrisName,
      description: `Drifting wreckage detected in Ring ${ring}. Orbit inside the salvage ring to recover Alloys, Quantum Relics, and gear.`,
      expiresIn: 260,
      tracked: false,
      salvageProgress: 0,
      salvageDuration: 3.5,
      hasTrap,
      trapTriggered: false,
      rewardCredits: 130 + ring * 75,
      rewardRelics: ring >= 3 ? 2 : 1,
      rewardPartRarity: ring >= 2 ? rarity : undefined,
    };
  }

  // escort_convoy
  const shipName = rng.pick(ESCORT_SHIP_NAMES);
  const dest = pickEscortDestination(state, pos.x, pos.y, rng);
  return {
    id: nextId('wev'),
    kind: 'escort_convoy',
    phase: 'uninvestigated',
    ring,
    x: pos.x,
    y: pos.y,
    title: `Escort: ${shipName}`,
    description: `${shipName} is stranded in Ring ${ring} and requesting armed escort to ${dest.name}. Fly into its interaction circle and tap ESCORT.`,
    expiresIn: 290,
    tracked: false,
    escortShipName: shipName,
    destLocationId: dest.id,
    escortStarted: false,
    escortWavesSpawned: 0,
    rewardCredits: 290 + ring * 135,
    rewardRelics: Math.max(1, ring),
    rewardPartRarity: ring >= 2 ? rarity : 'uncommon',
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
    nearPlayer: player
      ? { x: player.x, y: player.y, minDist: 560, maxDist: 860 }
      : undefined,
  });
  state.worldEvents.push(ev);
  return ev;
}

export function trackWorldEvent(state: GameState, eventId: string | null): void {
  for (const ev of state.worldEvents) {
    ev.tracked = Boolean(eventId && ev.id === eventId && (ev.phase === 'uninvestigated' || ev.phase === 'active'));
  }
}

export function dismissWorldEvent(
  state: GameState,
  eventId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const ev = state.worldEvents.find((e) => e.id === eventId);
  if (!ev || (ev.phase !== 'uninvestigated' && ev.phase !== 'active')) return false;
  // Don't allow dismissing an escort while actively mid-escort
  if (ev.kind === 'escort_convoy' && ev.phase === 'active' && ev.escortStarted) {
    return false;
  }

  ev.phase = 'failed';
  ev.tracked = false;

  // Clean up any non-hostile escort ship awaiting start
  if (ev.escortShipId) {
    state.enemies = state.enemies.filter((e) => e.id !== ev.escortShipId);
  }

  emit({
    kind: 'info',
    text: 'Signal dismissed from scanner.',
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
  headlinePrefix: string,
): void {
  player.credits += ev.rewardCredits;
  player.stats.creditsEarned += ev.rewardCredits;

  const stats = computeShipStats(player, state.unlockedTechs);
  let extraMsg = '';

  if (ev.rewardRelics > 0) {
    const free = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(player));
    const direct = Math.min(free, ev.rewardRelics);
    const drop = ev.rewardRelics - direct;
    if (direct > 0) {
      addCargo(player.cargo, 'relics', direct);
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
    extraMsg += `, +${ev.rewardRelics} QRL`;
  }

  if (ev.rewardPartRarity) {
    const tier = Math.max(1, Math.min(4, ev.ring));
    const part = generateShipPart(
      rng,
      nextId('part'),
      tier,
      ev.ring >= 3 ? 0.25 : 0.08,
      undefined,
      ev.rewardPartRarity,
    );
    if (getPlayerCargoUsed(player) < stats.cargoCapacity) {
      player.inventory.push(part);
      extraMsg += `, +${part.name} (${RARITY_META[part.rarity].name})`;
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
      extraMsg += `, +${part.name} dropped`;
    }
  }

  emit({
    kind: 'event',
    text: `${headlinePrefix} (+${ev.rewardCredits} CR${extraMsg})`,
    sfx: 'victory',
    worldX,
    worldY,
  });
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
    const maxHp = 165 + tier * 110;
    const maxShield = 36 + tier * 22;
    const boss = createEnemyShip({
      id: nextId('enemy'),
      name: ev.raiderName ?? 'Wanted Raider',
      kind: 'bounty',
      enemyClass: tier >= 4 ? 'dreadnought' : 'standard',
      weaponArchetype: tier >= 3 ? 'missile' : 'rail',
      aoeShieldRadius: tier >= 3 ? 95 : undefined,
      aoeShieldDps: tier >= 3 ? 11 : undefined,
      breakableParts: tier >= 4 ? createDreadnoughtBreakableParts() : undefined,
      faction: 'bandit',
      disposition: 'hostile',
      provoked: false,
      x: ev.x,
      y: ev.y,
      angle: rng.range(0, Math.PI * 2),
      hp: maxHp,
      maxShield,
      speed: 170 + tier * 12,
      damage: 12 + tier * 4,
      range: 410,
      fireRate: 1.75,
      fireCooldown: 0.55,
      tier,
      homeX: ev.x,
      homeY: ev.y,
      eventId: ev.id,
      stolenCargo: [
        { id: 'alloys', quality: qualityForRing(tier), amount: rng.int(1, 3) },
      ],
    });
    state.enemies.push(boss);
    ev.raiderShipId = boss.id;
    emit({
      kind: 'alert',
      text: `Signal identified: Wanted Raider ${boss.name} spotted!`,
      sfx: 'alert',
      worldX: ev.x,
      worldY: ev.y,
    });
    return;
  }

  if (ev.kind === 'debris_field') {
    ev.salvageProgress = 0;
    ev.salvageDuration = ev.salvageDuration ?? 3.5;
    emit({
      kind: 'event',
      text: `Signal identified: ${ev.title} — orbit inside the ring to salvage!`,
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
    hp: 160 + tier * 55,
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
    text: `Distress call: ${escortShip.name} needs escort to ${dest?.name ?? 'port'} — enter its ring & tap ESCORT.`,
    sfx: 'probe',
    worldX: ev.x,
    worldY: ev.y,
  });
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
    text: `Escort underway! Protect ${ship.name} to ${dest?.name ?? 'destination'}.`,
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
      weaponArchetype: tier >= 3 && i === 0 ? 'missile' : 'pulse',
      faction: 'bandit',
      disposition: 'hostile',
      provoked: true,
      aiState: 'chasing',
      x: ex,
      y: ey,
      angle: a + Math.PI,
      hp: 58 + tier * 30,
      maxShield: 12 + tier * 8,
      speed: 158 + tier * 10,
      damage: 7 + tier * 3,
      range: 340,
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
    text: `${label} ambush detected!`,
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

  // Named Raider defeated -> immediate payout!
  if (ev.kind === 'named_raider' && ev.raiderShipId === enemy.id) {
    ev.phase = 'completed';
    ev.tracked = false;
    if (player) {
      player.stats.bountiesClaimed += 1;
      awardEventPayout(
        state,
        player,
        ev,
        enemy.x,
        enemy.y,
        rng,
        nextId,
        emit,
        `★ ${enemy.name} defeated!`,
      );
    }
    return;
  }

  // Escort NPC destroyed -> escort failed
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
      text: `Escort failed — ${enemy.name} was destroyed by raiders!`,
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
        best = { event: ev, dist, inInteractRange: dist <= DEBRIS_SALVAGE_RADIUS + 10 };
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

      // Check if any player came within sensor investigation range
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
        // Boss was cleared (e.g. on player death cleanup) -> allow re-investigation or reset
        ev.phase = 'uninvestigated';
        ev.raiderShipId = undefined;
        ev.expiresIn = Math.max(ev.expiresIn, 180);
      }
      continue;
    }

    if (ev.kind === 'debris_field') {
      const salvagingPlayer = players.find(
        (p) => Math.hypot(p.x - ev.x, p.y - ev.y) <= DEBRIS_SALVAGE_RADIUS,
      );
      if (salvagingPlayer) {
        const duration = Math.max(1.5, ev.salvageDuration ?? 3.5);
        ev.salvageProgress = Math.min(1, (ev.salvageProgress ?? 0) + dt / duration);

        // Optional Scavenger trap at 40% salvage in Rings 2+
        if (ev.hasTrap && !ev.trapTriggered && ev.salvageProgress >= 0.4) {
          ev.trapTriggered = true;
          spawnEventAmbush(
            state,
            ev,
            ev.x,
            ev.y,
            ev.ring >= 3 ? 2 : 1,
            'Wreck Scavenger',
            rng,
            nextId,
            emit,
          );
        }

        if (ev.salvageProgress >= 1) {
          ev.phase = 'completed';
          ev.tracked = false;

          // Pop open salvage cache crates + instant credits/relics
          const q = qualityForRing(ev.ring);
          const alloyAmt = 2 + ev.ring;
          const oreRes = rng.pick(RAW_RESOURCES);
          const oreAmt = 2 + ev.ring;
          const a1 = rng.range(0, Math.PI * 2);
          state.lootDrops.push(
            {
              id: nextId('loot'),
              x: ev.x + Math.cos(a1) * 18,
              y: ev.y + Math.sin(a1) * 18,
              vx: Math.cos(a1) * 45,
              vy: Math.sin(a1) * 45,
              ttl: 85,
              resource: { id: 'alloys', quality: q, amount: alloyAmt },
            },
            {
              id: nextId('loot'),
              x: ev.x - Math.cos(a1) * 18,
              y: ev.y - Math.sin(a1) * 18,
              vx: -Math.cos(a1) * 42,
              vy: -Math.sin(a1) * 42,
              ttl: 85,
              resource: { id: oreRes, quality: q, amount: oreAmt },
            },
          );

          awardEventPayout(
            state,
            salvagingPlayer,
            ev,
            ev.x,
            ev.y,
            rng,
            nextId,
            emit,
            `★ ${ev.title} salvaged!`,
          );
        }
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
        // Hold steady in space awaiting player to enter interaction circle & tap ESCORT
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

      // Arrived safely!
      if (distToDest <= dest.orbitRadius + 55) {
        ev.phase = 'completed';
        ev.tracked = false;
        state.enemies = state.enemies.filter((e) => e.id !== ship.id);
        if (localPlayer) {
          awardEventPayout(
            state,
            localPlayer,
            ev,
            dest.x,
            dest.y,
            rng,
            nextId,
            emit,
            `★ ${ship.name} reached ${dest.name} safely!`,
          );
        }
        continue;
      }

      // Move convoy toward destination; slow down gently if player falls behind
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

      // Spawn ambush waves along the transit route (35% and 70% progress)
      const startDist = Math.max(250, ev.escortStartDist ?? 900);
      const progress = Math.max(0, Math.min(1, 1 - distToDest / startDist));
      const waves = ev.escortWavesSpawned ?? 0;
      const maxWaves = ev.ring >= 2 ? 2 : 1;
      if (waves === 0 && progress >= 0.32) {
        ev.escortWavesSpawned = 1;
        spawnEventAmbush(
          state,
          ev,
          ship.x,
          ship.y,
          ev.ring >= 3 ? 2 : 1,
          'Convoy Raider',
          rng,
          nextId,
          emit,
        );
      } else if (maxWaves >= 2 && waves === 1 && progress >= 0.68) {
        ev.escortWavesSpawned = 2;
        spawnEventAmbush(
          state,
          ev,
          ship.x,
          ship.y,
          2,
          'Convoy Interceptor',
          rng,
          nextId,
          emit,
        );
      }
    }
  }

  // Prune finished events so state stays lean (keep no stale tombstones)
  if (state.worldEvents.length > 0) {
    state.worldEvents = state.worldEvents.filter(
      (e) => e.phase === 'uninvestigated' || e.phase === 'active',
    );
  }

  // 2. Periodic new signal spawning (up to MAX_ACTIVE_WORLD_EVENTS live signals)
  const liveCount = state.worldEvents.length;
  if (liveCount < MAX_ACTIVE_WORLD_EVENTS) {
    state.eventSpawnCooldown = (state.eventSpawnCooldown ?? 30) - dt;
    if (state.eventSpawnCooldown <= 0) {
      const ev = createWorldEvent(state, rng, nextId);
      state.worldEvents.push(ev);
      state.eventSpawnCooldown = rng.range(45, 70);
      emit({
        kind: 'event',
        text: `New frontier signal detected in Ring ${ev.ring} — check edge tag or Star Map to investigate.`,
        suppressToast: liveCount > 0,
        sfx: 'probe',
        worldX: ev.x,
        worldY: ev.y,
      });
    }
  }
}
