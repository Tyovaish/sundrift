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
  if (!isPlanet(fromLoc) && kind === 'manufacturing') {
    return false;
  }

  if (kind === 'manufacturing') {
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
  emit({
    kind: 'colony',
    text: `${kind === 'trade' ? 'Trade' : 'Manufacturing'} route established: ${fromLoc.name} <-> ${toLoc.name} (${RESOURCES[resourceId].short}).`,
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

    const raider: EnemyShip = {
      id: nextId('enemy'),
      name: isSmuggler ? 'Route Hijacker' : 'Convoy Raider',
      kind: isSmuggler ? 'smuggler' : 'bandit',
      faction: 'bandit',
      x: ex,
      y: ey,
      vx: 0,
      vy: 0,
      angle: angle + Math.PI,
      hp,
      maxHp: hp,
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

      if (route.kind === 'trade') {
        const baseRes = RESOURCES[route.resourceId].basePrice;
        const distBonus = Math.round(dist * 0.032);
        const payout = Math.round((baseRes * 1.45 + distBonus) * payoutMult);
        owner.credits += payout;
        owner.stats.creditsEarned += payout;
        route.totalGenerated += payout;
      } else {
        // Manufacturing route
        const fromIsPlanet = 'biome' in fromLoc;
        const toIsPlanet = 'biome' in toLoc;
        let hauledBonus = 1.0;

        if (arrivedAtTarget && fromIsPlanet && (fromLoc.stockpile[route.resourceId] ?? 0) >= 2) {
          fromLoc.stockpile[route.resourceId] -= 2;
          hauledBonus = 1.6;
        }

        if (arrivedAtTarget && toIsPlanet) {
          if (toLoc.focus === 'science') {
            const rp = Math.round(5 * payoutMult * hauledBonus);
            owner.researchPoints += rp;
            if (rng.next() < 0.35) {
              toLoc.stockpile.relics = (toLoc.stockpile.relics ?? 0) + 1;
            }
            route.totalGenerated += rp * 12;
          } else {
            const alloys = Math.max(1, Math.round(2 * hauledBonus));
            toLoc.stockpile.alloys = (toLoc.stockpile.alloys ?? 0) + alloys;
            const cr = Math.round(32 * payoutMult * hauledBonus);
            owner.credits += cr;
            owner.stats.creditsEarned += cr;
            route.totalGenerated += cr;
          }
        } else {
          const cr = Math.round(22 * payoutMult);
          owner.credits += cr;
          owner.stats.creditsEarned += cr;
          route.totalGenerated += cr;
        }
      }
    }
  }

  // Periodic route raid spawning
  const eligibleRoutes = state.routes.filter((r) => r.active && !r.disrupted);
  if (eligibleRoutes.length > 0) {
    state.raidCooldown -= dt;
    if (state.raidCooldown <= 0) {
      const cultureCount = state.planets.filter(
        (p) => p.owner !== 'neutral' && p.owner !== 'bandit' && p.focus === 'culture',
      ).length;
      const baseCd = 54 + cultureCount * 8;
      state.raidCooldown = baseCd * (stealthTech ? 1.8 : 1.0);
      const targetRoute = rng.pick(eligibleRoutes);
      spawnRouteRaid(state, targetRoute, nextId, rng, emit);
    }
  }
}
