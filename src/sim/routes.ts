import {
  BASE_MAX_ROUTES,
  ESCORT_CLEAR_COST,
  RESOURCES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  ResourceId,
  RouteKind,
  TradeRoute,
} from '../core/types';
import { getLocationById } from './economy';

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

export function getMaxRoutes(state: GameState): number {
  return BASE_MAX_ROUTES + (hasTechLocal(state, 'col_logistics') ? 2 : 0);
}

export function createRoute(
  state: GameState,
  player: PlayerShip,
  kind: RouteKind,
  fromPlanetId: string,
  toPlanetId: string,
  resourceId: ResourceId,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (fromPlanetId === toPlanetId) return false;
  if (state.routes.length >= getMaxRoutes(state)) return false;

  const fromLoc = getLocationById(state, fromPlanetId);
  const toLoc = getLocationById(state, toPlanetId);
  if (!fromLoc || !toLoc) return false;

  const isPlanet = (loc: typeof fromLoc): loc is Planet => 'biome' in loc;
  if (isPlanet(fromLoc) && (!fromLoc.probed || fromLoc.owner !== player.faction)) {
    return false;
  }
  if (!isPlanet(fromLoc) && (kind === 'refining' || kind === 'manufacturing')) {
    return false;
  }

  if (kind === 'refining' || kind === 'manufacturing') {
    if (!isPlanet(toLoc) || !toLoc.probed || toLoc.owner !== player.faction) {
      return false;
    }
  } else {
    if (isPlanet(toLoc)) {
      if (!toLoc.probed) return false;
      if (toLoc.owner !== player.faction && toLoc.owner !== 'neutral') {
        return false;
      }
    } else if (!toLoc.discovered) {
      return false;
    }
  }

  const route: TradeRoute = {
    id: nextId('route'),
    ownerId: player.id,
    kind,
    fromPlanetId,
    toPlanetId,
    resourceId,
    active: true,
    disrupted: false,
    disruptTimer: 0,
    courierProgress: 0,
    courierDirection: 1,
    totalGenerated: 0,
  };

  state.routes.push(route);
  const kindLabel =
    kind === 'trade' ? 'Trade' : kind === 'refining' ? 'Refining' : 'Manufacturing';
  emit({
    kind: 'colony',
    text: `${kindLabel} route established: ${fromLoc.name} <-> ${toLoc.name} (${RESOURCES[resourceId].short}).`,
    sfx: 'trade',
    worldX: fromLoc.x,
    worldY: fromLoc.y,
  });
  return true;
}

export function deleteRoute(
  state: GameState,
  routeId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const idx = state.routes.findIndex((r) => r.id === routeId);
  if (idx === -1) return false;
  state.routes.splice(idx, 1);

  // Detach any route raiders so they become normal roaming bandits
  for (const enemy of state.enemies) {
    if (enemy.routeRaidId === routeId) {
      enemy.routeRaidId = undefined;
    }
  }

  emit({
    kind: 'info',
    text: 'Logistics route decommissioned.',
  });
  return true;
}

export function escortClearRaid(
  state: GameState,
  player: PlayerShip,
  routeId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const route = state.routes.find((r) => r.id === routeId);
  if (!route || !route.disrupted) return false;
  if (player.credits < ESCORT_CLEAR_COST) return false;

  player.credits -= ESCORT_CLEAR_COST;
  state.enemies = state.enemies.filter((e) => e.routeRaidId !== routeId);
  route.disrupted = false;
  route.disruptTimer = 0;

  const pos = getRouteCourierPos(state, route);
  emit({
    kind: 'info',
    text: `Mercenary escort cleared route ambush (-${ESCORT_CLEAR_COST} CR). Convoy resumed.`,
    sfx: 'trade',
    worldX: pos?.x,
    worldY: pos?.y,
  });
  return true;
}

export function getRouteCourierPos(
  state: GameState,
  route: TradeRoute,
): { x: number; y: number } | null {
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!fromLoc || !toLoc) return null;
  const t = Math.max(0, Math.min(1, route.courierProgress));
  return {
    x: fromLoc.x + (toLoc.x - fromLoc.x) * t,
    y: fromLoc.y + (toLoc.y - fromLoc.y) * t,
  };
}

export function attackRouteCourier(
  state: GameState,
  player: PlayerShip,
  routeId: string,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): EnemyShip | null {
  if (!player.alive) return null;
  const route = state.routes.find((r) => r.id === routeId && r.active);
  if (!route || route.disrupted) return null;

  const pos = getRouteCourierPos(state, route);
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!pos || !fromLoc || !toLoc) return null;

  const tier = Math.max(1, Math.min(4, Math.max(fromLoc.ring, toLoc.ring)));
  const maxHp = 95 + tier * 25;
  const freighter: EnemyShip = {
    id: nextId('enemy'),
    name: `${RESOURCES[route.resourceId].short} Cargo Freighter`,
    kind: 'trader',
    faction: 'neutral',
    disposition: 'hostile',
    provoked: true,
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    angle: Math.atan2(toLoc.y - fromLoc.y, toLoc.x - fromLoc.x),
    hp: maxHp,
    maxHp,
    shield: 35,
    maxShield: 35,
    shieldCooldown: 0,
    speed: 140,
    damage: 9 + tier * 2,
    range: 340,
    fireRate: 1.25,
    fireCooldown: 0.5,
    tier,
    homeX: pos.x,
    homeY: pos.y,
    routeRaidId: route.id,
    stolenCargo: {
      [route.resourceId]: 6 + rng.int(2, 6),
    },
  };

  state.enemies.push(freighter);
  route.disrupted = true;
  route.disruptTimer = 0;

  emit({
    kind: 'alert',
    text: `Attacking ${freighter.name} between ${fromLoc.name} & ${toLoc.name}! Destroy to claim cargo.`,
    sfx: 'alert',
    worldX: pos.x,
    worldY: pos.y,
  });

  return freighter;
}

function spawnRouteRaid(
  state: GameState,
  route: TradeRoute,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const pos = getRouteCourierPos(state, route);
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!pos || !fromLoc || !toLoc) return;

  const ring = Math.max(fromLoc.ring, toLoc.ring);
  const tier = Math.max(1, Math.min(4, ring));

  for (let i = 0; i < 2; i++) {
    const angle = rng.range(0, Math.PI * 2);
    const offset = rng.range(45, 95);
    const ex = pos.x + Math.cos(angle) * offset;
    const ey = pos.y + Math.sin(angle) * offset;
    const isSmuggler = i === 1 && rng.next() < 0.5;
    const hp = 70 + tier * 38;
    const maxShield = 12 + tier * 8;

    const raider: EnemyShip = {
      id: nextId('enemy'),
      name: isSmuggler ? 'Route Hijacker' : 'Convoy Raider',
      kind: isSmuggler ? 'smuggler' : 'bandit',
      faction: 'bandit',
      disposition: 'hostile',
      provoked: true,
      x: ex,
      y: ey,
      vx: 0,
      vy: 0,
      angle: angle + Math.PI,
      hp,
      maxHp: hp,
      shield: maxShield,
      maxShield,
      shieldCooldown: 0,
      speed: 165 + tier * 10,
      damage: 9 + tier * 3,
      range: 340,
      fireRate: 1.4,
      fireCooldown: 0.5,
      tier,
      homeX: pos.x,
      homeY: pos.y,
      routeRaidId: route.id,
      stolenCargo: { [route.resourceId]: rng.int(1, 3) },
    };
    state.enemies.push(raider);
  }

  route.disrupted = true;
  route.disruptTimer = 0;

  emit({
    kind: 'alert',
    text: `Convoy ambushed between ${fromLoc.name} & ${toLoc.name}! Clear raiders or hire escort.`,
    sfx: 'alert',
    worldX: pos.x,
    worldY: pos.y,
  });
}

export function tickRoutes(
  state: GameState,
  dt: number,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const convoyTech = hasTechLocal(state, 'rel_convoys');
  const stealthTech = hasTechLocal(state, 'rel_stealth');
  const speedMult = convoyTech ? 1.5 : 1.0;
  const payoutMult = convoyTech ? 1.25 : 1.0;

  // Recompute supplyBonus cleanly across active non-disrupted routes
  const computedSupplyBonus = new Map<string, number>();
  for (const route of state.routes) {
    if (!route.active || route.disrupted) continue;
    const fromLoc = getLocationById(state, route.fromPlanetId);
    const toLoc = getLocationById(state, route.toPlanetId);
    if (!fromLoc || !toLoc || !('biome' in fromLoc) || !('biome' in toLoc)) continue;

    if (fromLoc.focus === 'extraction' && toLoc.focus === 'refining') {
      computedSupplyBonus.set(
        toLoc.id,
        (computedSupplyBonus.get(toLoc.id) ?? 0) + 1.0,
      );
    } else if (fromLoc.focus === 'refining' && toLoc.focus === 'manufacturing') {
      computedSupplyBonus.set(
        toLoc.id,
        (computedSupplyBonus.get(toLoc.id) ?? 0) + 1.25,
      );
    }
  }

  for (const planet of state.planets) {
    const targetBonus = computedSupplyBonus.get(planet.id);
    if (targetBonus !== undefined) {
      planet.supplyBonus = Math.min(2, targetBonus);
    } else if (planet.supplyBonus > 0) {
      planet.supplyBonus = Math.max(0, planet.supplyBonus - 0.1 * dt);
    }
  }

  for (const route of state.routes) {
    if (!route.active) continue;

    if (route.disrupted) {
      route.disruptTimer += dt;
      const raidersLeft = state.enemies.some((e) => e.routeRaidId === route.id);
      if (!raidersLeft) {
        route.disrupted = false;
        route.disruptTimer = 0;
        const pos = getRouteCourierPos(state, route);
        emit({
          kind: 'info',
          text: 'Route ambush cleared! Logistics convoy has resumed.',
          sfx: 'trade',
          worldX: pos?.x,
          worldY: pos?.y,
        });
      }
      continue;
    }

    const fromLoc = getLocationById(state, route.fromPlanetId);
    const toLoc = getLocationById(state, route.toPlanetId);
    if (!fromLoc || !toLoc) continue;

    const dist = Math.max(220, Math.hypot(toLoc.x - fromLoc.x, toLoc.y - fromLoc.y));
    const speed = (155 * speedMult) / dist;
    route.courierProgress += route.courierDirection * speed * dt;

    if (route.courierProgress >= 1 || route.courierProgress <= 0) {
      const arrivedAtTarget = route.courierProgress >= 1;
      route.courierProgress = arrivedAtTarget ? 1 : 0;
      route.courierDirection = arrivedAtTarget ? -1 : 1;

      const owner = state.players[route.ownerId] ?? state.players[state.localPlayerId];
      if (!owner) continue;

      const fromIsPlanet = 'biome' in fromLoc;
      const toIsPlanet = 'biome' in toLoc;
      const isOptimalRefining =
        fromIsPlanet &&
        toIsPlanet &&
        fromLoc.focus === 'extraction' &&
        toLoc.focus === 'refining';
      const isOptimalMfg =
        fromIsPlanet &&
        toIsPlanet &&
        fromLoc.focus === 'refining' &&
        toLoc.focus === 'manufacturing';

      const baseRes = RESOURCES[route.resourceId].basePrice;
      const distBonus = Math.round(dist * 0.032);
      const basePayout = baseRes * 1.45 + distBonus;

      if (isOptimalRefining) {
        let hauledBonus = 1.0;
        if (arrivedAtTarget && (fromLoc.stockpile[route.resourceId] ?? 0) >= 2) {
          fromLoc.stockpile[route.resourceId] -= 2;
          hauledBonus = 1.35;
        }
        if (arrivedAtTarget) {
          const alloys = Math.max(1, Math.round(2 * hauledBonus * payoutMult));
          toLoc.stockpile.alloys = (toLoc.stockpile.alloys ?? 0) + alloys;
        }
        const payout = Math.round(basePayout * 1.4 * payoutMult);
        owner.credits += payout;
        owner.stats.creditsEarned += payout;
        route.totalGenerated += payout;
      } else if (isOptimalMfg) {
        let hauledBonus = 1.0;
        const mfgRes = (fromLoc.stockpile.alloys ?? 0) >= 2 ? 'alloys' : route.resourceId;
        if (arrivedAtTarget && (fromLoc.stockpile[mfgRes] ?? 0) >= 2) {
          fromLoc.stockpile[mfgRes] -= 2;
          hauledBonus = 1.25;
        }
        const payout = Math.round(basePayout * 1.5 * payoutMult * hauledBonus);
        owner.credits += payout;
        owner.stats.creditsEarned += payout;
        route.totalGenerated += payout;
      } else if (route.kind === 'trade') {
        const payout = Math.round(basePayout * payoutMult);
        owner.credits += payout;
        owner.stats.creditsEarned += payout;
        route.totalGenerated += payout;
      } else {
        // Non-optimal refining/manufacturing route still earns normal credits + modest cargo haul
        let hauledBonus = 1.0;
        if (arrivedAtTarget && fromIsPlanet && (fromLoc.stockpile[route.resourceId] ?? 0) >= 2) {
          fromLoc.stockpile[route.resourceId] -= 2;
          hauledBonus = 1.25;
        }
        if (arrivedAtTarget && toIsPlanet) {
          if (toLoc.focus === 'science') {
            const rp = Math.round(4 * payoutMult * hauledBonus);
            owner.researchPoints += rp;
            if (rng.next() < 0.3) {
              toLoc.stockpile.relics = (toLoc.stockpile.relics ?? 0) + 1;
            }
          } else if (toLoc.focus === 'refining') {
            toLoc.stockpile.alloys = (toLoc.stockpile.alloys ?? 0) + 1;
          }
        }
        const payout = Math.round(basePayout * payoutMult * hauledBonus);
        owner.credits += payout;
        owner.stats.creditsEarned += payout;
        route.totalGenerated += payout;
      }
    }
  }

  // Periodic route raid spawning
  const eligibleRoutes = state.routes.filter((r) => r.active && !r.disrupted);
  if (eligibleRoutes.length > 0) {
    state.raidCooldown -= dt;
    if (state.raidCooldown <= 0) {
      const scienceCount = state.planets.filter(
        (p) => p.owner !== 'neutral' && p.owner !== 'bandit' && p.focus === 'science',
      ).length;
      const baseCd = 54 + scienceCount * 8;
      state.raidCooldown = baseCd * (stealthTech ? 1.8 : 1.0);
      const targetRoute = rng.pick(eligibleRoutes);
      spawnRouteRaid(state, targetRoute, nextId, rng, emit);
    }
  }
}
