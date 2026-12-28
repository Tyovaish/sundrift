import { describe, expect, it } from 'vitest';
import {
  FACTIONS,
  PLANET_COUNT,
  PROBE_COST,
  RESOURCE_LIST,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import type { ShipPart } from '../src/core/types';
import { getColonizeCost } from '../src/sim/colonies';
import { getResourcePrice } from '../src/sim/economy';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import {
  computeShipStats,
  generateShipPart,
  getCargoUsed,
} from '../src/sim/lootGen';

describe('SUNDRIFT Core Simulation', () => {
  describe('Galaxy generation', () => {
    it('creates 18 planets across rings 1-4, 3 stations including 1 black market, non-overlapping planets, and a ready homeworld', () => {
      const state = createInitialGameState('solstice', 101);

      expect(state.planets).toHaveLength(PLANET_COUNT);
      expect(PLANET_COUNT).toBe(18);

      const ringCounts = new Map<number, number>();
      for (const planet of state.planets) {
        expect(planet.ring).toBeGreaterThanOrEqual(1);
        expect(planet.ring).toBeLessThanOrEqual(4);
        ringCounts.set(planet.ring, (ringCounts.get(planet.ring) ?? 0) + 1);
      }
      expect(ringCounts.get(1)).toBe(4);
      expect(ringCounts.get(2)).toBe(5);
      expect(ringCounts.get(3)).toBe(5);
      expect(ringCounts.get(4)).toBe(4);

      expect(state.stations).toHaveLength(3);
      const blackMarkets = state.stations.filter((s) => s.isBlackMarket);
      expect(blackMarkets).toHaveLength(1);

      // No overlapping planet positions
      for (let i = 0; i < state.planets.length; i++) {
        for (let j = i + 1; j < state.planets.length; j++) {
          const a = state.planets[i];
          const b = state.planets[j];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          expect(dist).toBeGreaterThan(a.radius + b.radius + 40);
        }
      }

      // Homeworld owned, discovered, probed, with relay
      const homeworld = state.planets[0];
      expect(homeworld.owner).toBe('solstice');
      expect(homeworld.discovered).toBe(true);
      expect(homeworld.probed).toBe(true);
      expect(homeworld.hasRelay).toBe(true);
    });
  });

  describe('Expanding Fog of War', () => {
    it('adds fog reveal points and marks nearby planets as discovered when player moves into an unexplored region', () => {
      const state = createInitialGameState('solstice', 202);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      // Clear ambient enemies so combat doesn't interfere with movement test
      state.enemies = [];

      const target = state.planets.find((p) => !p.discovered && p.ring >= 2);
      expect(target).toBeDefined();
      if (!target) return;

      const initialFogCount = state.fogRevealPoints.length;

      // Steer player toward the undiscovered planet until discovered
      for (let i = 0; i < 400; i++) {
        const dx = target.x - player.x;
        const dy = target.y - player.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 50) break;

        engine.dispatch({
          type: 'set_input',
          playerId: player.id,
          input: {
            moveX: dx / dist,
            moveY: dy / dist,
            boost: true,
            focusEnemyId: null,
          },
        });
        engine.step(0.05);
        if (target.discovered) break;
      }

      expect(state.fogRevealPoints.length).toBeGreaterThan(initialFogCount);
      expect(target.discovered).toBe(true);
    });
  });

  describe('Three Factions & Economy', () => {
    it('gives Solstice Accord -35% colonize cost and free probes', () => {
      const solsticeState = createInitialGameState('solstice', 303);
      const meridianState = createInitialGameState('meridian', 303);

      const sPlanet = solsticeState.planets.find((p) => p.owner === 'neutral')!;
      const mPlanet = meridianState.planets.find((p) => p.owner === 'neutral')!;

      const sCost = getColonizeCost(sPlanet, 'solstice');
      const mCost = getColonizeCost(mPlanet, 'meridian');
      expect(FACTIONS.solstice.colonizeCostMult).toBe(0.65);
      expect(sCost.credits).toBe(Math.round(mCost.credits * 0.65));

      const sEngine = new GameEngine(solsticeState);
      const sPlayer = solsticeState.players[solsticeState.localPlayerId];
      const sStartCredits = sPlayer.credits;
      sEngine.dispatch({
        type: 'launch_probe',
        playerId: sPlayer.id,
        planetId: sPlanet.id,
      });
      expect(solsticeState.probes).toHaveLength(1);
      expect(sPlayer.credits).toBe(sStartCredits);

      const mEngine = new GameEngine(meridianState);
      const mPlayer = meridianState.players[meridianState.localPlayerId];
      const mStartCredits = mPlayer.credits;
      mEngine.dispatch({
        type: 'launch_probe',
        playerId: mPlayer.id,
        planetId: mPlanet.id,
      });
      expect(meridianState.probes).toHaveLength(1);
      expect(mPlayer.credits).toBe(mStartCredits - PROBE_COST);
    });

    it('allows Iron Meridian to Strip-Mine a probed planet for massive yield and sets stripMined = true', () => {
      const state = createInitialGameState('meridian', 404);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      const target = state.planets.find((p) => p.owner === 'neutral')!;
      target.probed = true;
      target.discovered = true;
      // Place player in orbit
      player.x = target.x + target.orbitRadius * 0.5;
      player.y = target.y;

      const creditsBefore = player.credits;
      const cargoBefore = getCargoUsed(player.cargo);

      engine.dispatch({
        type: 'strip_mine',
        playerId: player.id,
        planetId: target.id,
      });

      expect(target.stripMined).toBe(true);
      expect(player.credits).toBeGreaterThan(creditsBefore + 100);
      expect(getCargoUsed(player.cargo)).toBeGreaterThan(cargoBefore);

      // Cannot strip-mine the same planet twice
      const creditsAfterFirst = player.credits;
      engine.dispatch({
        type: 'strip_mine',
        playerId: player.id,
        planetId: target.id,
      });
      expect(player.credits).toBe(creditsAfterFirst);

      // Solstice Accord cannot strip-mine
      const solsticeState = createInitialGameState('solstice', 404);
      const solsticeEngine = new GameEngine(solsticeState);
      const sPlayer = solsticeState.players[solsticeState.localPlayerId];
      const sTarget = solsticeState.planets.find((p) => p.owner === 'neutral')!;
      sTarget.probed = true;
      sPlayer.x = sTarget.x;
      sPlayer.y = sTarget.y;
      solsticeEngine.dispatch({
        type: 'strip_mine',
        playerId: sPlayer.id,
        planetId: sTarget.id,
      });
      expect(sTarget.stripMined).toBe(false);
    });

    it('gives Vesper Freebooters higher Contraband sell prices at non-black-market ports', () => {
      const vesperState = createInitialGameState('vesper', 505);
      const solsticeState = createInitialGameState('solstice', 505);

      const vesperPort = vesperState.stations.find((s) => !s.isBlackMarket)!;
      const solsticePort = solsticeState.stations.find((s) => !s.isBlackMarket)!;

      const vesperPlayer = vesperState.players[vesperState.localPlayerId];
      const solsticePlayer = solsticeState.players[solsticeState.localPlayerId];

      const vesperPrice = getResourcePrice(
        vesperState,
        vesperPort.id,
        'contraband',
        'sell',
        vesperPlayer,
      );
      const solsticePrice = getResourcePrice(
        solsticeState,
        solsticePort.id,
        'contraband',
        'sell',
        solsticePlayer,
      );

      expect(vesperPrice).toBeGreaterThan(solsticePrice);

      // Verify actual trade execution pays the higher Vesper price
      vesperPlayer.x = vesperPort.x;
      vesperPlayer.y = vesperPort.y;
      vesperPlayer.cargo.contraband = 2;
      const vCredBefore = vesperPlayer.credits;
      new GameEngine(vesperState).dispatch({
        type: 'trade_resource',
        playerId: vesperPlayer.id,
        locationId: vesperPort.id,
        resourceId: 'contraband',
        amount: 2,
        action: 'sell',
      });
      expect(vesperPlayer.credits - vCredBefore).toBe(vesperPrice * 2);
    });

    it('respects cargo capacity and credits accurately when buying and selling resources', () => {
      const state = createInitialGameState('solstice', 606);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const port = state.stations.find((s) => !s.isBlackMarket)!;

      player.x = port.x;
      player.y = port.y;

      const stats = computeShipStats(player, state.unlockedTechs);
      const silicaBuyPrice = getResourcePrice(state, port.id, 'silica', 'buy', player);
      const silicaSellPrice = getResourcePrice(state, port.id, 'silica', 'sell', player);

      // Give enough credits to test capacity limit cleanly
      player.credits = 5000;

      // Attempt to buy more than cargoCapacity -> rejected
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: port.id,
        resourceId: 'silica',
        amount: stats.cargoCapacity + 1,
        action: 'buy',
      });
      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(player.credits).toBe(5000);

      // Buy exact amount within capacity
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: port.id,
        resourceId: 'silica',
        amount: 10,
        action: 'buy',
      });
      expect(player.cargo.silica).toBe(10);
      expect(player.credits).toBe(5000 - silicaBuyPrice * 10);

      // Attempt to buy when credits are insufficient -> rejected
      player.credits = silicaBuyPrice - 1;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: port.id,
        resourceId: 'silica',
        amount: 1,
        action: 'buy',
      });
      expect(player.cargo.silica).toBe(10);
      expect(player.credits).toBe(silicaBuyPrice - 1);

      // Attempt to sell more than held -> rejected
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: port.id,
        resourceId: 'silica',
        amount: 11,
        action: 'sell',
      });
      expect(player.cargo.silica).toBe(10);

      // Sell 4 units -> accurate credit & cargo update
      const creditsBeforeSell = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: port.id,
        resourceId: 'silica',
        amount: 4,
        action: 'sell',
      });
      expect(player.cargo.silica).toBe(6);
      expect(player.credits).toBe(creditsBeforeSell + silicaSellPrice * 4);
    });
  });

  describe('Loot-style Ship Parts', () => {
    it('dynamically updates computeShipStats when equipping extra parts across all slots', () => {
      const state = createInitialGameState('solstice', 707);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const baseStats = computeShipStats(player, state.unlockedTechs);

      const customParts: ShipPart[] = [
        {
          id: 'test_wpn',
          name: 'Heavy Railbeam Mk.3',
          slot: 'weapon',
          rarity: 'rare',
          tier: 3,
          weaponArchetype: 'rail',
          stats: { damage: 60, fireRate: 1.5, range: 600, projectileSpeed: 1000 },
          value: 400,
        },
        {
          id: 'test_sto',
          name: 'Expanded Ore Hold Mk.3',
          slot: 'storage',
          rarity: 'rare',
          tier: 3,
          stats: { cargoCapacity: 28, miningRate: 0.6 },
          value: 320,
        },
        {
          id: 'test_thr',
          name: 'Overclocked Jet Mk.3',
          slot: 'thruster',
          rarity: 'rare',
          tier: 3,
          stats: { speedBonus: 55, boostBonus: 90, fuelCapacity: 40, fuelRegen: 5 },
          value: 350,
        },
        {
          id: 'test_hull',
          name: 'Aegis Frame Mk.3',
          slot: 'hull',
          rarity: 'rare',
          tier: 3,
          stats: { maxHp: 95, maxShield: 45, hullRegen: 2.0 },
          value: 380,
        },
        {
          id: 'test_util',
          name: 'Deep Scanner Mk.3',
          slot: 'utility',
          rarity: 'rare',
          tier: 3,
          stats: { scanRadius: 220, miningRate: 1.1, contrabandBonus: 0.14 },
          value: 310,
        },
      ];

      player.inventory.push(...customParts);
      for (const part of customParts) {
        engine.dispatch({
          type: 'equip_part',
          playerId: player.id,
          partId: part.id,
        });
      }

      const updated = computeShipStats(player, state.unlockedTechs);
      expect(updated.weapons[0].id).toBe('test_wpn');
      expect(updated.cargoCapacity).toBeGreaterThan(baseStats.cargoCapacity);
      expect(updated.speed).toBeGreaterThan(baseStats.speed);
      expect(updated.boostSpeed).toBeGreaterThan(baseStats.boostSpeed);
      expect(updated.fuelMax).toBeGreaterThan(baseStats.fuelMax);
      expect(updated.maxHp).toBeGreaterThan(baseStats.maxHp);
      expect(updated.maxShield).toBeGreaterThan(baseStats.maxShield);
      expect(updated.hullRegen).toBe(2);
      expect(updated.scanRadius).toBeGreaterThan(baseStats.scanRadius);
      expect(updated.miningRate).toBeGreaterThan(baseStats.miningRate);
      expect(updated.contrabandBonus).toBe(0.14);
    });

    it('expands weapon slots to 2 when unlocking ship_twin_guns and allows equipping 2 weapons simultaneously', () => {
      const state = createInitialGameState('meridian', 808);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const rng = new SeededRng(808);

      player.researchPoints = 100;
      player.credits = 1000;

      expect(computeShipStats(player, state.unlockedTechs).weaponSlots).toBe(1);

      engine.dispatch({
        type: 'unlock_tech',
        playerId: player.id,
        techId: 'ship_twin_guns',
      });

      expect(state.unlockedTechs).toContain('ship_twin_guns');
      expect(player.loadout.weapon).toHaveLength(2);
      expect(computeShipStats(player, state.unlockedTechs).weaponSlots).toBe(2);

      const secondWeapon = generateShipPart(rng, 'extra_wpn_1', 2, 0.2, 'weapon', 'rare');
      player.inventory.push(secondWeapon);

      engine.dispatch({
        type: 'equip_part',
        playerId: player.id,
        partId: secondWeapon.id,
        slotIndex: 1,
      });

      const stats = computeShipStats(player, state.unlockedTechs);
      expect(stats.weapons).toHaveLength(2);
      expect(stats.weapons[0]?.id).toBe('starter_wpn_meridian');
      expect(stats.weapons[1]?.id).toBe('extra_wpn_1');
    });
  });

  describe('Combat & Death Penalty', () => {
    it('awards loot/credits and increments enemiesDestroyed when destroying an enemy', () => {
      const state = createInitialGameState('vesper', 909);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      // Isolate a single low-HP bandit within range
      state.enemies = [
        {
          id: 'enemy_target',
          name: 'Test Skiff',
          kind: 'bandit',
          faction: 'bandit',
          x: player.x + 120,
          y: player.y,
          vx: 0,
          vy: 0,
          angle: Math.PI,
          hp: 10,
          maxHp: 60,
          speed: 0,
          damage: 0,
          range: 200,
          fireRate: 0.5,
          fireCooldown: 99,
          tier: 1,
          homeX: player.x + 120,
          homeY: player.y,
          stolenCargo: {},
        },
      ];

      const creditsBefore = player.credits;
      const destroyedBefore = player.stats.enemiesDestroyed;

      // Step enough for auto-fire projectile to kill enemy and spawn drops
      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
        if (player.stats.enemiesDestroyed > destroyedBefore) break;
      }

      expect(player.stats.enemiesDestroyed).toBe(destroyedBefore + 1);
      expect(state.enemies.find((e) => e.id === 'enemy_target')).toBeUndefined();
      expect(state.lootDrops.length).toBeGreaterThan(0);

      // Move toward drop or step magnetic pull if nearby; fly to first loot drop to collect credits
      const drop = state.lootDrops[0];
      player.x = drop.x;
      player.y = drop.y;
      engine.step(0.05);

      expect(player.credits).toBeGreaterThan(creditsBefore);
    });

    it('wipes 100% of cargo, records lastDeathLostCargo, keeps loadout & credits, and respawns with full HP at friendly location on death', () => {
      const state = createInitialGameState('solstice', 1010);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      // Move player out near a hostile enemy so death is clearly away from homeworld
      const enemyX = 2400;
      const enemyY = 0;
      player.x = enemyX - 60;
      player.y = enemyY;
      player.shield = 0;
      player.hp = 5;
      player.credits = 777;
      player.cargo.silica = 7;
      player.cargo.alloys = 4;
      player.cargo.contraband = 2;

      const expectedLostCargo = { ...player.cargo };
      const equippedBefore = {
        weapon: player.loadout.weapon.map((p) => p?.id ?? null),
        storage: player.loadout.storage.map((p) => p?.id ?? null),
        thruster: player.loadout.thruster.map((p) => p?.id ?? null),
        hull: player.loadout.hull.map((p) => p?.id ?? null),
        utility: player.loadout.utility.map((p) => p?.id ?? null),
      };

      // Prevent player from killing the enemy before enemy fires
      player.weaponCooldowns = [99];
      state.enemies = [
        {
          id: 'enemy_killer',
          name: 'Apex Raider',
          kind: 'bandit',
          faction: 'bandit',
          x: enemyX,
          y: enemyY,
          vx: 0,
          vy: 0,
          angle: Math.PI,
          hp: 500,
          maxHp: 500,
          speed: 0,
          damage: 45,
          range: 300,
          fireRate: 2.0,
          fireCooldown: 0,
          tier: 3,
          homeX: enemyX,
          homeY: enemyY,
          stolenCargo: {},
        },
      ];

      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
        if (player.stats.deaths > 0) break;
      }

      expect(player.stats.deaths).toBe(1);
      for (const resId of RESOURCE_LIST) {
        expect(player.cargo[resId]).toBe(0);
      }
      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(player.lastDeathLostCargo).toEqual(expectedLostCargo);
      expect(player.credits).toBe(777);

      expect(player.loadout.weapon.map((p) => p?.id ?? null)).toEqual(equippedBefore.weapon);
      expect(player.loadout.storage.map((p) => p?.id ?? null)).toEqual(equippedBefore.storage);
      expect(player.loadout.thruster.map((p) => p?.id ?? null)).toEqual(equippedBefore.thruster);
      expect(player.loadout.hull.map((p) => p?.id ?? null)).toEqual(equippedBefore.hull);
      expect(player.loadout.utility.map((p) => p?.id ?? null)).toEqual(equippedBefore.utility);

      const stats = computeShipStats(player, state.unlockedTechs);
      expect(player.alive).toBe(true);
      expect(player.hp).toBe(stats.maxHp);
      expect(player.shield).toBe(stats.maxShield);

      const homeworld = state.planets[0];
      expect(Math.hypot(player.x - homeworld.x, player.y - homeworld.y)).toBeLessThanOrEqual(
        homeworld.orbitRadius + 5,
      );
    });
  });

  describe('Multiplayer readiness', () => {
    it('adds a second player cleanly and moves each player independently via set_input playerId', () => {
      const state = createInitialGameState('solstice', 1111);
      const engine = new GameEngine(state);
      state.enemies = [];

      const p1 = state.players[state.localPlayerId];
      const p2 = engine.addRemotePlayer('p2', 'Nova-2', 'vesper');

      expect(Object.keys(state.players)).toHaveLength(2);
      expect(state.players['p2']).toBe(p2);
      expect(p2.callsign).toBe('Nova-2');
      expect(p2.faction).toBe('vesper');

      const p1Start = { x: p1.x, y: p1.y };
      const p2Start = { x: p2.x, y: p2.y };

      engine.dispatch({
        type: 'set_input',
        playerId: p1.id,
        input: { moveX: 1, moveY: 0, boost: false, focusEnemyId: null },
      });
      engine.dispatch({
        type: 'set_input',
        playerId: 'p2',
        input: { moveX: 0, moveY: -1, boost: false, focusEnemyId: null },
      });

      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
      }

      expect(p1.x).toBeGreaterThan(p1Start.x + 20);
      expect(Math.abs(p1.y - p1Start.y)).toBeLessThan(0.001);

      expect(p2.y).toBeLessThan(p2Start.y - 20);
      expect(Math.abs(p2.x - p2Start.x)).toBeLessThan(0.001);
    });
  });
});
