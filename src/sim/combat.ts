import {
  emptyCargo,
  FACTIONS,
  MINE_DEFAULTS,
  PLANET_DEFENSE_LEVELS,
  RESOURCE_LIST,
  WEAPON_ARCHETYPES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  FactionId,
  GameEvent,
  GameState,
  LootDrop,
  Planet,
  PlayerShip,
  Projectile,
  ResourceId,
  ShipPart,
  SpaceMine,
} from '../core/types';
import {
  createDreadnoughtShip,
  createEnemyShip,
  createPackSquad,
  createScoutShip,
  getEffectiveVisionRadius,
  spawnPlanetMines,
} from './enemyFactory';
import { revealFogAt } from './galaxyGen';
import {
  computeShipStats,
  createStarterLoadout,
  generateShipPart,
  getCargoUsed,
} from './lootGen';
import { onEnemyKilledForQuest } from './quests';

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

  // Check if any non-zero cargo was lost
  let hasCargo = false;
  for (const resId of RESOURCE_LIST) {
    if ((player.cargo[resId] ?? 0) > 0) {
      hasCargo = true;
      break;
    }
  }

  if (hasCargo) {
    player.lastDeathLostCargo = { ...player.cargo };
    for (const resId of RESOURCE_LIST) {
      const qty = player.cargo[resId] ?? 0;
      if (qty <= 0) continue;

      if (killerEnemy) {
        killerEnemy.stolenCargo[resId] =
          (killerEnemy.stolenCargo[resId] ?? 0) + Math.ceil(qty * 0.5);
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
          resource: { id: resId, amount: dropAmt },
        });
      }
    }
  } else {
    player.lastDeathLostCargo = null;
  }

  // Wipe 100% of player cargo to zeros
  player.cargo = emptyCargo();

  // Collect all non-starter equipped modules and all inventory parts into lastDeathLostEquipment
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

  player.loadout = createStarterLoadout(player.faction);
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
  player.mercenaryHeat = 0;

  // Compute respawn position (nearest friendly planet or station) BEFORE despawning
  let respawnLoc: { x: number; y: number; orbitRadius: number; name: string } | null =
    null;
  let bestDist = Infinity;
  for (const p of state.planets) {
    if (p.owner === player.faction) {
      const d = Math.hypot(p.x - deathX, p.y - deathY);
      if (d < bestDist) {
        bestDist = d;
        respawnLoc = p;
      }
    }
  }
  if (!respawnLoc) {
    const fallbackStation = state.stations[0];
    if (fallbackStation) {
      respawnLoc = fallbackStation;
    }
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
  player.shieldCooldown = 0;
  player.alive = true;

  // Despawn mercenaries, chasing/provoked ships, and hostiles near death or respawn
  state.enemies = state.enemies.filter((e) => {
    const nearDeath = Math.hypot(e.x - deathX, e.y - deathY) <= 1100;
    const nearRespawn = Math.hypot(e.x - respawnX, e.y - respawnY) <= 1100;
    const shouldRemove =
      e.kind === 'mercenary' ||
      e.aiState === 'chasing' ||
      e.provoked ||
      (e.disposition === 'hostile' && (nearDeath || nearRespawn));

    if (shouldRemove) {
      if (e.kind === 'bounty' && e.bountyQuestId) {
        const quest = state.quests.find((q) => q.id === e.bountyQuestId);
        if (quest) {
          quest.bountySpawned = false;
        }
      }
      return false;
    }
    return true;
  });

  // Clear hostile projectiles, disarm armed mines near respawn, and pause ambient spawns
  state.projectiles = state.projectiles.filter((p) => p.fromPlayer);
  for (const m of state.mines ?? []) {
    if (m.armed && Math.hypot(m.x - respawnX, m.y - respawnY) <= 550) {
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
  killer: PlayerShip,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  const faction = FACTIONS[killer.faction];
  const baseCredits =
    enemy.kind === 'bounty'
      ? Math.round((85 + enemy.tier * 45) * faction.bountyRewardMult)
      : Math.round(22 + enemy.tier * 18);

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

  // Cargo / stolen cargo drops
  let droppedCargo = false;
  for (const resId of RESOURCE_LIST) {
    const qty = enemy.stolenCargo[resId] ?? 0;
    if (qty > 0) {
      droppedCargo = true;
      const a = rng.range(0, Math.PI * 2);
      state.lootDrops.push({
        id: nextId('loot'),
        x: enemy.x,
        y: enemy.y,
        vx: Math.cos(a) * 55,
        vy: Math.sin(a) * 55,
        ttl: 70,
        resource: { id: resId, amount: qty },
      });
    }
  }

  // Random cargo drop from smugglers/bandits if none carried
  if (enemy.kind === 'smuggler' && rng.next() < 0.65) {
    const a = rng.range(0, Math.PI * 2);
    state.lootDrops.push({
      id: nextId('loot'),
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * 50,
      vy: Math.sin(a) * 50,
      ttl: 65,
      resource: { id: 'contraband', amount: rng.int(1, 2) },
    });
  } else if (!droppedCargo && rng.next() < 0.4) {
    const res: ResourceId = rng.pick(['silica', 'helium', 'alloys']);
    const a = rng.range(0, Math.PI * 2);
    state.lootDrops.push({
      id: nextId('loot'),
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * 45,
      vy: Math.sin(a) * 45,
      ttl: 65,
      resource: { id: res, amount: rng.int(1, 2) },
    });
  }

  // Ship part drop chance
  const partChance =
    enemy.kind === 'bounty'
      ? 0.9
      : enemy.kind === 'mercenary'
        ? 0.45
        : enemy.kind === 'patrol'
          ? 0.35
          : 0.28;
  if (rng.next() < partChance) {
    const part = generateShipPart(
      rng,
      nextId('part'),
      enemy.tier,
      faction.lootRarityBonus + (enemy.kind === 'bounty' ? 0.25 : 0),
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
    Math.floor(state.elapsed / 8.0) > Math.floor((state.elapsed - dt) / 8.0);
  const stealthMult = state.unlockedTechs.includes('rel_stealth') ? 0.5 : 1.0;
  let activeMercCount = state.enemies.filter((e) => e.kind === 'mercenary').length;

  for (const player of Object.values(state.players)) {
    if (!player.alive) continue;

    if (!player.extractingPlanetId && player.mercenaryHeat > 0) {
      player.mercenaryHeat = Math.max(0, player.mercenaryHeat - 0.04 * dt);
    }

    if (!shouldRoll || player.mercenaryHeat <= 0.12) continue;
    if (activeMercCount >= 2) continue;

    const nearDefendedColony = state.planets.some(
      (p) =>
        p.owner === player.faction &&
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
      0.32,
      (player.mercenaryHeat * 0.24 + fillRatio * 0.14) * stealthMult,
    );

    if (rng.next() < chance) {
      const moveSpeed = Math.hypot(player.vx, player.vy);
      const baseAngle =
        moveSpeed > 25 ? Math.atan2(player.vy, player.vx) : player.angle;
      const tier = Math.max(
        1,
        Math.min(4, Math.ceil(Math.hypot(player.x, player.y) / 950)),
      );
      const count = player.mercenaryHeat > 0.85 && tier >= 3 ? 2 : 1;

      for (let i = 0; i < count; i++) {
        const a = baseAngle + rng.range(-0.85, 0.85);
        const mx = player.x + Math.cos(a) * 560;
        const my = player.y + Math.sin(a) * 560;
        const maxHp = 75 + tier * 35;
        const maxShield = 30 + tier * 15;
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
            speed: 175 + tier * 12,
            damage: 10 + tier * 4,
            range: 360,
            fireRate: 1.5,
            fireCooldown: 0.45,
            tier,
            homeX: player.x,
            homeY: player.y,
            stolenCargo: { alloys: rng.int(1, 2) },
          }),
        );
      }

      activeMercCount += count;
      player.mercenaryHeat = Math.max(0, player.mercenaryHeat - 0.42);
      emit({
        kind: 'alert',
        text: 'Mercenaries detected your colony cargo pickup!',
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
  if (state.enemies.length >= 24) return;
  state.patrolSpawnCooldown -= dt;
  if (state.patrolSpawnCooldown > 0) return;

  state.patrolSpawnCooldown = state.enemies.length < 18 ? 5 : 9;

  // Occasionally reinforce an unguarded rival planet
  const rivalPlanets = state.planets.filter((p) => {
    if (p.owner === 'neutral' || p.owner === 'bandit') return false;
    const isPlayerFaction = Object.values(state.players).some(
      (pl) => pl.faction === p.owner,
    );
    if (isPlayerFaction || p.defenseHp <= 0) return false;
    const nearPatrol = state.enemies.some(
      (e) =>
        e.kind === 'patrol' &&
        Math.hypot(e.homeX - p.x, e.homeY - p.y) < 200,
    );
    return !nearPatrol;
  });

  if (rivalPlanets.length > 0 && rng.next() < 0.35) {
    const p = rng.pick(rivalPlanets);
    const nearPl = findNearestPlayer(state, p.x, p.y);
    if (!nearPl || nearPl.dist > 600) {
      const a = rng.range(0, Math.PI * 2);
      const hp = 80 + p.ring * 38;
      const maxShield = 26 + p.ring * 14;
      state.enemies.push(
        createEnemyShip({
          id: nextId('enemy'),
          name: `${FACTIONS[p.owner as FactionId].name.split(' ')[0]} Patrol`,
          kind: 'patrol',
          faction: p.owner,
          disposition: 'hostile',
          provoked: false,
          x: p.x + Math.cos(a) * (p.orbitRadius + 55),
          y: p.y + Math.sin(a) * (p.orbitRadius + 55),
          angle: a,
          hp,
          maxShield,
          speed: 155 + p.ring * 10,
          damage: 9 + p.ring * 4,
          range: 350,
          fireRate: 1.4,
          fireCooldown: 0.5,
          tier: p.ring,
          homeX: p.x,
          homeY: p.y,
          stolenCargo: { alloys: rng.int(1, 2) },
        }),
      );
      return;
    }
  }

  const localPlayer = state.players[state.localPlayerId];
  const playerFaction = localPlayer?.faction ?? 'solstice';
  const friendlyCount = state.enemies.filter((e) => e.disposition === 'friendly').length;
  const neutralCount = state.enemies.filter((e) => e.disposition === 'neutral').length;

  const ring = rng.int(1, 4);
  const minR = ring === 1 ? 580 : 1150 + (ring - 2) * 850;
  const maxR = ring === 1 ? 860 : 1650 + (ring - 2) * 880;
  const angle = rng.range(0, Math.PI * 2);
  const r = rng.range(minR, maxR);
  const x = Math.round(Math.cos(angle) * r);
  const y = Math.round(Math.sin(angle) * r);

  const nearPl = findNearestPlayer(state, x, y);
  if (nearPl && nearPl.dist < 620) return;

  if (friendlyCount < 4) {
    const isPatrol = rng.next() < 0.45;
    const dest = pickRandomPort(state, rng);
    const factionShort = FACTIONS[playerFaction].name.split(' ')[0];
    const hp = isPatrol ? 95 + ring * 20 : 80 + ring * 18;
    const maxShield = isPatrol ? 30 + ring * 8 : 20 + ring * 5;
    state.enemies.push(
      createEnemyShip({
        id: nextId('enemy'),
        name: isPatrol ? `${factionShort} Cruiser` : `${factionShort} Freighter`,
        kind: isPatrol ? 'patrol' : 'trader',
        faction: playerFaction,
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
        stolenCargo: {
          [rng.pick(['silica', 'helium', 'alloys'] as const)]: rng.int(2, 4),
        },
      }),
    );
    return;
  }

  if (neutralCount < 5) {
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
        stolenCargo: {
          [rng.pick(['silica', 'helium', 'biospice', 'aether', 'alloys'] as const)]: rng.int(2, 4),
        },
      }),
    );
    return;
  }

  const dest = pickRandomPort(state, rng);
  const hasDreadnought = state.enemies.some(
    (e) => e.enemyClass === 'dreadnought' && e.hp > 0,
  );
  const classRoll = rng.next();

  if (ring >= 3 && !hasDreadnought && classRoll < 0.14) {
    state.enemies.push(createDreadnoughtShip(rng, nextId, ring, x, y, dest));
    return;
  }

  if (classRoll < 0.34 && state.enemies.length <= 21) {
    state.enemies.push(...createPackSquad(rng, nextId, ring, x, y, dest, 3));
    return;
  }

  if (classRoll < 0.56) {
    state.enemies.push(createScoutShip(rng, nextId, ring, x, y, dest));
    return;
  }

  const isSmuggler = ring >= 2 && rng.next() < 0.35;
  const hasAoeShield = !isSmuggler && ring >= 2 && rng.next() < 0.28;
  const usesMissile = !isSmuggler && ring >= 2 && !hasAoeShield && rng.next() < 0.35;
  const hp = 60 + ring * 42;
  const maxShield = isSmuggler
    ? 20 + ring * 8
    : hasAoeShield
      ? 24 + ring * 10
      : 0;

  state.enemies.push(
    createEnemyShip({
      id: nextId('enemy'),
      name: isSmuggler ? 'Drift Smuggler' : ring === 1 ? 'Dust Skiff' : 'Dusk Raider',
      kind: isSmuggler ? 'smuggler' : 'bandit',
      weaponArchetype: usesMissile ? 'missile' : 'pulse',
      aoeShieldRadius: hasAoeShield ? 95 : undefined,
      aoeShieldDps: hasAoeShield ? 10 + ring * 3 : undefined,
      faction: 'bandit',
      disposition: 'hostile',
      provoked: false,
      x,
      y,
      angle: angle + Math.PI,
      hp,
      maxShield,
      speed: 145 + ring * 12,
      damage: 7 + ring * 4,
      range: usesMissile ? 400 : 330,
      fireRate: usesMissile ? 1.0 : 1.35,
      fireCooldown: 0.5,
      tier: ring,
      homeX: x,
      homeY: y,
      destX: dest.x,
      destY: dest.y,
      stolenCargo: isSmuggler
        ? { contraband: rng.int(1, 2) }
        : { [rng.pick(['silica', 'helium', 'alloys'] as const)]: rng.int(1, 3) },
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
      const localPlayer = state.players[state.localPlayerId];
      const factionBonus = localPlayer
        ? FACTIONS[localPlayer.faction].lootRarityBonus
        : 0;
      const salvagePart = generateShipPart(
        rng,
        nextId('part'),
        enemy.tier,
        factionBonus + 0.15,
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
        resource: { id: 'alloys', amount: rng.int(1, 2) },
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
  const isFriendly = players.some((pl) => pl.faction === mine.owner);

  emit({
    kind: 'alert',
    text: 'Orbital mine detonated!',
    sfx: 'explode',
    worldX: mine.x,
    worldY: mine.y,
  });

  if (isFriendly) {
    const ownerPlayer =
      players.find((pl) => pl.faction === mine.owner) ??
      state.players[state.localPlayerId];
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
            spawnEnemyDrops(state, enemy, ownerPlayer, rng, nextId);
            onEnemyKilledForQuest(state, enemy, ownerPlayer, rng, nextId, emit);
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

    const isFriendly = players.some((pl) => pl.faction === mine.owner);

    // If a hostile/hazard mine's parent planet is now owned by a player faction, remove it
    if (!isFriendly && players.some((pl) => pl.faction === planet.owner)) {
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

  // Slowly replenish mines on rival planets (defenseHp > 0) and Level 3 friendly colonies (defenseLevel >= 3)
  for (const planet of state.planets) {
    if (planet.owner === 'neutral' || planet.owner === 'bandit') continue;
    const isPlayerOwned = players.some((pl) => pl.faction === planet.owner);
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

export function tickCombat(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const players = Object.values(state.players);

  // 1. Player movement, regen, and smart auto-fire
  for (const player of players) {
    if (!player.alive) continue;

    const stats = computeShipStats(player, state.unlockedTechs);
    const faction = FACTIONS[player.faction];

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
    const boosting = player.input.boost && moving && player.fuel > 1;
    if (boosting) {
      player.fuel = Math.max(0, player.fuel - 18 * dt);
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

    // Soft world boundary clamp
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

    // Reveal fog-of-war around player
    revealFogAt(state, player.x, player.y, stats.scanRadius);

    // Shield & hull regeneration
    player.shieldCooldown = Math.max(0, player.shieldCooldown - dt);
    if (player.shieldCooldown <= 0 && player.shield < stats.maxShield) {
      player.shield = Math.min(stats.maxShield, player.shield + 8 * dt);
    }
    if (stats.hullRegen > 0 && player.hp < stats.maxHp) {
      player.hp = Math.min(stats.maxHp, player.hp + stats.hullRegen * dt);
    }

    // Smart Auto-Fire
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
      const dmg = (weapon.stats.damage ?? arch.baseDamage) * faction.weaponDamageMult;

      // Pick target: focused enemy first, then nearest enemy, then hostile planet turret
      let targetX: number | null = null;
      let targetY: number | null = null;
      let targetId: string | undefined;

      if (player.input.focusEnemyId) {
        const focused = state.enemies.find(
          (e) => e.id === player.input.focusEnemyId && e.hp > 0,
        );
        if (focused && Math.hypot(focused.x - player.x, focused.y - player.y) <= range * 1.15) {
          targetX = focused.x;
          targetY = focused.y;
          targetId = focused.id;
        }
      }

      if (targetX === null) {
        let nearestEnemy: EnemyShip | null = null;
        let nearestDist = range;
        for (const e of state.enemies) {
          if (e.hp <= 0) continue;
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
          targetId = nearestEnemy.id;
        }
      }

      if (targetX === null) {
        let nearestPlanet: Planet | null = null;
        let nearestDist = range + 45;
        for (const p of state.planets) {
          if (p.owner === 'neutral' || p.owner === player.faction || p.defenseHp <= 0) {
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
        }
      }

      if (targetX !== null && targetY !== null) {
        const aim = Math.atan2(targetY - player.y, targetX - player.x);
        const ttl = (range * 1.18) / projSpeed;

        if (archKey === 'flak') {
          const spreads = [-0.17, 0, 0.17];
          for (const off of spreads) {
            const a = aim + off;
            state.projectiles.push({
              id: nextId('proj'),
              ownerId: player.id,
              fromPlayer: true,
              faction: player.faction,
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
            faction: player.faction,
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

  // 2. Rival & friendly planet orbital defense turrets
  for (const planet of state.planets) {
    if (planet.owner === 'neutral' || planet.owner === 'bandit' || planet.defenseHp <= 0) {
      continue;
    }
    planet.turretCooldown = Math.max(0, planet.turretCooldown - dt);
    if (planet.turretCooldown > 0) continue;

    const isPlayerOwned = players.some((pl) => pl.faction === planet.owner);
    if (!isPlayerOwned) {
      const target = findNearestPlayer(state, planet.x, planet.y, planet.owner);
      if (target && target.dist <= planet.orbitRadius * 1.45) {
        const aim = Math.atan2(
          target.player.y - planet.y,
          target.player.x - planet.x,
        );
        const speed = 520;
        state.projectiles.push({
          id: nextId('proj'),
          ownerId: planet.id,
          fromPlayer: false,
          faction: planet.owner,
          archetype: 'pulse',
          x: planet.x + Math.cos(aim) * (planet.radius + 6),
          y: planet.y + Math.sin(aim) * (planet.radius + 6),
          vx: Math.cos(aim) * speed,
          vy: Math.sin(aim) * speed,
          damage: 10 + planet.ring * 4,
          ttl: 1.2,
        });
        planet.turretCooldown = 1.15;
      }
    } else if ((planet.defenseLevel ?? 0) > 0) {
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
        const aim = Math.atan2(
          nearestEnemy.y - planet.y,
          nearestEnemy.x - planet.x,
        );
        const speed = 560;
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
            faction: planet.owner,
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

  // 3. Ship AI (contraband scan, visibility/lose-interest, pack cohesion, AoE shields)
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

    // Contraband detection for friendly scanners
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
      // Friendly / neutral vessels meander peacefully between ports and never shoot player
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
        if (nearest && enemy.disengageCooldown <= 0 && nearest.dist <= visionR) {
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
            const wasContrabandAggro = Boolean(enemy.contrabandAggro);
            if (enemy.contrabandAggro) {
              enemy.disposition = 'friendly';
              enemy.contrabandAggro = false;
            }
            const isSquadFollower = Boolean(
              enemy.squadId && enemy.name === 'Pack Wingman',
            );
            if (!isSquadFollower || wasContrabandAggro) {
              emit({
                kind: 'info',
                text: `${enemy.name} lost sight of you and broke off pursuit.`,
                worldX: enemy.x,
                worldY: enemy.y,
              });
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
            desiredVx = (-dy / d) * enemy.speed * 0.75 * strafeDir;
            desiredVy = (dx / d) * enemy.speed * 0.75 * strafeDir;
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
    if (clearedHostileOnDeath && !proj.fromPlayer) continue;

    proj.ttl -= dt;
    if (proj.ttl <= 0) continue;

    // Homing for missiles (player/friendly-planet -> enemy; enemy -> player)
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

    proj.x += proj.vx * dt;
    proj.y += proj.vy * dt;

    let consumed = false;

    if (proj.fromPlayer || proj.fromFriendlyPlanet) {
      const shooterPlayer = proj.fromPlayer ? state.players[proj.ownerId] : undefined;
      for (const enemy of state.enemies) {
        if (enemy.hp <= 0) continue;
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
                ? 14
                : 18;
        if (Math.hypot(proj.x - enemy.x, proj.y - enemy.y) <= hitRadius) {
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
              : (players.find((pl) => pl.faction === proj.faction) ??
                state.players[state.localPlayerId]);
            if (killer) {
              killer.stats.enemiesDestroyed += 1;
              spawnEnemyDrops(state, enemy, killer, rng, nextId);
              onEnemyKilledForQuest(state, enemy, killer, rng, nextId, emit);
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
          const isFriendlyMine = players.some((pl) => pl.faction === mine.owner);
          if (isFriendlyMine) continue;
          if (Math.hypot(proj.x - mine.x, proj.y - mine.y) <= 18) {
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
          if (
            planet.owner === 'neutral' ||
            planet.owner === proj.faction ||
            planet.defenseHp <= 0
          ) {
            continue;
          }
          if (Math.hypot(proj.x - planet.x, proj.y - planet.y) <= planet.radius + 8) {
            planet.defenseHp = Math.max(0, planet.defenseHp - proj.damage);
            consumed = true;
            if (planet.defenseHp <= 0) {
              emit({
                kind: 'colony',
                text: `${planet.name} orbital defenses neutralized! Ready for colonization.`,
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
      // Enemy or rival turret projectile
      const shooter = state.enemies.find((e) => e.id === proj.ownerId);
      for (const player of players) {
        if (!player.alive) continue;
        if (player.faction === proj.faction && !shooter?.provoked) continue;
        if (Math.hypot(proj.x - player.x, proj.y - player.y) <= 18) {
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
    }

    if (getTotalDeaths() > prevProjDeaths) {
      prevProjDeaths = getTotalDeaths();
      clearedHostileOnDeath = true;
      for (let ai = activeProjectiles.length - 1; ai >= 0; ai--) {
        if (!activeProjectiles[ai].fromPlayer) {
          activeProjectiles.splice(ai, 1);
        }
      }
      if (!proj.fromPlayer) continue;
    }

    if (!consumed) {
      activeProjectiles.push(proj);
    }
  }
  state.projectiles = activeProjectiles;

  // 5. Orbital proximity mines
  tickMines(state, dt, rng, nextId, emit);

  // Prune destroyed enemies
  state.enemies = state.enemies.filter((e) => e.hp > 0);

  // 5. Loot drops: magnetic pull & collection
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
          text: `Collected +${drop.credits} CR.`,
          sfx: 'loot',
          worldX: drop.x,
          worldY: drop.y,
        });
      } else if (drop.part) {
        pl.inventory.push(drop.part);
        emit({
          kind: 'loot',
          text: `Salvaged ${drop.part.name}!`,
          sfx: 'loot',
          worldX: drop.x,
          worldY: drop.y,
        });
      } else if (drop.resource) {
        const stats = computeShipStats(pl, state.unlockedTechs);
        const space = Math.max(0, stats.cargoCapacity - getCargoUsed(pl.cargo));
        if (space <= 0) {
          // Leave drop in space if cargo full
          remainingLoot.push(drop);
          continue;
        }
        const take = Math.min(drop.resource.amount, space);
        pl.cargo[drop.resource.id] = (pl.cargo[drop.resource.id] ?? 0) + take;
        emit({
          kind: 'loot',
          text: `Collected +${take} ${drop.resource.id.toUpperCase()}.`,
          sfx: 'loot',
          worldX: drop.x,
          worldY: drop.y,
        });
      }
      continue;
    }

    remainingLoot.push(drop);
  }
  state.lootDrops = remainingLoot;

  // 6. Mercenary ambush system & ambient ship spawning
  tickMercenaryHeat(state, dt, rng, nextId, emit);
  maintainAmbientEnemies(state, dt, rng, nextId);
}
