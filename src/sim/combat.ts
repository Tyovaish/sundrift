import {
  addCargo,
  BOOST_EXHAUST_COOLDOWN_SEC,
  BOOST_FUEL_DRAIN_PER_SEC,
  cloneCargo,
  emptyCargo,
  getCargoUsed,
  getMaxSafeRing,
  getRingBoundaryRadius,
  RING_HAZARD_GRACE_DEPTH,
  RING_HAZARD_GRACE_SECONDS,
  getPlayerCargoUsed,
  getRingAtPosition,
  listCargoEntries,
  MINE_DEFAULTS,
  PLANET_DEFENSE_LEVELS,
  RESOURCES,
  WEAPON_ARCHETYPES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  GameEvent,
  GameState,
  LootDrop,
  Planet,
  PlayerShip,
  Projectile,
  ShipPart,
  SpaceMine,
} from '../core/types';
import {
  createDreadnoughtShip,
  createEnemyShip,
  createPackSquad,
  createScoutShip,
  getEffectiveVisionRadius,
  qualityForRing,
  spawnPlanetMines,
  tierDifficultyScale,
} from './enemyFactory';
import { revealFogAt } from './galaxyGen';
import {
  computeShipStats,
  createStarterLoadout,
  generateShipPart,
} from './lootGen';
import { onEventEnemyKilled } from './worldEvents';

function normalizeAngle(a: number): number {
  let res = a;
  while (res > Math.PI) res -= Math.PI * 2;
  while (res < -Math.PI) res += Math.PI * 2;
  return res;
}

function lerpAngle(current: number, target: number, t: number): number {
  const diff = normalizeAngle(target - current);
  return normalizeAngle(current + diff * Math.min(1, t));
}

export function computeInterceptAim(
  shooterX: number,
  shooterY: number,
  targetX: number,
  targetY: number,
  targetVx: number,
  targetVy: number,
  projSpeed: number,
  maxLeadSec = 0.75,
): number {
  const rx = targetX - shooterX;
  const ry = targetY - shooterY;
  const speed = Math.max(1, projSpeed);

  const a = targetVx * targetVx + targetVy * targetVy - speed * speed;
  const b = 2 * (rx * targetVx + ry * targetVy);
  const c = rx * rx + ry * ry;

  let t = 0;
  if (Math.abs(a) < 1e-4) {
    if (Math.abs(b) > 1e-4) {
      const cand = -c / b;
      if (cand > 0) t = cand;
    }
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      const t1 = (-b - sqrtD) / (2 * a);
      const t2 = (-b + sqrtD) / (2 * a);
      if (t1 > 0 && t2 > 0) t = Math.min(t1, t2);
      else if (t1 > 0) t = t1;
      else if (t2 > 0) t = t2;
    }
  }

  t = Math.max(0, Math.min(maxLeadSec, t));
  return Math.atan2(ry + targetVy * t, rx + targetVx * t);
}

function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 0.0001) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const projX = ax + abx * t;
  const projY = ay + aby * t;
  return Math.hypot(px - projX, py - projY);
}

function findNearestPlayer(
  state: GameState,
  x: number,
  y: number,
  excludeFaction?: string,
): { player: PlayerShip; dist: number } | null {
  let best: PlayerShip | null = null;
  let bestDist = Infinity;
  for (const p of Object.values(state.players)) {
    if (!p.alive) continue;
    if (excludeFaction && p.faction === excludeFaction) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

function handlePlayerDeath(
  state: GameState,
  player: PlayerShip,
  killerEnemy: EnemyShip | null,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const deathX = player.x;
  const deathY = player.y;

  const entries = listCargoEntries(player.cargo);
  const hasCargo = entries.length > 0;

  if (hasCargo) {
    player.lastDeathLostCargo = cloneCargo(player.cargo);
    for (const entry of entries) {
      const qty = entry.amount;
      if (qty <= 0) continue;

      if (killerEnemy) {
        killerEnemy.stolenCargo.push({
          id: entry.id,
          quality: entry.quality,
          amount: Math.ceil(qty * 0.5),
        });
      }

      const dropAmt = killerEnemy ? Math.floor(qty * 0.5) : qty;
      if (dropAmt > 0) {
        const a = rng.range(0, Math.PI * 2);
        const spd = rng.range(35, 85);
        state.lootDrops.push({
          id: nextId('loot'),
          x: deathX + Math.cos(a) * 18,
          y: deathY + Math.sin(a) * 18,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          ttl: 90,
          resource: { id: entry.id, quality: entry.quality, amount: dropAmt },
        });
      }
    }
  } else {
    player.lastDeathLostCargo = null;
  }

  player.cargo = emptyCargo();

  const lostEquipment: ShipPart[] = [];
  for (const arr of Object.values(player.loadout)) {
    for (const part of arr) {
      if (part && !part.id.startsWith('starter_')) {
        lostEquipment.push(part);
      }
    }
  }
  for (const part of player.inventory) {
    lostEquipment.push(part);
  }
  player.lastDeathLostEquipment = lostEquipment;
  player.inventory = [];

  player.loadout = createStarterLoadout();
  const stats = computeShipStats(player, state.unlockedTechs);
  while (player.loadout.weapon.length < stats.weaponSlots) {
    player.loadout.weapon.push(null);
  }
  while (player.loadout.storage.length < stats.storageSlots) {
    player.loadout.storage.push(null);
  }
  while (player.loadout.utility.length < stats.utilitySlots) {
    player.loadout.utility.push(null);
  }
  player.weaponCooldowns = new Array(stats.weaponSlots).fill(0);

  player.stats.deaths += 1;
  player.deathModalPending = true;
  player.input.focusEnemyId = null;
  player.extractingPlanetId = null;
  player.extractAccumulator = 0;
  player.depositingPlanetId = null;
  player.depositAccumulator = 0;
  player.sellingStationId = null;
  player.sellAccumulator = 0;
  player.mercenaryHeat = 0;

  let respawnLoc: { x: number; y: number; orbitRadius: number; name: string } | null =
    null;
  let bestDist = Infinity;
  for (const p of state.planets) {
    if (p.owner === 'player') {
      const d = Math.hypot(p.x - deathX, p.y - deathY);
      if (d < bestDist) {
        bestDist = d;
        respawnLoc = p;
      }
    }
  }
  if (!respawnLoc) {
    respawnLoc = state.stations[0] ?? null;
  }

  const respawnX = respawnLoc ? respawnLoc.x + respawnLoc.orbitRadius * 0.85 : 500;
  const respawnY = respawnLoc ? respawnLoc.y : 0;
  player.x = respawnX;
  player.y = respawnY;
  player.vx = 0;
  player.vy = 0;
  player.hp = stats.maxHp;
  player.shield = stats.maxShield;
  player.fuel = stats.fuelMax;
  player.boostCooldown = 0;
  player.shieldCooldown = 0;
  player.alive = true;

  state.enemies = state.enemies.filter((e) => {
    if (e.kind === 'defense_ship' || e.kind === 'escort_npc') return true;
    const nearDeath = Math.hypot(e.x - deathX, e.y - deathY) <= 1100;
    const nearRespawn = Math.hypot(e.x - respawnX, e.y - respawnY) <= 1100;
    const shouldRemove =
      e.kind === 'mercenary' ||
      e.aiState === 'chasing' ||
      e.provoked ||
      (e.disposition === 'hostile' && (nearDeath || nearRespawn));

    if (shouldRemove) {
      if (e.kind === 'bounty' && e.eventId) {
        const ev = (state.worldEvents ?? []).find((we) => we.id === e.eventId);
        if (ev && ev.kind === 'named_raider' && ev.phase === 'active') {
          ev.phase = 'uninvestigated';
          ev.raiderShipId = undefined;
        }
      }
      return false;
    }
    return true;
  });

  state.projectiles = state.projectiles.filter(
    (p) => p.fromPlayer || p.fromFriendlyPlanet,
  );
  for (const m of state.mines ?? []) {
    if (m.owner !== 'player' && m.armed && Math.hypot(m.x - respawnX, m.y - respawnY) <= 550) {
      m.armed = false;
      m.fuseTimer = m.maxFuse;
    }
  }
  state.patrolSpawnCooldown = Math.max(state.patrolSpawnCooldown, 14);

  const lostAnything = hasCargo || lostEquipment.length > 0;
  emit({
    kind: 'alert',
    text: lostAnything
      ? `${player.callsign} hull breached! Cargo & equipment lost, pursuing hostiles cleared — respawned at ${respawnLoc?.name ?? 'Free Port'}.`
      : `${player.callsign} hull breached! Pursuing hostiles cleared — emergency warp to ${respawnLoc?.name ?? 'Free Port'}.`,
    sfx: 'alert',
    worldX: deathX,
    worldY: deathY,
  });
}

function spawnEnemyDrops(
  state: GameState,
  enemy: EnemyShip,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  const baseCredits =
    enemy.kind === 'bounty'
      ? Math.round(90 + enemy.tier * 48)
      : Math.round(24 + enemy.tier * 18);

  const a1 = rng.range(0, Math.PI * 2);
  state.lootDrops.push({
    id: nextId('loot'),
    x: enemy.x,
    y: enemy.y,
    vx: Math.cos(a1) * 42,
    vy: Math.sin(a1) * 42,
    ttl: 60,
    credits: baseCredits,
  });

  for (const entry of enemy.stolenCargo ?? []) {
    if (entry.amount <= 0) continue;
    const a = rng.range(0, Math.PI * 2);
    state.lootDrops.push({
      id: nextId('loot'),
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * 55,
      vy: Math.sin(a) * 55,
      ttl: 70,
      resource: {
        id: entry.id,
        quality: entry.quality ?? qualityForRing(enemy.tier),
        amount: entry.amount,
      },
    });
  }

  // Regular kills typically drop credits only; part drops are rare outside Bounty bosses & Dreadnoughts
  const partChance =
    enemy.kind === 'bounty'
      ? 0.85
      : enemy.kind === 'mercenary'
        ? 0.1
        : enemy.kind === 'patrol'
          ? 0.06
          : 0.04;
  if (rng.next() < partChance) {
    const part = generateShipPart(
      rng,
      nextId('part'),
      enemy.tier,
      enemy.kind === 'bounty' ? 0.28 : 0.05,
    );
    const a = rng.range(0, Math.PI * 2);
    state.lootDrops.push({
      id: nextId('loot'),
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * 35,
      vy: Math.sin(a) * 35,
      ttl: 75,
      part,
    });
  }
}

function pickRandomPort(state: GameState, rng: SeededRng): { x: number; y: number } {
  const ports = [...state.planets, ...state.stations];
  if (ports.length === 0) return { x: 0, y: 0 };
  const chosen = rng.pick(ports);
  return { x: chosen.x, y: chosen.y };
}

function tickMercenaryHeat(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const shouldRoll =
    Math.floor(state.elapsed / 12.0) > Math.floor((state.elapsed - dt) / 12.0);
  const stealthMult = state.unlockedTechs.includes('rel_stealth') ? 0.5 : 1.0;
  let activeMercCount = state.enemies.filter((e) => e.kind === 'mercenary').length;

  for (const player of Object.values(state.players)) {
    if (!player.alive) continue;

    if (player.mercenaryHeat > 0) {
      player.mercenaryHeat = Math.max(0, player.mercenaryHeat - 0.045 * dt);
    }

    if (!shouldRoll || player.mercenaryHeat <= 0.18) continue;
    const playerRing = Math.max(
      1,
      Math.min(4, Math.ceil(Math.hypot(player.x, player.y) / 950)),
    );
    const maxMercs = playerRing === 1 ? 1 : 2;
    if (activeMercCount >= maxMercs) continue;

    const nearDefendedColony = state.planets.some(
      (p) =>
        p.owner === 'player' &&
        (p.defenseLevel ?? 0) >= 1 &&
        Math.hypot(player.x - p.x, player.y - p.y) <= p.orbitRadius * 1.4,
    );
    if (nearDefendedColony) continue;

    const cargoUsed = getCargoUsed(player.cargo);
    const stats = computeShipStats(player, state.unlockedTechs);
    const fillRatio =
      stats.cargoCapacity > 0
        ? Math.min(1, cargoUsed / stats.cargoCapacity)
        : 0;
    const chance = Math.min(
      0.14,
      (player.mercenaryHeat * 0.11 + fillRatio * 0.06) * stealthMult,
    );

    if (rng.next() < chance) {
      const moveSpeed = Math.hypot(player.vx, player.vy);
      const baseAngle =
        moveSpeed > 25 ? Math.atan2(player.vy, player.vx) : player.angle;
      const tier = playerRing;
      const count = player.mercenaryHeat > 0.85 && tier >= 3 && activeMercCount === 0 ? 2 : 1;

      for (let i = 0; i < count; i++) {
        const a = baseAngle + rng.range(-0.85, 0.85);
        const mx = player.x + Math.cos(a) * 580;
        const my = player.y + Math.sin(a) * 580;
        const maxHp = 65 + tier * 32;
        const maxShield = 22 + tier * 12;
        state.enemies.push(
          createEnemyShip({
            id: nextId('enemy'),
            name: count > 1 && i === 1 ? 'Mercenary Striker' : 'Mercenary Interceptor',
            kind: 'mercenary',
            weaponArchetype: tier >= 2 ? 'missile' : 'pulse',
            faction: 'bandit',
            disposition: 'hostile',
            provoked: false,
            aiState: 'chasing',
            x: mx,
            y: my,
            angle: a + Math.PI,
            hp: maxHp,
            maxShield,
            speed: 168 + tier * 10,
            damage: 8 + tier * 4,
            range: 350,
            fireRate: 1.4,
            fireCooldown: 0.5,
            tier,
            homeX: player.x,
            homeY: player.y,
            stolenCargo:
              rng.next() < 0.4
                ? [{ id: 'alloys', quality: qualityForRing(tier), amount: 1 }]
                : [],
          }),
        );
      }

      activeMercCount += count;
      player.mercenaryHeat = Math.max(0, player.mercenaryHeat - 0.42);
      emit({
        kind: 'alert',
        text: 'Mercenary ambush!',
        suppressToast: true,
        sfx: 'alert',
        worldX: player.x,
        worldY: player.y,
      });
    }
  }
}

function maintainAmbientEnemies(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  const nonDefenseCount = state.enemies.filter(
    (e) => e.kind !== 'defense_ship' && e.kind !== 'escort_npc',
  ).length;
  if (nonDefenseCount >= 24) return;
  state.patrolSpawnCooldown -= dt;
  if (state.patrolSpawnCooldown > 0) return;

  state.patrolSpawnCooldown = nonDefenseCount < 15 ? 12 : 22;

  // Reinforce unguarded or under-garrisoned Raider Holdout planets (2 garrisons on Ring 3-4)
  const holdoutPlanets = state.planets.filter((p) => {
    if (p.owner !== 'bandit' || p.defenseHp <= 0) return false;
    const targetGarrison = p.ring >= 3 ? 2 : 1;
    const nearPatrolCount = state.enemies.filter(
      (e) =>
        e.kind === 'patrol' &&
        e.faction === 'bandit' &&
        Math.hypot(e.homeX - p.x, e.homeY - p.y) < 220,
    ).length;
    return nearPatrolCount < targetGarrison;
  });

  if (holdoutPlanets.length > 0 && rng.next() < 0.35) {
    const p = rng.pick(holdoutPlanets);
    const nearPl = findNearestPlayer(state, p.x, p.y);
    if (!nearPl || nearPl.dist > 800) {
      const a = rng.range(0, Math.PI * 2);
      const scale = tierDifficultyScale(p.ring);
      const hp = Math.round((72 + p.ring * 34) * scale);
      const maxShield = Math.round((22 + p.ring * 12) * scale);
      state.enemies.push(
        createEnemyShip({
          id: nextId('enemy'),
          name: p.ring >= 4 ? 'Elite Raider Garrison' : 'Raider Garrison',
          kind: 'patrol',
          weaponArchetype: p.ring >= 3 ? 'missile' : 'pulse',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: false,
          x: p.x + Math.cos(a) * (p.orbitRadius + 55),
          y: p.y + Math.sin(a) * (p.orbitRadius + 55),
          angle: a,
          hp,
          maxShield,
          speed: 150 + p.ring * 10,
          damage: Math.round((8 + p.ring * 3.2) * scale),
          range: p.ring >= 3 ? 385 : 345,
          fireRate: p.ring >= 4 ? 1.45 : 1.3,
          fireCooldown: 0.5,
          tier: p.ring,
          homeX: p.x,
          homeY: p.y,
          stolenCargo:
            rng.next() < 0.35
              ? [{ id: 'alloys', quality: qualityForRing(p.ring), amount: 1 }]
              : [],
        }),
      );
      return;
    }
  }

  const friendlyCount = state.enemies.filter(
    (e) => e.disposition === 'friendly' && e.kind !== 'defense_ship' && e.kind !== 'escort_npc',
  ).length;
  const neutralCount = state.enemies.filter((e) => e.disposition === 'neutral').length;

  // Weight ambient hostile spawns toward outer Rings 3 & 4
  const ringRoll = rng.next();
  const ring =
    ringRoll < 0.1
      ? 1
      : ringRoll < 0.3
        ? 2
        : ringRoll < 0.62
          ? 3
          : 4;
  const minR = ring === 1 ? 660 : 1200 + (ring - 2) * 850;
  const maxR = ring === 1 ? 900 : 1700 + (ring - 2) * 880;
  const angle = rng.range(0, Math.PI * 2);
  const r = rng.range(minR, maxR);
  const x = Math.round(Math.cos(angle) * r);
  const y = Math.round(Math.sin(angle) * r);

  const nearPl = findNearestPlayer(state, x, y);
  if (nearPl && nearPl.dist < 900) return;

  if (friendlyCount < 2) {
    const isPatrol = rng.next() < 0.45;
    const dest = pickRandomPort(state, rng);
    const factionShort = state.playerFaction.name.split(' ')[0] || 'Frontier';
    const hp = isPatrol ? 95 + ring * 20 : 80 + ring * 18;
    const maxShield = isPatrol ? 30 + ring * 8 : 20 + ring * 5;
    state.enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: isPatrol ? `${factionShort} Cruiser` : `${factionShort} Freighter`,
        kind: isPatrol ? 'patrol' : 'trader',
        faction: 'player',
        disposition: 'friendly',
        provoked: false,
        contrabandScanner: isPatrol ? true : rng.next() < 0.35,
        x,
        y,
        angle,
        hp,
        maxShield,
        speed: isPatrol ? 155 : 125,
        damage: isPatrol ? 12 : 8,
        range: 340,
        fireRate: 1.35,
        fireCooldown: 0.4,
        tier: ring,
        homeX: x,
        homeY: y,
        destX: dest.x,
        destY: dest.y,
        stolenCargo: isPatrol
          ? []
          : [
              {
                id: rng.pick(['silica', 'helium', 'alloys'] as const),
                quality: qualityForRing(ring),
                amount: rng.int(1, 2),
              },
            ],
      }),
    );
    return;
  }

  if (neutralCount < 3) {
    const dest = pickRandomPort(state, rng);
    const hp = 80 + ring * 22;
    const maxShield = 22 + ring * 6;
    state.enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: rng.pick(['Free Hauler', 'Drift Merchant', 'Nomad Tanker', 'Guild Courier']),
        kind: 'trader',
        faction: 'neutral',
        disposition: 'neutral',
        provoked: false,
        x,
        y,
        angle,
        hp,
        maxShield,
        speed: 120 + ring * 8,
        damage: 8 + ring * 2,
        range: 320,
        fireRate: 1.2,
        fireCooldown: 0.5,
        tier: ring,
        homeX: x,
        homeY: y,
        destX: dest.x,
        destY: dest.y,
        stolenCargo: [
          {
            id: rng.pick(['silica', 'helium', 'biospice', 'aether', 'alloys'] as const),
            quality: qualityForRing(ring),
            amount: rng.int(1, 2),
          },
        ],
      }),
    );
    return;
  }

  // Keep Ring 1 safe for starting players: max 1 Ring 1 hostile and far from homeworld
  const homeworld = state.planets[0];
  if (homeworld && Math.hypot(x - homeworld.x, y - homeworld.y) < 800) {
    return;
  }
  const ringHostileCap: Record<number, number> = { 1: 1, 2: 4, 3: 8, 4: 11 };
  const ringHostiles = state.enemies.filter(
    (e) =>
      e.disposition === 'hostile' &&
      e.kind !== 'defense_ship' &&
      e.kind !== 'escort_npc' &&
      getRingAtPosition(e.x, e.y) === ring,
  ).length;
  if (ringHostiles >= (ringHostileCap[ring] ?? 4)) return;

  const dest = pickRandomPort(state, rng);
  const dreadCount = state.enemies.filter(
    (e) => e.enemyClass === 'dreadnought' && e.hp > 0,
  ).length;
  const classRoll = rng.next();

  if (ring >= 3 && dreadCount < 2 && classRoll < (ring === 4 ? 0.2 : 0.12)) {
    state.enemies.push(createDreadnoughtShip(rng, nextId, ring, x, y, dest));
    return;
  }

  if (ring >= 2 && classRoll < (ring >= 3 ? 0.42 : 0.28) && nonDefenseCount <= 20) {
    const packCount = ring >= 4 ? 4 : ring === 3 ? 3 : 2;
    state.enemies.push(...createPackSquad(rng, nextId, ring, x, y, dest, packCount));
    return;
  }

  if (ring >= 2 && classRoll < 0.62) {
    state.enemies.push(createScoutShip(rng, nextId, ring, x, y, dest));
    return;
  }

  const scale = tierDifficultyScale(ring);
  const isSmuggler = ring >= 2 && rng.next() < 0.28;
  const hasAoeShield = !isSmuggler && ring >= 2 && rng.next() < (ring >= 3 ? 0.35 : 0.22);
  const usesMissile = !isSmuggler && ring >= 2 && !hasAoeShield && rng.next() < (ring >= 3 ? 0.42 : 0.28);
  const usesRail = !isSmuggler && ring >= 4 && !hasAoeShield && !usesMissile && rng.next() < 0.4;
  const hp = ring === 1 ? 52 : Math.round((58 + ring * 38) * scale);
  const maxShield = isSmuggler
    ? Math.round((18 + ring * 7) * scale)
    : hasAoeShield
      ? Math.round((24 + ring * 10) * scale)
      : ring >= 3
        ? Math.round((16 + ring * 7) * scale)
        : 0;

  state.enemies.push(
    createEnemyShip({
      id: nextId('enemy'),
      name: isSmuggler
        ? 'Drift Smuggler'
        : ring === 1
          ? 'Dust Skiff'
          : ring >= 4
            ? 'Void Marauder'
            : 'Dusk Raider',
      kind: isSmuggler ? 'smuggler' : 'bandit',
      weaponArchetype: usesMissile ? 'missile' : usesRail ? 'rail' : 'pulse',
      aoeShieldRadius: hasAoeShield ? (ring >= 4 ? 105 : 95) : undefined,
      aoeShieldDps: hasAoeShield ? Math.round((9 + ring * 3) * scale) : undefined,
      faction: 'bandit',
      disposition: 'hostile',
      provoked: false,
      x,
      y,
      angle: angle + Math.PI,
      hp,
      maxShield,
      speed: ring === 1 ? 135 : 142 + ring * 11,
      damage: ring === 1 ? 5 : Math.round((6 + ring * 3.2) * scale),
      range: usesMissile ? 405 : usesRail ? 410 : 330,
      fireRate: ring === 1 ? 1.0 : usesMissile ? 0.98 : ring >= 4 ? 1.42 : 1.28,
      fireCooldown: 0.55,
      tier: ring,
      homeX: x,
      homeY: y,
      destX: dest.x,
      destY: dest.y,
      stolenCargo: isSmuggler
        ? [{ id: 'contraband', amount: 1 }]
        : rng.next() < 0.22
          ? [
              {
                id: rng.pick(['silica', 'helium', 'alloys'] as const),
                quality: qualityForRing(ring),
                amount: 1,
              },
            ]
          : [],
    }),
  );
}

function checkBreakableParts(
  state: GameState,
  enemy: EnemyShip,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!enemy.breakableParts || enemy.breakableParts.length === 0) return;
  const hpRatio = enemy.hp / Math.max(1, enemy.maxHp);
  const cos = Math.cos(enemy.angle);
  const sin = Math.sin(enemy.angle);

  for (const part of enemy.breakableParts) {
    if (part.broken || hpRatio > part.hpThreshold) continue;
    part.broken = true;

    if (part.effect === 'damage') {
      enemy.damage = Math.max(8, Math.round(enemy.damage * 0.78));
    } else if (part.effect === 'missile') {
      enemy.weaponArchetype = 'pulse';
    } else if (part.effect === 'aoe_shield') {
      enemy.aoeShieldRadius = 0;
      enemy.aoeShieldDps = 0;
    } else if (part.effect === 'speed') {
      enemy.speed = Math.max(60, Math.round(enemy.speed * 0.85));
    }

    const wx = enemy.x + part.offsetX * cos - part.offsetY * sin;
    const wy = enemy.y + part.offsetX * sin + part.offsetY * cos;
    const scatterAngle = rng.range(0, Math.PI * 2);

    if (rng.next() < 0.38) {
      const salvagePart = generateShipPart(
        rng,
        nextId('part'),
        enemy.tier,
        0.15,
        undefined,
        rng.next() < 0.5 ? 'rare' : undefined,
      );
      state.lootDrops.push({
        id: nextId('loot'),
        x: wx,
        y: wy,
        vx: Math.cos(scatterAngle) * 48,
        vy: Math.sin(scatterAngle) * 48,
        ttl: 75,
        part: salvagePart,
      });
    } else {
      state.lootDrops.push({
        id: nextId('loot'),
        x: wx,
        y: wy,
        vx: Math.cos(scatterAngle) * 52,
        vy: Math.sin(scatterAngle) * 52,
        ttl: 70,
        resource: { id: 'alloys', quality: 'high', amount: rng.int(1, 2) },
      });
    }

    emit({
      kind: 'combat',
      text: `${part.label} sheared off ${enemy.name}!`,
      sfx: 'explode',
      worldX: wx,
      worldY: wy,
    });
  }
}

function detonateMine(
  state: GameState,
  mine: SpaceMine,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const players = Object.values(state.players);
  const isFriendly = mine.owner === 'player';

  emit({
    kind: 'alert',
    text: 'Orbital mine detonated!',
    suppressToast: true,
    sfx: 'explode',
    worldX: mine.x,
    worldY: mine.y,
  });

  if (isFriendly) {
    const ownerPlayer = state.players[state.localPlayerId] ?? players[0];
    for (const enemy of state.enemies) {
      if (enemy.hp <= 0 || enemy.disposition !== 'hostile') continue;
      if (Math.hypot(enemy.x - mine.x, enemy.y - mine.y) <= mine.blastRadius) {
        enemy.shieldCooldown = 4.5;
        let rem = mine.damage;
        if (enemy.shield > 0) {
          const absorbed = Math.min(enemy.shield, rem);
          enemy.shield -= absorbed;
          rem -= absorbed;
        }
        if (rem > 0) {
          enemy.hp -= rem;
        }
        checkBreakableParts(state, enemy, rng, nextId, emit);
        if (enemy.hp <= 0) {
          if (ownerPlayer) {
            ownerPlayer.stats.enemiesDestroyed += 1;
            spawnEnemyDrops(state, enemy, rng, nextId);
            onEventEnemyKilled(state, enemy, rng, nextId, emit);
          }
          emit({
            kind: 'combat',
            text: `${enemy.name} destroyed!`,
            sfx: 'explode',
            worldX: enemy.x,
            worldY: enemy.y,
          });
        }
      }
    }
  } else {
    for (const player of players) {
      if (!player.alive || player.faction === mine.owner) continue;
      if (Math.hypot(player.x - mine.x, player.y - mine.y) <= mine.blastRadius) {
        player.shieldCooldown = 4.0;
        let rem = mine.damage;
        if (player.shield > 0) {
          const absorbed = Math.min(player.shield, rem);
          player.shield -= absorbed;
          rem -= absorbed;
        }
        if (rem > 0) {
          player.hp -= rem;
        }
        if (player.hp <= 0) {
          handlePlayerDeath(state, player, null, rng, nextId, emit);
        }
      }
    }
  }
}

function tickMines(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!state.mines) state.mines = [];
  const players = Object.values(state.players);
  const planetById = new Map(state.planets.map((p) => [p.id, p]));
  const remainingMines: SpaceMine[] = [];

  for (const mine of state.mines) {
    const planet = planetById.get(mine.planetId);
    if (!planet) continue;

    const isFriendly = mine.owner === 'player';
    if (!isFriendly && planet.owner === 'player') {
      continue;
    }

    mine.orbitAngle += mine.orbitSpeed * dt;
    mine.x = planet.x + Math.cos(mine.orbitAngle) * mine.orbitRadius;
    mine.y = planet.y + Math.sin(mine.orbitAngle) * mine.orbitRadius;

    if (!mine.armed) {
      if (isFriendly) {
        const hostileNearby = state.enemies.some(
          (e) =>
            e.hp > 0 &&
            e.disposition === 'hostile' &&
            Math.hypot(e.x - mine.x, e.y - mine.y) <= mine.triggerRadius,
        );
        if (hostileNearby) {
          mine.armed = true;
          mine.fuseTimer = mine.maxFuse;
        }
      } else {
        const nearPlayer = findNearestPlayer(state, mine.x, mine.y, mine.owner);
        if (nearPlayer && nearPlayer.dist <= mine.triggerRadius) {
          mine.armed = true;
          mine.fuseTimer = mine.maxFuse;
          emit({
            kind: 'alert',
            text: `Proximity mine armed near ${planet.name}!`,
            suppressToast: true,
            sfx: 'alert',
            worldX: mine.x,
            worldY: mine.y,
          });
        }
      }
      remainingMines.push(mine);
    } else {
      mine.fuseTimer -= dt;
      if (mine.fuseTimer <= 0) {
        detonateMine(state, mine, rng, nextId, emit);
      } else {
        remainingMines.push(mine);
      }
    }
  }

  state.mines = remainingMines;

  for (const planet of state.planets) {
    if (planet.owner === 'neutral') continue;
    const isPlayerOwned = planet.owner === 'player';
    const eligible = isPlayerOwned
      ? (planet.defenseLevel ?? 0) >= 3 && planet.defenseHp > 0
      : planet.defenseHp > 0;
    if (!eligible) continue;

    const cap = isPlayerOwned ? 4 : Math.min(4, 1 + planet.ring);
    const currentCount = state.mines.filter((m) => m.planetId === planet.id).length;
    if (currentCount >= cap) {
      planet.mineReplenishTimer = 0;
      continue;
    }

    const anyPlayerNear = players.some(
      (pl) =>
        pl.alive &&
        Math.hypot(pl.x - planet.x, pl.y - planet.y) <= planet.orbitRadius * 1.4,
    );
    if (anyPlayerNear) continue;

    planet.mineReplenishTimer = (planet.mineReplenishTimer ?? 0) + dt;
    if (planet.mineReplenishTimer >= MINE_DEFAULTS.replenishPeriod) {
      planet.mineReplenishTimer -= MINE_DEFAULTS.replenishPeriod;
      spawnPlanetMines(state, planet, planet.owner, 1, rng, nextId);
    }
  }
}

function findDefenseShipTarget(
  state: GameState,
  ship: EnemyShip,
  homePlanet: Planet | undefined,
): EnemyShip | null {
  const hx = homePlanet ? homePlanet.x : ship.homeX;
  const hy = homePlanet ? homePlanet.y : ship.homeY;
  const isHeavy = (homePlanet?.defenseLevel ?? 0) >= 4;
  const routeAssistRange = isHeavy ? 2400 : 1650;

  // Priority 1: Route raiders on routes connected to homePlanet (or within routeAssistRange)
  const connectedDisruptedRouteIds = new Set<string>();
  for (const r of state.routes) {
    if (!r.active || !r.disrupted) continue;
    if (
      r.fromPlanetId === ship.homePlanetId ||
      r.toPlanetId === ship.homePlanetId
    ) {
      connectedDisruptedRouteIds.add(r.id);
    }
  }

  let bestRaider: EnemyShip | null = null;
  let bestRaiderDist = Infinity;
  for (const e of state.enemies) {
    if (e.hp <= 0 || e.disposition !== 'hostile' || !e.routeRaidId) continue;
    const isConnected = connectedDisruptedRouteIds.has(e.routeRaidId);
    const distFromHome = Math.hypot(e.x - hx, e.y - hy);
    if (isConnected || distFromHome <= routeAssistRange) {
      const d = Math.hypot(e.x - ship.x, e.y - ship.y);
      const priorityScore = isConnected ? d * 0.5 : d;
      if (priorityScore < bestRaiderDist) {
        bestRaiderDist = priorityScore;
        bestRaider = e;
      }
    }
  }
  if (bestRaider) return bestRaider;

  // Priority 2: Hostiles threatening the local player near this colony
  const localPlayer = state.players[state.localPlayerId];
  if (localPlayer && localPlayer.alive) {
    const playerDistFromHome = Math.hypot(localPlayer.x - hx, localPlayer.y - hy);
    if (playerDistFromHome <= (isHeavy ? 1350 : 950)) {
      let nearestToPlayer: EnemyShip | null = null;
      let bestP = 520;
      for (const e of state.enemies) {
        if (e.hp <= 0 || e.disposition !== 'hostile') continue;
        const d = Math.hypot(e.x - localPlayer.x, e.y - localPlayer.y);
        if (d < bestP) {
          bestP = d;
          nearestToPlayer = e;
        }
      }
      if (nearestToPlayer) return nearestToPlayer;
    }
  }

  // Priority 3: Any hostile approaching the colony
  const patrolRadius = (homePlanet?.orbitRadius ?? 120) * (isHeavy ? 4.2 : 3.4);
  let nearestThreat: EnemyShip | null = null;
  let bestThreatDist = patrolRadius;
  for (const e of state.enemies) {
    if (e.hp <= 0 || e.disposition !== 'hostile') continue;
    const dHome = Math.hypot(e.x - hx, e.y - hy);
    if (dHome <= bestThreatDist) {
      bestThreatDist = dHome;
      nearestThreat = e;
    }
  }
  return nearestThreat;
}

export function tickCombat(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const players = Object.values(state.players);
  const planetById = new Map(state.planets.map((p) => [p.id, p]));

  // 1. Player movement, regen, and smart auto-fire
  for (const player of players) {
    if (!player.alive) continue;

    const stats = computeShipStats(player, state.unlockedTechs);

    player.hp = Math.min(stats.maxHp, player.hp);
    player.shield = Math.min(stats.maxShield, player.shield);
    player.fuel = Math.min(stats.fuelMax, player.fuel);

    let mx = player.input.moveX;
    let my = player.input.moveY;
    const mag = Math.hypot(mx, my);
    if (mag > 1) {
      mx /= mag;
      my /= mag;
    }

    const moving = mag > 0.05;
    const nextBoostCd = (player.boostCooldown ?? 0) - dt;
    player.boostCooldown = nextBoostCd > 1e-6 ? nextBoostCd : 0;
    const canBoost = player.boostCooldown <= 0 && player.fuel > 0;
    const boosting = player.input.boost && moving && canBoost;
    if (boosting) {
      player.fuel = Math.max(0, player.fuel - BOOST_FUEL_DRAIN_PER_SEC * dt);
      if (player.fuel <= 0) {
        player.fuel = 0;
        player.boostCooldown = BOOST_EXHAUST_COOLDOWN_SEC;
      }
    } else {
      player.fuel = Math.min(stats.fuelMax, player.fuel + stats.fuelRegen * dt);
    }

    const targetSpeed = boosting ? stats.boostSpeed : stats.speed;
    const targetVx = mx * targetSpeed;
    const targetVy = my * targetSpeed;
    const accel = moving ? 9.5 : 6.0;
    const blend = Math.min(1, accel * dt);

    player.vx += (targetVx - player.vx) * blend;
    player.vy += (targetVy - player.vy) * blend;
    player.x += player.vx * dt;
    player.y += player.vy * dt;

    if (moving) {
      const desiredAngle = Math.atan2(my, mx);
      player.angle = lerpAngle(player.angle, desiredAngle, 12 * dt);
    }

    const distFromOrigin = Math.hypot(player.x, player.y);
    if (distFromOrigin > state.worldRadius) {
      const scale = state.worldRadius / distFromOrigin;
      player.x *= scale;
      player.y *= scale;
      const nx = player.x / state.worldRadius;
      const ny = player.y / state.worldRadius;
      const outward = player.vx * nx + player.vy * ny;
      if (outward > 0) {
        player.vx -= outward * nx;
        player.vy -= outward * ny;
      }
    }

    revealFogAt(state, player.x, player.y, stats.scanRadius);

    // Ring Hazard: entering a frontier ring beyond unlocked shielding damages shield first, then hull
    const currentRing = getRingAtPosition(player.x, player.y);
    const maxSafeRing = getMaxSafeRing(state.unlockedTechs);
    const penetration = Math.hypot(player.x, player.y) - getRingBoundaryRadius(maxSafeRing, state.worldRadius);
    if (currentRing <= maxSafeRing || penetration <= 0) {
      player.ringHazardExposure = 0;
    } else {
      player.ringHazardExposure = (player.ringHazardExposure ?? 0) + dt;
      const inGrace = penetration <= RING_HAZARD_GRACE_DEPTH && player.ringHazardExposure < RING_HAZARD_GRACE_SECONDS;
      const tierExcess = currentRing - maxSafeRing;
      const hazardDps = inGrace ? 4 : 14 + tierExcess * 12;
      player.shieldCooldown = Math.max(player.shieldCooldown, 3.0);
      let rem = hazardDps * dt;
      if (player.shield > 0) {
        const absorbed = Math.min(player.shield, rem);
        player.shield -= absorbed;
        rem -= absorbed;
      }
      if (inGrace) {
        const nx = player.x / Math.hypot(player.x, player.y);
        const ny = player.y / Math.hypot(player.x, player.y);
        const outward = player.vx * nx + player.vy * ny;
        if (outward > 60) {
          const cut = (outward - 60) * Math.min(1, 4 * dt);
          player.vx -= cut * nx;
          player.vy -= cut * ny;
        }
      } else if (rem > 0) {
        player.hp -= rem;
      }
      if (player.hp <= 0) {
        handlePlayerDeath(state, player, null, rng, nextId, emit);
        continue;
      }
    }

    player.shieldCooldown = Math.max(0, player.shieldCooldown - dt);
    if (player.shieldCooldown <= 0 && player.shield < stats.maxShield) {
      player.shield = Math.min(stats.maxShield, player.shield + 8 * dt);
    }
    if (stats.hullRegen > 0 && player.hp < stats.maxHp) {
      player.hp = Math.min(stats.maxHp, player.hp + stats.hullRegen * dt);
    }

    while (player.weaponCooldowns.length < stats.weapons.length) {
      player.weaponCooldowns.push(0);
    }

    for (let i = 0; i < stats.weapons.length; i++) {
      player.weaponCooldowns[i] = Math.max(0, (player.weaponCooldowns[i] ?? 0) - dt);
      if (player.weaponCooldowns[i] > 0) continue;

      const weapon = stats.weapons[i];
      const archKey = weapon.weaponArchetype ?? 'pulse';
      const arch = WEAPON_ARCHETYPES[archKey];
      const range = weapon.stats.range ?? arch.range;
      const fireRate = weapon.stats.fireRate ?? arch.baseRate;
      const projSpeed = weapon.stats.projectileSpeed ?? arch.speed;
      const dmg = weapon.stats.damage ?? arch.baseDamage;

      let targetX: number | null = null;
      let targetY: number | null = null;
      let targetVx = 0;
      let targetVy = 0;
      let targetId: string | undefined;

      if (player.input.focusEnemyId) {
        const focused = state.enemies.find(
          (e) =>
            e.id === player.input.focusEnemyId &&
            e.hp > 0 &&
            e.kind !== 'defense_ship' &&
            e.kind !== 'escort_npc',
        );
        if (
          focused &&
          Math.hypot(focused.x - player.x, focused.y - player.y) <= range * 1.15
        ) {
          targetX = focused.x;
          targetY = focused.y;
          targetVx = focused.vx;
          targetVy = focused.vy;
          targetId = focused.id;
        }
      }

      if (targetX === null) {
        let nearestEnemy: EnemyShip | null = null;
        let nearestDist = range;
        for (const e of state.enemies) {
          if (e.hp <= 0 || e.kind === 'defense_ship' || e.kind === 'escort_npc') continue;
          if (
            e.disposition !== 'hostile' &&
            !e.provoked &&
            e.id !== player.input.focusEnemyId
          ) {
            continue;
          }
          const d = Math.hypot(e.x - player.x, e.y - player.y);
          if (d <= nearestDist) {
            nearestDist = d;
            nearestEnemy = e;
          }
        }
        if (nearestEnemy) {
          targetX = nearestEnemy.x;
          targetY = nearestEnemy.y;
          targetVx = nearestEnemy.vx;
          targetVy = nearestEnemy.vy;
          targetId = nearestEnemy.id;
        }
      }

      if (targetX === null) {
        let nearestPlanet: Planet | null = null;
        let nearestDist = range + 45;
        for (const p of state.planets) {
          if (p.owner !== 'bandit' || p.defenseHp <= 0) {
            continue;
          }
          const d = Math.hypot(p.x - player.x, p.y - player.y) - p.radius;
          if (d <= nearestDist) {
            nearestDist = d;
            nearestPlanet = p;
          }
        }
        if (nearestPlanet) {
          targetX = nearestPlanet.x;
          targetY = nearestPlanet.y;
          targetVx = 0;
          targetVy = 0;
        }
      }

      if (targetX !== null && targetY !== null) {
        const aim =
          archKey === 'missile'
            ? Math.atan2(targetY - player.y, targetX - player.x)
            : computeInterceptAim(
                player.x,
                player.y,
                targetX,
                targetY,
                targetVx,
                targetVy,
                projSpeed,
              );
        const ttl = (range * 1.18) / projSpeed;

        if (archKey === 'flak') {
          const spreads = [-0.17, 0, 0.17];
          for (const off of spreads) {
            const a = aim + off;
            state.projectiles.push({
              id: nextId('proj'),
              ownerId: player.id,
              fromPlayer: true,
              faction: 'player',
              archetype: 'flak',
              x: player.x + Math.cos(a) * 16,
              y: player.y + Math.sin(a) * 16,
              vx: Math.cos(a) * projSpeed,
              vy: Math.sin(a) * projSpeed,
              damage: Math.round(dmg * 0.52),
              ttl,
            });
          }
        } else {
          state.projectiles.push({
            id: nextId('proj'),
            ownerId: player.id,
            fromPlayer: true,
            faction: 'player',
            archetype: archKey,
            x: player.x + Math.cos(aim) * 16,
            y: player.y + Math.sin(aim) * 16,
            vx: Math.cos(aim) * projSpeed,
            vy: Math.sin(aim) * projSpeed,
            damage: Math.round(dmg),
            ttl,
            targetId: archKey === 'missile' ? targetId : undefined,
          });
        }

        player.weaponCooldowns[i] = 1 / Math.max(0.25, fireRate);
        if (i === 0) {
          emit({
            kind: 'combat',
            text: '',
            sfx: 'laser',
            worldX: player.x,
            worldY: player.y,
          });
        }
      }
    }
  }

  // 2. Raider Holdout & friendly planet orbital defense turrets
  for (const planet of state.planets) {
    if (planet.owner === 'neutral' || planet.defenseHp <= 0) {
      continue;
    }
    planet.turretCooldown = Math.max(0, planet.turretCooldown - dt);
    if (planet.turretCooldown > 0) continue;

    if (planet.owner === 'bandit') {
      const target = findNearestPlayer(state, planet.x, planet.y, 'bandit');
      if (target && target.dist <= planet.orbitRadius * 1.45) {
        const aim = Math.atan2(
          target.player.y - planet.y,
          target.player.x - planet.x,
        );
        const speed = 520;
        const scale = tierDifficultyScale(planet.ring);
        state.projectiles.push({
          id: nextId('proj'),
          ownerId: planet.id,
          fromPlayer: false,
          faction: 'bandit',
          archetype: 'pulse',
          x: planet.x + Math.cos(aim) * (planet.radius + 6),
          y: planet.y + Math.sin(aim) * (planet.radius + 6),
          vx: Math.cos(aim) * speed,
          vy: Math.sin(aim) * speed,
          damage: Math.round((10 + planet.ring * 4) * scale),
          ttl: 1.2,
        });
        planet.turretCooldown = planet.ring >= 4 ? 0.92 : 1.15;
      }
    } else if (planet.owner === 'player' && (planet.defenseLevel ?? 0) > 0) {
      const spec = PLANET_DEFENSE_LEVELS[planet.defenseLevel];
      if (!spec || spec.bolts <= 0) continue;
      const hasColDef = state.unlockedTechs.includes('col_defense');
      const range =
        planet.orbitRadius * spec.turretRangeMult * (hasColDef ? 1.2 : 1.0);

      let nearestEnemy: EnemyShip | null = null;
      let nearestDist = range;
      for (const e of state.enemies) {
        if (e.hp <= 0 || e.disposition !== 'hostile') continue;
        const d = Math.hypot(e.x - planet.x, e.y - planet.y);
        if (d <= nearestDist) {
          nearestDist = d;
          nearestEnemy = e;
        }
      }

      if (nearestEnemy) {
        const speed = 560;
        const aim = computeInterceptAim(
          planet.x,
          planet.y,
          nearestEnemy.x,
          nearestEnemy.y,
          nearestEnemy.vx,
          nearestEnemy.vy,
          speed,
        );
        const dmg = Math.round(spec.turretDamage * (hasColDef ? 1.35 : 1.0));
        const ttl = (range * 1.15) / speed;
        const offsets = spec.bolts >= 2 ? [-0.08, 0.08] : [0];
        for (const off of offsets) {
          const a = aim + off;
          state.projectiles.push({
            id: nextId('proj'),
            ownerId: planet.id,
            fromPlayer: false,
            fromFriendlyPlanet: true,
            faction: 'player',
            archetype: 'pulse',
            x: planet.x + Math.cos(a) * (planet.radius + 8),
            y: planet.y + Math.sin(a) * (planet.radius + 8),
            vx: Math.cos(a) * speed,
            vy: Math.sin(a) * speed,
            damage: dmg,
            ttl,
          });
        }
        planet.turretCooldown = spec.turretCooldown * (hasColDef ? 0.85 : 1.0);
      }
    }
  }

  const getTotalDeaths = (): number =>
    players.reduce((sum, p) => sum + p.stats.deaths, 0);
  const enemyLoopStartDeaths = getTotalDeaths();

  // 3. Ship AI (friendly defense ships, ambient ships, hostiles)
  for (const enemy of state.enemies) {
    if (enemy.hp <= 0) continue;
    if (getTotalDeaths() > enemyLoopStartDeaths && !state.enemies.includes(enemy)) {
      continue;
    }

    enemy.fireCooldown = Math.max(0, enemy.fireCooldown - dt);
    enemy.shieldCooldown = Math.max(0, enemy.shieldCooldown - dt);
    enemy.disengageCooldown = Math.max(0, (enemy.disengageCooldown ?? 0) - dt);
    if (
      enemy.maxShield > 0 &&
      enemy.shieldCooldown <= 0 &&
      enemy.shield < enemy.maxShield
    ) {
      enemy.shield = Math.min(
        enemy.maxShield,
        enemy.shield + enemy.maxShield * 0.14 * dt,
      );
    }

    // 3A-0. Friendly Escort Convoy NPCs (movement is driven by tickWorldEvents)
    if (enemy.kind === 'escort_npc') {
      continue;
    }

    // 3A. Friendly Planetary Defense Spaceship AI (protects routes, player, and colony)
    if (enemy.kind === 'defense_ship') {
      const homePlanet = enemy.homePlanetId
        ? planetById.get(enemy.homePlanetId)
        : undefined;
      const target = findDefenseShipTarget(state, enemy, homePlanet);
      let desiredVx = 0;
      let desiredVy = 0;

      if (target) {
        const dx = target.x - enemy.x;
        const dy = target.y - enemy.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        const aimAngle = Math.atan2(dy, dx);
        enemy.angle = lerpAngle(enemy.angle, aimAngle, 9 * dt);
        enemy.aiState = 'chasing';

        const idealDist = enemy.range * 0.68;
        if (d > idealDist + 20) {
          desiredVx = (dx / d) * enemy.speed;
          desiredVy = (dy / d) * enemy.speed;
        } else if (d < idealDist - 35) {
          desiredVx = -(dx / d) * enemy.speed * 0.55;
          desiredVy = -(dy / d) * enemy.speed * 0.55;
        } else {
          desiredVx = (-dy / d) * enemy.speed * 0.6;
          desiredVy = (dx / d) * enemy.speed * 0.6;
        }

        if (d <= enemy.range && enemy.fireCooldown <= 0) {
          const arch = enemy.weaponArchetype ?? 'pulse';
          const pSpeed = arch === 'missile' ? 420 : arch === 'rail' ? 820 : 580;
          const shotAngle =
            arch === 'missile'
              ? aimAngle
              : computeInterceptAim(
                  enemy.x,
                  enemy.y,
                  target.x,
                  target.y,
                  target.vx,
                  target.vy,
                  pSpeed,
                );
          state.projectiles.push({
            id: nextId('proj'),
            ownerId: enemy.id,
            fromPlayer: false,
            fromFriendlyPlanet: true,
            faction: 'player',
            archetype: arch,
            x: enemy.x + Math.cos(shotAngle) * 14,
            y: enemy.y + Math.sin(shotAngle) * 14,
            vx: Math.cos(shotAngle) * pSpeed,
            vy: Math.sin(shotAngle) * pSpeed,
            damage: enemy.damage,
            ttl: (enemy.range * 1.25) / pSpeed,
            targetId: arch === 'missile' ? target.id : undefined,
          });
          enemy.fireCooldown = 1 / Math.max(0.4, enemy.fireRate);
        }
      } else {
        // Patrol smoothly around home colony
        enemy.aiState = 'patrol';
        const hx = homePlanet ? homePlanet.x : enemy.homeX;
        const hy = homePlanet ? homePlanet.y : enemy.homeY;
        const patrolR = (homePlanet?.orbitRadius ?? 110) + 42;
        const dx = enemy.x - hx;
        const dy = enemy.y - hy;
        const dist = Math.hypot(dx, dy);
        if (dist > patrolR + 65) {
          const toHome = Math.atan2(hy - enemy.y, hx - enemy.x);
          desiredVx = Math.cos(toHome) * enemy.speed * 0.75;
          desiredVy = Math.sin(toHome) * enemy.speed * 0.75;
          enemy.angle = lerpAngle(enemy.angle, toHome, 5 * dt);
        } else {
          const orbitAngle = Math.atan2(dy, dx) + Math.PI * 0.5;
          desiredVx = Math.cos(orbitAngle) * enemy.speed * 0.5;
          desiredVy = Math.sin(orbitAngle) * enemy.speed * 0.5;
          enemy.angle = lerpAngle(enemy.angle, orbitAngle, 5 * dt);
        }
      }

      enemy.vx += (desiredVx - enemy.vx) * Math.min(1, 6 * dt);
      enemy.vy += (desiredVy - enemy.vy) * Math.min(1, 6 * dt);
      enemy.x += enemy.vx * dt;
      enemy.y += enemy.vy * dt;
      continue;
    }

    // 3B. Contraband detection for friendly scanners
    if (
      enemy.disposition === 'friendly' &&
      enemy.contrabandScanner &&
      enemy.disengageCooldown <= 0
    ) {
      for (const p of players) {
        if (!p.alive || (p.cargo.contraband ?? 0) <= 0) continue;
        const d = Math.hypot(p.x - enemy.x, p.y - enemy.y);
        if (d <= getEffectiveVisionRadius(enemy, p, state.unlockedTechs)) {
          enemy.disposition = 'hostile';
          enemy.provoked = true;
          enemy.contrabandAggro = true;
          enemy.aiState = 'chasing';
          enemy.loseInterestTimer = 0;
          emit({
            kind: 'alert',
            text: `${enemy.name} detected illegal contraband and turned hostile!`,
            suppressToast: true,
            sfx: 'alert',
            worldX: enemy.x,
            worldY: enemy.y,
          });
          break;
        }
      }
    }

    let desiredVx = 0;
    let desiredVy = 0;

    if (enemy.disposition !== 'hostile' && !enemy.provoked) {
      if (
        enemy.destX === undefined ||
        enemy.destY === undefined ||
        Math.hypot(enemy.destX - enemy.x, enemy.destY - enemy.y) < 140
      ) {
        const nextPort = pickRandomPort(state, rng);
        enemy.destX = nextPort.x;
        enemy.destY = nextPort.y;
      }
      const ddx = enemy.destX - enemy.x;
      const ddy = enemy.destY - enemy.y;
      const dd = Math.max(1, Math.hypot(ddx, ddy));
      desiredVx = (ddx / dd) * enemy.speed * 0.65;
      desiredVy = (ddy / dd) * enemy.speed * 0.65;
      enemy.angle = lerpAngle(enemy.angle, Math.atan2(ddy, ddx), 4.5 * dt);
    } else {
      const nearest = findNearestPlayer(
        state,
        enemy.x,
        enemy.y,
        enemy.kind === 'patrol' && !enemy.provoked ? enemy.faction : undefined,
      );

      // Also check if a friendly defense ship or escort convoy is nearby (ambush raiders prioritize their escort ship)
      let nearestDefenseShip: { ship: EnemyShip; dist: number; isEscortTarget: boolean } | null =
        null;
      for (const other of state.enemies) {
        if ((other.kind !== 'defense_ship' && other.kind !== 'escort_npc') || other.hp <= 0) {
          continue;
        }
        const dd = Math.hypot(other.x - enemy.x, other.y - enemy.y);
        const isEscortTarget =
          other.kind === 'escort_npc' && Boolean(enemy.eventId && other.eventId === enemy.eventId);
        const maxLockDist = isEscortTarget ? Math.max(enemy.range * 1.15, 1600) : enemy.range * 1.15;
        if (dd <= maxLockDist) {
          if (
            !nearestDefenseShip ||
            (isEscortTarget && !nearestDefenseShip.isEscortTarget) ||
            (isEscortTarget === nearestDefenseShip.isEscortTarget && dd < nearestDefenseShip.dist)
          ) {
            nearestDefenseShip = { ship: other, dist: dd, isEscortTarget };
          }
        }
      }

      const visionR = nearest
        ? getEffectiveVisionRadius(enemy, nearest.player, state.unlockedTechs)
        : enemy.visionRadius > 0
          ? enemy.visionRadius
          : 310;
      const disengageR = Math.max(visionR * 1.45, enemy.range * 1.35);

      if (!enemy.aiState) {
        enemy.aiState = enemy.provoked ? 'chasing' : 'patrol';
      }

      if (enemy.aiState === 'returning') {
        if (enemy.destX !== undefined && enemy.destY !== undefined) {
          if (Math.hypot(enemy.destX - enemy.x, enemy.destY - enemy.y) < 140) {
            const nextPort = pickRandomPort(state, rng);
            enemy.destX = nextPort.x;
            enemy.destY = nextPort.y;
          }
          const ddx = enemy.destX - enemy.x;
          const ddy = enemy.destY - enemy.y;
          const dd = Math.max(1, Math.hypot(ddx, ddy));
          desiredVx = (ddx / dd) * enemy.speed * 0.65;
          desiredVy = (ddy / dd) * enemy.speed * 0.65;
          enemy.angle = lerpAngle(enemy.angle, Math.atan2(ddy, ddx), 4.5 * dt);
        } else {
          const hdx = enemy.homeX - enemy.x;
          const hdy = enemy.homeY - enemy.y;
          const hDist = Math.hypot(hdx, hdy);
          if (hDist > 160) {
            desiredVx = (hdx / hDist) * enemy.speed * 0.7;
            desiredVy = (hdy / hDist) * enemy.speed * 0.7;
            enemy.angle = lerpAngle(enemy.angle, Math.atan2(hdy, hdx), 5 * dt);
          } else {
            const orbitAngle =
              Math.atan2(enemy.y - enemy.homeY, enemy.x - enemy.homeX) + Math.PI / 2;
            desiredVx = Math.cos(orbitAngle) * enemy.speed * 0.4;
            desiredVy = Math.sin(orbitAngle) * enemy.speed * 0.4;
            enemy.angle = lerpAngle(enemy.angle, orbitAngle, 4 * dt);
          }
        }
        if (enemy.disengageCooldown <= 0) {
          enemy.aiState = 'patrol';
        }
      } else if (enemy.aiState === 'patrol') {
        if (
          nearest &&
          enemy.disengageCooldown <= 0 &&
          nearest.dist <= visionR &&
          !(nearestDefenseShip?.isEscortTarget && !enemy.provoked && nearestDefenseShip.dist < nearest.dist * 1.4)
        ) {
          enemy.aiState = 'chasing';
          enemy.loseInterestTimer = 0;
          if (enemy.squadId) {
            for (const mate of state.enemies) {
              if (
                mate.id !== enemy.id &&
                mate.hp > 0 &&
                mate.squadId === enemy.squadId &&
                mate.aiState !== 'chasing' &&
                (mate.disengageCooldown ?? 0) <= 0 &&
                Math.hypot(mate.x - enemy.x, mate.y - enemy.y) <= 480
              ) {
                mate.aiState = 'chasing';
                mate.loseInterestTimer = 0;
              }
            }
          }
        } else if (nearestDefenseShip) {
          // Engage nearby defense ship or intercept escorted convoy
          const dx = nearestDefenseShip.ship.x - enemy.x;
          const dy = nearestDefenseShip.ship.y - enemy.y;
          const d = Math.max(1, nearestDefenseShip.dist);
          const aimAngle = Math.atan2(dy, dx);
          enemy.angle = lerpAngle(enemy.angle, aimAngle, 6 * dt);
          if (d > enemy.range * 0.78) {
            desiredVx = (dx / d) * enemy.speed * 0.92;
            desiredVy = (dy / d) * enemy.speed * 0.92;
          } else {
            desiredVx = (-dy / d) * enemy.speed * 0.55;
            desiredVy = (dx / d) * enemy.speed * 0.55;
          }
          if (d <= enemy.range && enemy.fireCooldown <= 0) {
            const pSpeed = 480 + enemy.tier * 20;
            state.projectiles.push({
              id: nextId('proj'),
              ownerId: enemy.id,
              fromPlayer: false,
              faction: enemy.faction,
              archetype: 'pulse',
              x: enemy.x + Math.cos(aimAngle) * 14,
              y: enemy.y + Math.sin(aimAngle) * 14,
              vx: Math.cos(aimAngle) * pSpeed,
              vy: Math.sin(aimAngle) * pSpeed,
              damage: enemy.damage,
              ttl: (enemy.range * 1.15) / pSpeed,
            });
            enemy.fireCooldown = 1 / Math.max(0.3, enemy.fireRate);
          }
        } else {
          if (enemy.destX !== undefined && enemy.destY !== undefined) {
            if (Math.hypot(enemy.destX - enemy.x, enemy.destY - enemy.y) < 140) {
              const nextPort = pickRandomPort(state, rng);
              enemy.destX = nextPort.x;
              enemy.destY = nextPort.y;
            }
            const ddx = enemy.destX - enemy.x;
            const ddy = enemy.destY - enemy.y;
            const dd = Math.max(1, Math.hypot(ddx, ddy));
            desiredVx = (ddx / dd) * enemy.speed * 0.6;
            desiredVy = (ddy / dd) * enemy.speed * 0.6;
            enemy.angle = lerpAngle(enemy.angle, Math.atan2(ddy, ddx), 4.5 * dt);
          } else {
            const hdx = enemy.homeX - enemy.x;
            const hdy = enemy.homeY - enemy.y;
            const hDist = Math.hypot(hdx, hdy);
            if (hDist > 160) {
              desiredVx = (hdx / hDist) * enemy.speed * 0.65;
              desiredVy = (hdy / hDist) * enemy.speed * 0.65;
              enemy.angle = lerpAngle(enemy.angle, Math.atan2(hdy, hdx), 5 * dt);
            } else {
              const orbitAngle =
                Math.atan2(enemy.y - enemy.homeY, enemy.x - enemy.homeX) + Math.PI / 2;
              desiredVx = Math.cos(orbitAngle) * enemy.speed * 0.4;
              desiredVy = Math.sin(orbitAngle) * enemy.speed * 0.4;
              enemy.angle = lerpAngle(enemy.angle, orbitAngle, 4 * dt);
            }
          }

          if (enemy.squadId) {
            let sumX = 0;
            let sumY = 0;
            let count = 0;
            for (const mate of state.enemies) {
              if (mate.hp > 0 && mate.squadId === enemy.squadId) {
                sumX += mate.x;
                sumY += mate.y;
                count += 1;
              }
            }
            if (count > 1) {
              const cx = sumX / count;
              const cy = sumY / count;
              const cdx = cx - enemy.x;
              const cdy = cy - enemy.y;
              const cDist = Math.hypot(cdx, cdy);
              if (cDist > 85) {
                const pull = Math.min(1, (cDist - 85) / 140) * enemy.speed * 0.35;
                desiredVx += (cdx / cDist) * pull;
                desiredVy += (cdy / cDist) * pull;
              }
            }
          }
        }
      }

      if (enemy.aiState === 'chasing') {
        const isTethered = enemy.kind === 'patrol' || enemy.kind === 'bounty';
        const homeDist = Math.hypot(enemy.x - enemy.homeX, enemy.y - enemy.homeY);
        const escaped =
          !nearest ||
          nearest.dist > disengageR ||
          (isTethered && homeDist > 1050 && nearest.dist > visionR);

        if (escaped) {
          enemy.loseInterestTimer = (enemy.loseInterestTimer ?? 0) + dt;
          if (
            enemy.loseInterestTimer >= 2.2 ||
            !nearest ||
            nearest.dist > disengageR * 1.45
          ) {
            enemy.aiState = 'returning';
            enemy.provoked = false;
            enemy.loseInterestTimer = 0;
            enemy.disengageCooldown = 4.0;
            if (enemy.contrabandAggro) {
              enemy.disposition = 'friendly';
              enemy.contrabandAggro = false;
            }
          } else if (nearest) {
            const dx = nearest.player.x - enemy.x;
            const dy = nearest.player.y - enemy.y;
            const d = Math.max(1, nearest.dist);
            const aimAngle = Math.atan2(dy, dx);
            enemy.angle = lerpAngle(enemy.angle, aimAngle, 6 * dt);
            desiredVx = (dx / d) * enemy.speed * 0.85;
            desiredVy = (dy / d) * enemy.speed * 0.85;
          }
        } else if (nearest) {
          enemy.loseInterestTimer = 0;
          const dx = nearest.player.x - enemy.x;
          const dy = nearest.player.y - enemy.y;
          const d = Math.max(1, nearest.dist);
          const aimAngle = Math.atan2(dy, dx);
          enemy.angle = lerpAngle(enemy.angle, aimAngle, 8 * dt);

          const desiredOrbit = enemy.range * 0.7;
          if (d > desiredOrbit + 25) {
            desiredVx = (dx / d) * enemy.speed;
            desiredVy = (dy / d) * enemy.speed;
          } else if (d < desiredOrbit - 35) {
            desiredVx = -(dx / d) * enemy.speed * 0.6;
            desiredVy = -(dy / d) * enemy.speed * 0.6;
          } else {
            const strafeDir =
              enemy.kind === 'bounty' || enemy.kind === 'mercenary' ? 1 : -1;
            desiredVx = (-dy / d) * enemy.speed * 0.55 * strafeDir;
            desiredVy = (dx / d) * enemy.speed * 0.55 * strafeDir;
          }

          if (d <= enemy.range && enemy.fireCooldown <= 0) {
            const arch =
              enemy.weaponArchetype ?? (enemy.kind === 'bounty' ? 'rail' : 'pulse');
            if (arch === 'missile') {
              const pSpeed = 345 + enemy.tier * 16;
              state.projectiles.push({
                id: nextId('proj'),
                ownerId: enemy.id,
                fromPlayer: false,
                faction: enemy.faction,
                archetype: 'missile',
                x: enemy.x + Math.cos(aimAngle) * 14,
                y: enemy.y + Math.sin(aimAngle) * 14,
                vx: Math.cos(aimAngle) * pSpeed,
                vy: Math.sin(aimAngle) * pSpeed,
                damage: enemy.damage,
                ttl: (enemy.range * 1.45) / pSpeed,
                targetId: nearest.player.id,
              });
            } else {
              const pSpeed = 480 + enemy.tier * 25;
              const offsets = enemy.enemyClass === 'dreadnought' ? [-0.08, 0.08] : [0];
              for (const off of offsets) {
                const shotAngle = aimAngle + off;
                state.projectiles.push({
                  id: nextId('proj'),
                  ownerId: enemy.id,
                  fromPlayer: false,
                  faction: enemy.faction,
                  archetype: arch,
                  x: enemy.x + Math.cos(shotAngle) * 14,
                  y: enemy.y + Math.sin(shotAngle) * 14,
                  vx: Math.cos(shotAngle) * pSpeed,
                  vy: Math.sin(shotAngle) * pSpeed,
                  damage: enemy.damage,
                  ttl: (enemy.range * 1.15) / pSpeed,
                });
              }
            }
            enemy.fireCooldown = 1 / Math.max(0.3, enemy.fireRate);
          }
        }
      }
    }

    enemy.vx += (desiredVx - enemy.vx) * Math.min(1, 5 * dt);
    enemy.vy += (desiredVy - enemy.vy) * Math.min(1, 5 * dt);
    enemy.x += enemy.vx * dt;
    enemy.y += enemy.vy * dt;

    // Enemy AoE Damage Shields
    if (
      enemy.disposition === 'hostile' &&
      enemy.shield > 0 &&
      enemy.aoeShieldRadius &&
      enemy.aoeShieldDps
    ) {
      let hitPlayer: PlayerShip | null = null;
      for (const player of players) {
        if (!player.alive) continue;
        if (Math.hypot(player.x - enemy.x, player.y - enemy.y) <= enemy.aoeShieldRadius) {
          hitPlayer = player;
          player.shieldCooldown = 3.0;
          let rem = enemy.aoeShieldDps * dt;
          if (player.shield > 0) {
            const absorbed = Math.min(player.shield, rem);
            player.shield -= absorbed;
            rem -= absorbed;
          }
          if (rem > 0) {
            player.hp -= rem;
          }
          if (player.hp <= 0) {
            handlePlayerDeath(state, player, enemy, rng, nextId, emit);
          }
        }
      }
      if (hitPlayer) {
        enemy.aoeTickAccum = (enemy.aoeTickAccum ?? 0) + dt;
        if (enemy.aoeTickAccum >= 0.45) {
          enemy.aoeTickAccum = 0;
          emit({
            kind: 'combat',
            text: '',
            sfx: 'hit',
            worldX: hitPlayer.x,
            worldY: hitPlayer.y,
          });
        }
      }
    }
  }

  // 4. Projectiles & collisions
  let prevProjDeaths = getTotalDeaths();
  let clearedHostileOnDeath = false;
  const activeProjectiles: Projectile[] = [];
  for (const proj of state.projectiles) {
    if (clearedHostileOnDeath && !proj.fromPlayer && !proj.fromFriendlyPlanet) continue;

    proj.ttl -= dt;
    if (proj.ttl <= 0) continue;

    if (proj.archetype === 'missile' && proj.targetId) {
      let targetPos: { x: number; y: number } | undefined;
      let turnRate = 6.5 * dt;
      if (proj.fromPlayer || proj.fromFriendlyPlanet) {
        const tEnemy = state.enemies.find(
          (e) => e.id === proj.targetId && e.hp > 0,
        );
        if (tEnemy) targetPos = tEnemy;
      } else {
        const tPlayer = state.players[proj.targetId];
        if (tPlayer && tPlayer.alive) {
          targetPos = tPlayer;
          turnRate = 3.6 * dt;
        }
      }
      if (targetPos) {
        const curSpeed = Math.hypot(proj.vx, proj.vy);
        const curAngle = Math.atan2(proj.vy, proj.vx);
        const aimAngle = Math.atan2(targetPos.y - proj.y, targetPos.x - proj.x);
        const nextAngle = lerpAngle(curAngle, aimAngle, turnRate);
        proj.vx = Math.cos(nextAngle) * curSpeed;
        proj.vy = Math.sin(nextAngle) * curSpeed;
      }
    }

    const prevX = proj.x;
    const prevY = proj.y;
    proj.x += proj.vx * dt;
    proj.y += proj.vy * dt;

    let consumed = false;

    if (proj.fromPlayer || proj.fromFriendlyPlanet) {
      const shooterPlayer = proj.fromPlayer ? state.players[proj.ownerId] : undefined;
      for (const enemy of state.enemies) {
        if (enemy.hp <= 0 || enemy.kind === 'defense_ship' || enemy.kind === 'escort_npc') continue;
        if (
          enemy.disposition !== 'hostile' &&
          !(
            proj.fromPlayer &&
            (enemy.provoked || shooterPlayer?.input.focusEnemyId === enemy.id)
          )
        ) {
          continue;
        }
        const hitRadius =
          enemy.enemyClass === 'dreadnought'
            ? 34
            : enemy.kind === 'bounty'
              ? 24
              : enemy.enemyClass === 'scout'
                ? 15
                : 19;
        if (distPointToSegment(enemy.x, enemy.y, prevX, prevY, proj.x, proj.y) <= hitRadius) {
          consumed = true;
          enemy.shieldCooldown = 4.5;
          if (enemy.disposition !== 'hostile') {
            enemy.provoked = true;
            enemy.disposition = 'hostile';
            enemy.aiState = 'chasing';
            enemy.loseInterestTimer = 0;
            enemy.disengageCooldown = 0;
          } else if (proj.fromPlayer && enemy.aiState !== 'chasing') {
            enemy.provoked = true;
            enemy.aiState = 'chasing';
            enemy.loseInterestTimer = 0;
            enemy.disengageCooldown = 0;
          }

          let rem = proj.damage;
          if (enemy.shield > 0) {
            const absorbed = Math.min(enemy.shield, rem);
            enemy.shield -= absorbed;
            rem -= absorbed;
          }
          if (rem > 0) {
            enemy.hp -= rem;
          }

          checkBreakableParts(state, enemy, rng, nextId, emit);

          if (enemy.hp <= 0) {
            const killer = proj.fromPlayer
              ? (state.players[proj.ownerId] ?? state.players[state.localPlayerId])
              : state.players[state.localPlayerId];
            if (killer) {
              killer.stats.enemiesDestroyed += 1;
              spawnEnemyDrops(state, enemy, rng, nextId);
              onEventEnemyKilled(state, enemy, rng, nextId, emit);
            }
            emit({
              kind: 'combat',
              text: `${enemy.name} destroyed!`,
              sfx: 'explode',
              worldX: enemy.x,
              worldY: enemy.y,
            });
          } else {
            emit({
              kind: 'combat',
              text: '',
              sfx: 'hit',
              worldX: enemy.x,
              worldY: enemy.y,
            });
          }
          break;
        }
      }

      if (!consumed && proj.fromPlayer && state.mines) {
        for (let mi = state.mines.length - 1; mi >= 0; mi--) {
          const mine = state.mines[mi];
          if (mine.owner === 'player') continue;
          if (distPointToSegment(mine.x, mine.y, prevX, prevY, proj.x, proj.y) <= 18) {
            consumed = true;
            mine.hp -= proj.damage;
            if (mine.hp <= 0) {
              state.mines.splice(mi, 1);
              detonateMine(state, mine, rng, nextId, emit);
            } else {
              emit({
                kind: 'combat',
                text: '',
                sfx: 'hit',
                worldX: mine.x,
                worldY: mine.y,
              });
            }
            break;
          }
        }
      }

      if (!consumed && proj.fromPlayer) {
        for (const planet of state.planets) {
          if (planet.owner !== 'bandit' || planet.defenseHp <= 0) {
            continue;
          }
          if (distPointToSegment(planet.x, planet.y, prevX, prevY, proj.x, proj.y) <= planet.radius + 8) {
            planet.defenseHp = Math.max(0, planet.defenseHp - proj.damage);
            consumed = true;
            if (planet.defenseHp <= 0) {
              emit({
                kind: 'colony',
                text: `${planet.name} raider defenses neutralized! Ready for colonization.`,
                sfx: 'explode',
                worldX: planet.x,
                worldY: planet.y,
              });
            }
            break;
          }
        }
      }
    } else {
      // Hostile projectile -> check players AND friendly defense / escort ships
      const shooter = state.enemies.find((e) => e.id === proj.ownerId);
      for (const player of players) {
        if (!player.alive) continue;
        if (player.faction === proj.faction && !shooter?.provoked) continue;
        if (distPointToSegment(player.x, player.y, prevX, prevY, proj.x, proj.y) <= 18) {
          consumed = true;
          player.shieldCooldown = 4.0;
          let rem = proj.damage;
          if (player.shield > 0) {
            const absorbed = Math.min(player.shield, rem);
            player.shield -= absorbed;
            rem -= absorbed;
          }
          if (rem > 0) {
            player.hp -= rem;
          }
          emit({
            kind: 'combat',
            text: '',
            sfx: 'hit',
            worldX: player.x,
            worldY: player.y,
          });

          if (player.hp <= 0) {
            const killer =
              state.enemies.find((e) => e.id === proj.ownerId) ?? null;
            handlePlayerDeath(state, player, killer, rng, nextId, emit);
          }
          break;
        }
      }

      if (!consumed) {
        for (const defShip of state.enemies) {
          if ((defShip.kind !== 'defense_ship' && defShip.kind !== 'escort_npc') || defShip.hp <= 0) {
            continue;
          }
          if (distPointToSegment(defShip.x, defShip.y, prevX, prevY, proj.x, proj.y) <= 20) {
            consumed = true;
            defShip.shieldCooldown = 4.0;
            let rem = proj.damage;
            if (defShip.shield > 0) {
              const absorbed = Math.min(defShip.shield, rem);
              defShip.shield -= absorbed;
              rem -= absorbed;
            }
            if (rem > 0) {
              defShip.hp -= rem;
            }
            if (defShip.hp <= 0) {
              if (defShip.kind === 'escort_npc') {
                onEventEnemyKilled(state, defShip, rng, nextId, emit);
              } else {
                emit({
                  kind: 'alert',
                  text: `${defShip.name} destroyed! Colony hangar preparing replacement.`,
                  suppressToast: true,
                  sfx: 'explode',
                  worldX: defShip.x,
                  worldY: defShip.y,
                });
              }
            }
            break;
          }
        }
      }
    }

    if (getTotalDeaths() > prevProjDeaths) {
      prevProjDeaths = getTotalDeaths();
      clearedHostileOnDeath = true;
      for (let ai = activeProjectiles.length - 1; ai >= 0; ai--) {
        if (!activeProjectiles[ai].fromPlayer && !activeProjectiles[ai].fromFriendlyPlanet) {
          activeProjectiles.splice(ai, 1);
        }
      }
      if (!proj.fromPlayer && !proj.fromFriendlyPlanet) continue;
    }

    if (!consumed) {
      activeProjectiles.push(proj);
    }
  }
  state.projectiles = activeProjectiles;

  // 5. Orbital proximity mines
  tickMines(state, dt, rng, nextId, emit);

  // Prune destroyed ships
  state.enemies = state.enemies.filter((e) => e.hp > 0);

  // 6. Loot drops: magnetic pull & collection
  const remainingLoot: LootDrop[] = [];
  for (const drop of state.lootDrops) {
    drop.ttl -= dt;
    if (drop.ttl <= 0) continue;

    drop.vx *= Math.max(0, 1 - 2.5 * dt);
    drop.vy *= Math.max(0, 1 - 2.5 * dt);

    const near = findNearestPlayer(state, drop.x, drop.y);
    if (near && near.dist <= 135) {
      const pull = 360;
      const dx = near.player.x - drop.x;
      const dy = near.player.y - drop.y;
      const d = Math.max(1, near.dist);
      drop.vx = (dx / d) * pull;
      drop.vy = (dy / d) * pull;
    }

    drop.x += drop.vx * dt;
    drop.y += drop.vy * dt;

    if (near && near.dist <= 24) {
      const pl = near.player;
      if (drop.credits) {
        pl.credits += drop.credits;
        pl.stats.creditsEarned += drop.credits;
        emit({
          kind: 'loot',
          text: '',
          suppressToast: true,
          lootPopup: {
            kind: 'credits',
            amount: drop.credits,
          },
          sfx: 'loot',
          worldX: pl.x,
          worldY: pl.y,
        });
      } else if (drop.part) {
        const stats = computeShipStats(pl, state.unlockedTechs);
        if (getPlayerCargoUsed(pl) >= stats.cargoCapacity) {
          remainingLoot.push(drop);
          continue;
        }
        pl.inventory.push(drop.part);
        emit({
          kind: 'loot',
          text: '',
          suppressToast: true,
          lootPopup: {
            kind: 'part',
            partName: drop.part.name,
            rarity: drop.part.rarity,
          },
          sfx: 'loot',
          worldX: pl.x,
          worldY: pl.y,
        });
      } else if (drop.resource) {
        const stats = computeShipStats(pl, state.unlockedTechs);
        const space = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(pl));
        if (space <= 0) {
          remainingLoot.push(drop);
          continue;
        }
        const take = Math.min(drop.resource.amount, space);
        const q = drop.resource.quality ?? 'normal';
        addCargo(pl.cargo, drop.resource.id, take, q);
        emit({
          kind: 'loot',
          text: '',
          suppressToast: true,
          lootPopup: {
            kind: 'resource',
            resourceId: drop.resource.id,
            amount: take,
            quality: RESOURCES[drop.resource.id].rated ? q : undefined,
          },
          sfx: 'loot',
          worldX: pl.x,
          worldY: pl.y,
        });
      }
      continue;
    }

    remainingLoot.push(drop);
  }
  state.lootDrops = remainingLoot;

  // 7. Mercenary ambush system & ambient ship spawning
  tickMercenaryHeat(state, dt, rng, nextId, emit);
  maintainAmbientEnemies(state, dt, rng, nextId);
}
