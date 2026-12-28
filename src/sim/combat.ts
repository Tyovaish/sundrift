import {
  emptyCargo,
  FACTIONS,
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
} from '../core/types';
import { revealFogAt } from './galaxyGen';
import { computeShipStats, generateShipPart, getCargoUsed } from './lootGen';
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
  player.stats.deaths += 1;
  player.extractingPlanetId = null;
  player.extractAccumulator = 0;
  player.mercenaryHeat = 0;

  // Respawn at nearest friendly planet or Ring 1 station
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

  const stats = computeShipStats(player, state.unlockedTechs);
  if (respawnLoc) {
    player.x = respawnLoc.x + respawnLoc.orbitRadius * 0.85;
    player.y = respawnLoc.y;
  } else {
    player.x = 500;
    player.y = 0;
  }
  player.vx = 0;
  player.vy = 0;
  player.hp = stats.maxHp;
  player.shield = stats.maxShield;
  player.fuel = stats.fuelMax;
  player.shieldCooldown = 0;
  player.alive = true;

  emit({
    kind: 'alert',
    text: hasCargo
      ? `${player.callsign} hull breached! Cargo lost — respawned at ${respawnLoc?.name ?? 'Free Port'}.`
      : `${player.callsign} hull breached! Emergency warp to ${respawnLoc?.name ?? 'Free Port'}.`,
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
    Math.floor(state.elapsed / 2.5) > Math.floor((state.elapsed - dt) / 2.5);
  const stealthMult = state.unlockedTechs.includes('rel_stealth') ? 0.5 : 1.0;

  for (const player of Object.values(state.players)) {
    if (!player.alive) continue;

    const cargoUsed = getCargoUsed(player.cargo);
    const nearOwnedColony = state.planets.some(
      (p) =>
        p.owner === player.faction &&
        Math.hypot(player.x - p.x, player.y - p.y) <= p.orbitRadius * 1.4,
    );

    if (cargoUsed === 0 && !nearOwnedColony && player.mercenaryHeat > 0) {
      player.mercenaryHeat = Math.max(0, player.mercenaryHeat - 0.025 * dt);
    }

    if (!shouldRoll || player.mercenaryHeat <= 0.12) continue;

    const stats = computeShipStats(player, state.unlockedTechs);
    const fillRatio =
      stats.cargoCapacity > 0
        ? Math.min(1, cargoUsed / stats.cargoCapacity)
        : 0;
    const chance = Math.min(
      0.85,
      (player.mercenaryHeat * 0.52 + fillRatio * 0.35) * stealthMult,
    );

    if (rng.next() < chance) {
      const count = player.mercenaryHeat > 0.55 ? 2 : 1;
      const moveSpeed = Math.hypot(player.vx, player.vy);
      const baseAngle =
        moveSpeed > 25 ? Math.atan2(player.vy, player.vx) : player.angle;
      const tier = Math.max(
        1,
        Math.min(4, Math.ceil(Math.hypot(player.x, player.y) / 950)),
      );

      for (let i = 0; i < count; i++) {
        const a = baseAngle + rng.range(-0.85, 0.85);
        const mx = player.x + Math.cos(a) * 420;
        const my = player.y + Math.sin(a) * 420;
        const maxHp = 75 + tier * 35;
        const maxShield = 30 + tier * 15;
        state.enemies.push({
          id: nextId('enemy'),
          name: count > 1 && i === 1 ? 'Mercenary Striker' : 'Mercenary Interceptor',
          kind: 'mercenary',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: true,
          x: mx,
          y: my,
          vx: 0,
          vy: 0,
          angle: a + Math.PI,
          hp: maxHp,
          maxHp,
          shield: maxShield,
          maxShield,
          shieldCooldown: 0,
          speed: 175 + tier * 12,
          damage: 10 + tier * 4,
          range: 360,
          fireRate: 1.5,
          fireCooldown: 0.45,
          tier,
          homeX: player.x,
          homeY: player.y,
          stolenCargo: { alloys: rng.int(1, 2) },
        });
      }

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
      state.enemies.push({
        id: nextId('enemy'),
        name: `${FACTIONS[p.owner as FactionId].name.split(' ')[0]} Patrol`,
        kind: 'patrol',
        faction: p.owner,
        disposition: 'hostile',
        provoked: false,
        x: p.x + Math.cos(a) * (p.orbitRadius + 55),
        y: p.y + Math.sin(a) * (p.orbitRadius + 55),
        vx: 0,
        vy: 0,
        angle: a,
        hp,
        maxHp: hp,
        shield: maxShield,
        maxShield,
        shieldCooldown: 0,
        speed: 155 + p.ring * 10,
        damage: 9 + p.ring * 4,
        range: 350,
        fireRate: 1.4,
        fireCooldown: 0.5,
        tier: p.ring,
        homeX: p.x,
        homeY: p.y,
        stolenCargo: { alloys: rng.int(1, 2) },
      });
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
    state.enemies.push({
      id: nextId('enemy'),
      name: isPatrol ? `${factionShort} Cruiser` : `${factionShort} Freighter`,
      kind: isPatrol ? 'patrol' : 'trader',
      faction: playerFaction,
      disposition: 'friendly',
      provoked: false,
      x,
      y,
      vx: 0,
      vy: 0,
      angle,
      hp,
      maxHp: hp,
      shield: maxShield,
      maxShield,
      shieldCooldown: 0,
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
    });
    return;
  }

  if (neutralCount < 5) {
    const dest = pickRandomPort(state, rng);
    const hp = 80 + ring * 22;
    const maxShield = 22 + ring * 6;
    state.enemies.push({
      id: nextId('enemy'),
      name: rng.pick(['Free Hauler', 'Drift Merchant', 'Nomad Tanker', 'Guild Courier']),
      kind: 'trader',
      faction: 'neutral',
      disposition: 'neutral',
      provoked: false,
      x,
      y,
      vx: 0,
      vy: 0,
      angle,
      hp,
      maxHp: hp,
      shield: maxShield,
      maxShield,
      shieldCooldown: 0,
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
    });
    return;
  }

  const isSmuggler = ring >= 2 && rng.next() < 0.35;
  const hp = 60 + ring * 42;
  const maxShield = isSmuggler ? 20 + ring * 8 : 0;
  state.enemies.push({
    id: nextId('enemy'),
    name: isSmuggler ? 'Drift Smuggler' : ring === 1 ? 'Dust Skiff' : 'Dusk Raider',
    kind: isSmuggler ? 'smuggler' : 'bandit',
    faction: 'bandit',
    disposition: 'hostile',
    provoked: false,
    x,
    y,
    vx: 0,
    vy: 0,
    angle: angle + Math.PI,
    hp,
    maxHp: hp,
    shield: maxShield,
    maxShield,
    shieldCooldown: 0,
    speed: 145 + ring * 12,
    damage: 7 + ring * 4,
    range: 330,
    fireRate: 1.35,
    fireCooldown: 0.5,
    tier: ring,
    homeX: x,
    homeY: y,
    stolenCargo: isSmuggler
      ? { contraband: rng.int(1, 2) }
      : { [rng.pick(['silica', 'helium', 'alloys'] as const)]: rng.int(1, 3) },
  });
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

  // 2. Rival planet orbital defense turrets
  for (const planet of state.planets) {
    if (planet.owner === 'neutral' || planet.owner === 'bandit' || planet.defenseHp <= 0) {
      continue;
    }
    planet.turretCooldown = Math.max(0, planet.turretCooldown - dt);
    if (planet.turretCooldown > 0) continue;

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
  }

  // 3. Ship AI (friendly/neutral meandering + hostile combat + shield regen)
  for (const enemy of state.enemies) {
    if (enemy.hp <= 0) continue;
    enemy.fireCooldown = Math.max(0, enemy.fireCooldown - dt);
    enemy.shieldCooldown = Math.max(0, enemy.shieldCooldown - dt);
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

      let aggroRadius = 460;
      if (enemy.kind === 'bounty') aggroRadius = 680;
      else if (enemy.kind === 'mercenary') aggroRadius = 720;
      else if (enemy.kind === 'patrol') aggroRadius = 430;
      else if (enemy.kind === 'smuggler') aggroRadius = 340;
      if (enemy.provoked) aggroRadius = Math.max(aggroRadius, 620);

      if (nearest && (enemy.kind === 'bandit' || enemy.kind === 'smuggler')) {
        if (
          nearest.player.faction === 'vesper' &&
          (nearest.player.cargo.contraband ?? 0) === 0
        ) {
          aggroRadius = Math.round(aggroRadius * 0.62);
        }
      }

      if (nearest && nearest.dist <= aggroRadius) {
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
          // Strafe orbit around player
          const strafeDir =
            enemy.kind === 'bounty' || enemy.kind === 'mercenary' ? 1 : -1;
          desiredVx = (-dy / d) * enemy.speed * 0.75 * strafeDir;
          desiredVy = (dx / d) * enemy.speed * 0.75 * strafeDir;
        }

        if (d <= enemy.range && enemy.fireCooldown <= 0) {
          const pSpeed = 480 + enemy.tier * 25;
          state.projectiles.push({
            id: nextId('proj'),
            ownerId: enemy.id,
            fromPlayer: false,
            faction: enemy.faction,
            archetype: enemy.kind === 'bounty' ? 'rail' : 'pulse',
            x: enemy.x + Math.cos(aimAngle) * 14,
            y: enemy.y + Math.sin(aimAngle) * 14,
            vx: Math.cos(aimAngle) * pSpeed,
            vy: Math.sin(aimAngle) * pSpeed,
            damage: enemy.damage,
            ttl: (enemy.range * 1.15) / pSpeed,
          });
          enemy.fireCooldown = 1 / Math.max(0.3, enemy.fireRate);
        }
      } else if (enemy.destX !== undefined && enemy.destY !== undefined) {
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
        // Patrol / return near home position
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
    }

    enemy.vx += (desiredVx - enemy.vx) * Math.min(1, 5 * dt);
    enemy.vy += (desiredVy - enemy.vy) * Math.min(1, 5 * dt);
    enemy.x += enemy.vx * dt;
    enemy.y += enemy.vy * dt;
  }

  // 4. Projectiles & collisions
  const activeProjectiles: Projectile[] = [];
  for (const proj of state.projectiles) {
    proj.ttl -= dt;
    if (proj.ttl <= 0) continue;

    // Gentle homing for missiles
    if (proj.archetype === 'missile' && proj.targetId) {
      const target = state.enemies.find(
        (e) => e.id === proj.targetId && e.hp > 0,
      );
      if (target) {
        const curSpeed = Math.hypot(proj.vx, proj.vy);
        const curAngle = Math.atan2(proj.vy, proj.vx);
        const aimAngle = Math.atan2(target.y - proj.y, target.x - proj.x);
        const nextAngle = lerpAngle(curAngle, aimAngle, 6.5 * dt);
        proj.vx = Math.cos(nextAngle) * curSpeed;
        proj.vy = Math.sin(nextAngle) * curSpeed;
      }
    }

    proj.x += proj.vx * dt;
    proj.y += proj.vy * dt;

    let consumed = false;

    if (proj.fromPlayer) {
      for (const enemy of state.enemies) {
        if (enemy.hp <= 0) continue;
        const hitRadius = enemy.kind === 'bounty' ? 24 : 18;
        if (Math.hypot(proj.x - enemy.x, proj.y - enemy.y) <= hitRadius) {
          consumed = true;
          enemy.shieldCooldown = 4.5;
          if (enemy.disposition !== 'hostile') {
            enemy.provoked = true;
            enemy.disposition = 'hostile';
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

          if (enemy.hp <= 0) {
            const killer =
              state.players[proj.ownerId] ?? state.players[state.localPlayerId];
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

      if (!consumed) {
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
      // Enemy or turret projectile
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

    if (!consumed) {
      activeProjectiles.push(proj);
    }
  }
  state.projectiles = activeProjectiles;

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
