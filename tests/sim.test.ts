import { describe, expect, it } from 'vitest';
import {
  FACTIONS,
  PLANET_COUNT,
  RESOURCE_LIST,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import type { ColonyFocus, FactionId, ShipPart } from '../src/core/types';
import { getColonizeCost, getProbeCost } from '../src/sim/colonies';
import { getResourcePrice } from '../src/sim/economy';
import { createEnemyShip } from '../src/sim/enemyFactory';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import {
  computeShipStats,
  generateShipPart,
  getCargoUsed,
} from '../src/sim/lootGen';

const V2_FOCUSES: ColonyFocus[] = [
  'extraction',
  'refining',
  'science',
  'manufacturing',
];

describe('SUNDRIFT V2 Core Simulation', () => {
  describe('Galaxy generation', () => {
    it('creates 18 planets across rings 1-4 with V2 focuses, 3 stations, and ambient ships with dispositions and shields', () => {
      const state = createInitialGameState('solstice', 101);

      expect(state.planets).toHaveLength(PLANET_COUNT);
      expect(PLANET_COUNT).toBe(18);

      const ringCounts = new Map<number, number>();
      for (const planet of state.planets) {
        expect(planet.ring).toBeGreaterThanOrEqual(1);
        expect(planet.ring).toBeLessThanOrEqual(4);
        expect(V2_FOCUSES).toContain(planet.focus);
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

      // Initial ambient friendly, neutral, and hostile ships with disposition & shields
      const friendlyShips = state.enemies.filter((e) => e.disposition === 'friendly');
      const neutralShips = state.enemies.filter((e) => e.disposition === 'neutral');
      const hostileShips = state.enemies.filter((e) => e.disposition === 'hostile');

      expect(friendlyShips.length).toBeGreaterThan(0);
      expect(neutralShips.length).toBeGreaterThan(0);
      expect(hostileShips.length).toBeGreaterThan(0);

      for (const ship of [...friendlyShips, ...neutralShips]) {
        expect(ship.provoked).toBe(false);
        expect(ship.maxShield).toBeGreaterThan(0);
        expect(ship.shield).toBe(ship.maxShield);
      }

      const shieldedHostiles = hostileShips.filter((e) => e.maxShield > 0);
      expect(shieldedHostiles.length).toBeGreaterThan(0);
      for (const ship of shieldedHostiles) {
        expect(ship.shield).toBe(ship.maxShield);
      }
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

  describe('Three Factions, Paid Probes & Economy', () => {
    it('requires paid probes for all 3 factions (Solstice discounted, never 0) and deducts credits on launch_probe', () => {
      const factions: FactionId[] = ['solstice', 'meridian', 'vesper'];
      for (const faction of factions) {
        const cost = getProbeCost(faction);
        expect(cost).toBeGreaterThan(0);

        const state = createInitialGameState(faction, 303);
        const engine = new GameEngine(state);
        const player = state.players[state.localPlayerId];
        const target = state.planets.find((p) => p.owner === 'neutral' && !p.probed)!;

        const startCredits = player.credits;
        engine.dispatch({
          type: 'launch_probe',
          playerId: player.id,
          planetId: target.id,
        });

        expect(state.probes).toHaveLength(1);
        expect(player.credits).toBe(startCredits - cost);

        // Rejects probe launch when credits are insufficient
        const nextTarget = state.planets.find(
          (p) => p.owner === 'neutral' && !p.probed && p.id !== target.id,
        )!;
        player.credits = cost - 1;
        engine.dispatch({
          type: 'launch_probe',
          playerId: player.id,
          planetId: nextTarget.id,
        });
        expect(state.probes).toHaveLength(1);
        expect(player.credits).toBe(cost - 1);
      }

      expect(getProbeCost('solstice')).toBeLessThan(getProbeCost('vesper'));
      expect(getProbeCost('vesper')).toBeLessThan(getProbeCost('meridian'));
    });

    it('gives Solstice Accord -35% colonize cost compared to Iron Meridian', () => {
      const solsticeState = createInitialGameState('solstice', 304);
      const meridianState = createInitialGameState('meridian', 304);

      const sPlanet = solsticeState.planets.find((p) => p.owner === 'neutral')!;
      const mPlanet = meridianState.planets.find((p) => p.owner === 'neutral')!;

      const sCost = getColonizeCost(sPlanet, 'solstice');
      const mCost = getColonizeCost(mPlanet, 'meridian');
      expect(FACTIONS.solstice.colonizeCostMult).toBe(0.65);
      expect(sCost.credits).toBe(Math.round(mCost.credits * 0.65));
    });

    it('allows Iron Meridian to Strip-Mine an owned planet for stockpile bursts and mercenary heat, and sets stripMined = true', () => {
      const state = createInitialGameState('meridian', 404);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      // Neutral planets cannot be strip-mined
      const neutralTarget = state.planets.find((p) => p.owner === 'neutral')!;
      neutralTarget.probed = true;
      player.x = neutralTarget.x;
      player.y = neutralTarget.y;
      engine.dispatch({
        type: 'strip_mine',
        playerId: player.id,
        planetId: neutralTarget.id,
      });
      expect(neutralTarget.stripMined).toBe(false);

      // Owned colony can be strip-mined
      const ownedColony = state.planets[0];
      player.x = ownedColony.x + ownedColony.orbitRadius * 0.5;
      player.y = ownedColony.y;

      const creditsBefore = player.credits;
      const stockpileBefore = getCargoUsed(ownedColony.stockpile);
      const heatBefore = player.mercenaryHeat;

      engine.dispatch({
        type: 'strip_mine',
        playerId: player.id,
        planetId: ownedColony.id,
      });

      expect(ownedColony.stripMined).toBe(true);
      expect(player.credits).toBeGreaterThan(creditsBefore + 100);
      expect(getCargoUsed(ownedColony.stockpile)).toBeGreaterThan(stockpileBefore);
      expect(player.mercenaryHeat).toBeGreaterThan(heatBefore);

      // Cannot strip-mine the same planet twice
      const creditsAfterFirst = player.credits;
      engine.dispatch({
        type: 'strip_mine',
        playerId: player.id,
        planetId: ownedColony.id,
      });
      expect(player.credits).toBe(creditsAfterFirst);

      // Solstice Accord cannot strip-mine even an owned colony
      const solsticeState = createInitialGameState('solstice', 404);
      const solsticeEngine = new GameEngine(solsticeState);
      const sPlayer = solsticeState.players[solsticeState.localPlayerId];
      const sOwned = solsticeState.planets[0];
      sPlayer.x = sOwned.x;
      sPlayer.y = sOwned.y;
      solsticeEngine.dispatch({
        type: 'strip_mine',
        playerId: sPlayer.id,
        planetId: sOwned.id,
      });
      expect(sOwned.stripMined).toBe(false);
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

  describe('Colony-Only Extraction, Drive-By Pickup & Mercenary Heat', () => {
    it('does NOT extract resources when orbiting a probed neutral planet', () => {
      const state = createInitialGameState('solstice', 650);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const neutralPlanet = state.planets.find((p) => p.owner === 'neutral')!;
      neutralPlanet.probed = true;
      neutralPlanet.discovered = true;
      neutralPlanet.stockpile.silica = 10;

      player.x = neutralPlanet.x + neutralPlanet.orbitRadius * 0.5;
      player.y = neutralPlanet.y;

      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
      }

      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(player.extractingPlanetId).toBeNull();
      expect(neutralPlanet.stockpile.silica).toBe(10);
      expect(player.mercenaryHeat).toBe(0);
    });

    it('transfers stockpile cargo into player.cargo on drive-by past an owned colony and raises mercenaryHeat to spawn mercenary interceptors', () => {
      const state = createInitialGameState('meridian', 651);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const homeworld = state.planets[0];
      homeworld.stockpile.silica = 10;
      homeworld.stockpile.helium = 5;

      // Fly into owned colony orbit
      player.x = homeworld.x + homeworld.orbitRadius * 0.6;
      player.y = homeworld.y;

      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
      }

      const pickedUp = getCargoUsed(player.cargo);
      expect(pickedUp).toBeGreaterThan(0);
      expect(homeworld.stockpile.silica + homeworld.stockpile.helium).toBeLessThan(15);
      expect(player.mercenaryHeat).toBeGreaterThan(0);

      // Move away from defended homeworld so colony turrets/defense zone don't suppress spawns
      player.x = homeworld.x + 600;
      player.y = homeworld.y;
      player.mercenaryHeat = 0.95;
      player.cargo.alloys = 12;
      state.patrolSpawnCooldown = 9999;

      // Step across enough 8s intervals until mercenary interceptor spawns
      for (let i = 0; i < 1600; i++) {
        if (player.mercenaryHeat < 0.85) {
          player.mercenaryHeat = 0.95;
        }
        engine.step(0.05);
        if (state.enemies.some((e) => e.kind === 'mercenary')) break;
      }

      const merc = state.enemies.find((e) => e.kind === 'mercenary');
      expect(merc).toBeDefined();
      expect(merc?.disposition).toBe('hostile');
      expect(merc?.aiState).toBe('chasing');
      expect(merc?.maxShield).toBeGreaterThan(0);
      expect(player.mercenaryHeat).toBeLessThan(0.95);
    });
  });

  describe('Ship Energy Budget & Loot-style Ship Parts', () => {
    it('assigns energyCost > 0 to all parts, computes usedEnergy & maxEnergy, and rejects overweight parts via equip_part', () => {
      const state = createInitialGameState('solstice', 707);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const rng = new SeededRng(707);

      // Starter parts have energyCost > 0
      for (const slotArr of Object.values(player.loadout)) {
        for (const part of slotArr) {
          if (part) {
            expect(part.energyCost).toBeGreaterThan(0);
          }
        }
      }

      // Generated parts across all slots and tiers have energyCost > 0
      for (const slot of ['weapon', 'storage', 'thruster', 'hull', 'utility'] as const) {
        for (let tier = 1; tier <= 4; tier++) {
          const generated = generateShipPart(rng, `gen_${slot}_${tier}`, tier, 0.2, slot);
          expect(generated.energyCost).toBeGreaterThan(0);
        }
      }

      const baseStats = computeShipStats(player, state.unlockedTechs);
      expect(baseStats.usedEnergy).toBeGreaterThan(0);
      expect(baseStats.maxEnergy).toBeGreaterThanOrEqual(baseStats.usedEnergy);

      // Equip custom parts across all 5 slots (with energyCost > 0 that fits budget)
      const customParts: ShipPart[] = [
        {
          id: 'test_wpn',
          name: 'Heavy Railbeam Mk.3',
          slot: 'weapon',
          rarity: 'rare',
          tier: 3,
          energyCost: 6,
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
          energyCost: 3,
          stats: { cargoCapacity: 28, miningRate: 0.6 },
          value: 320,
        },
        {
          id: 'test_thr',
          name: 'Overclocked Jet Mk.3',
          slot: 'thruster',
          rarity: 'rare',
          tier: 3,
          energyCost: 4,
          stats: { speedBonus: 55, boostBonus: 90, fuelCapacity: 40, fuelRegen: 5 },
          value: 350,
        },
        {
          id: 'test_hull',
          name: 'Aegis Frame Mk.3',
          slot: 'hull',
          rarity: 'rare',
          tier: 3,
          energyCost: 3,
          stats: { maxHp: 95, maxShield: 45, hullRegen: 2.0, maxEnergy: 4 },
          value: 380,
        },
        {
          id: 'test_util',
          name: 'Deep Scanner Mk.3',
          slot: 'utility',
          rarity: 'rare',
          tier: 3,
          energyCost: 4,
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
      expect(updated.usedEnergy).toBe(20);
      expect(updated.maxEnergy).toBe(22);
      expect(updated.usedEnergy).toBeLessThanOrEqual(updated.maxEnergy);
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

      // Attempt to equip an overweight part -> rejected, loadout & inventory unchanged
      const overweightWeapon: ShipPart = {
        id: 'overweight_wpn',
        name: 'Overload Siege Cannon Mk.4',
        slot: 'weapon',
        rarity: 'relic',
        tier: 4,
        energyCost: 99,
        weaponArchetype: 'rail',
        stats: { damage: 200, fireRate: 2.0, range: 700, projectileSpeed: 1200 },
        value: 999,
      };
      player.inventory.push(overweightWeapon);
      const invCountBefore = player.inventory.length;
      const weaponBefore = player.loadout.weapon[0]?.id;

      const events = engine.dispatch({
        type: 'equip_part',
        playerId: player.id,
        partId: overweightWeapon.id,
        slotIndex: 0,
      });

      expect(player.loadout.weapon[0]?.id).toBe(weaponBefore);
      expect(player.inventory).toHaveLength(invCountBefore);
      expect(player.inventory.some((p) => p.id === overweightWeapon.id)).toBe(true);
      expect(events.some((e) => e.kind === 'alert')).toBe(true);
    });

    it('expands weapon slots to 2 and increases maxEnergy when unlocking ship_twin_guns', () => {
      const state = createInitialGameState('meridian', 808);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      player.researchPoints = 100;
      player.credits = 1000;

      const statsBefore = computeShipStats(player, state.unlockedTechs);
      expect(statsBefore.weaponSlots).toBe(1);

      engine.dispatch({
        type: 'unlock_tech',
        playerId: player.id,
        techId: 'ship_twin_guns',
      });

      expect(state.unlockedTechs).toContain('ship_twin_guns');
      expect(player.loadout.weapon).toHaveLength(2);

      const statsAfterUnlock = computeShipStats(player, state.unlockedTechs);
      expect(statsAfterUnlock.weaponSlots).toBe(2);
      expect(statsAfterUnlock.maxEnergy).toBe(statsBefore.maxEnergy + 4);

      const secondWeapon: ShipPart = {
        id: 'extra_wpn_1',
        name: 'Amber Pulse Cannon Mk.2',
        slot: 'weapon',
        rarity: 'rare',
        tier: 2,
        energyCost: 5,
        weaponArchetype: 'pulse',
        stats: { damage: 24, fireRate: 3.1, range: 450, projectileSpeed: 720 },
        value: 280,
      };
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
      expect(stats.usedEnergy).toBeLessThanOrEqual(stats.maxEnergy);
    });
  });

  describe('Friendly/Neutral Ships, Piracy (attack_ship) & Rechargeable Shields', () => {
    it('keeps friendly and neutral ships peaceful until attack_ship provokes them into combat', () => {
      const state = createInitialGameState('solstice', 850);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      state.enemies = [
        createEnemyShip({
          id: 'friendly_1',
          name: 'Accord Hauler',
          kind: 'trader',
          faction: 'solstice',
          disposition: 'friendly',
          provoked: false,
          x: player.x + 110,
          y: player.y,
          angle: Math.PI,
          hp: 90,
          maxShield: 25,
          speed: 0,
          damage: 10,
          range: 320,
          fireRate: 2.0,
          fireCooldown: 0,
          tier: 1,
          homeX: player.x + 110,
          homeY: player.y,
          stolenCargo: { silica: 3 },
        }),
        createEnemyShip({
          id: 'neutral_1',
          name: 'Drift Merchant',
          kind: 'trader',
          faction: 'neutral',
          disposition: 'neutral',
          provoked: false,
          x: player.x - 110,
          y: player.y,
          angle: 0,
          hp: 100,
          maxShield: 30,
          speed: 0,
          damage: 12,
          range: 320,
          fireRate: 2.0,
          fireCooldown: 0,
          tier: 1,
          homeX: player.x - 110,
          homeY: player.y,
          stolenCargo: { alloys: 2 },
        }),
      ];

      const playerHpBefore = player.hp;
      const playerShieldBefore = player.shield;

      // Step 2s: neither unprovoked ship fires, nor does player auto-fire at them
      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
      }

      const friendly = state.enemies.find((e) => e.id === 'friendly_1')!;
      const neutral = state.enemies.find((e) => e.id === 'neutral_1')!;
      expect(friendly.provoked).toBe(false);
      expect(friendly.disposition).toBe('friendly');
      expect(friendly.hp).toBe(90);
      expect(neutral.provoked).toBe(false);
      expect(neutral.disposition).toBe('neutral');
      expect(neutral.hp).toBe(100);
      expect(player.hp).toBe(playerHpBefore);
      expect(player.shield).toBe(playerShieldBefore);

      // Dispatch attack_ship on the neutral merchant
      engine.dispatch({
        type: 'attack_ship',
        playerId: player.id,
        shipId: neutral.id,
      });

      expect(neutral.provoked).toBe(true);
      expect(neutral.disposition).toBe('hostile');
      expect(player.input.focusEnemyId).toBe(neutral.id);

      // Keep neutral merchant close and verify combat erupts on both sides
      neutral.x = player.x - 110;
      neutral.y = player.y;
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(neutral.shield).toBeLessThan(30);
    });

    it('absorbs enemy projectile damage into shield first before HP and recharges shield after shieldCooldown expires', () => {
      const state = createInitialGameState('solstice', 860);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      state.enemies = [
        createEnemyShip({
          id: 'shielded_target',
          name: 'Shielded Raider',
          kind: 'patrol',
          faction: 'meridian',
          disposition: 'hostile',
          provoked: true,
          x: player.x + 120,
          y: player.y,
          angle: Math.PI,
          hp: 150,
          maxShield: 40,
          speed: 0,
          damage: 0,
          range: 300,
          fireRate: 0.5,
          fireCooldown: 99,
          tier: 2,
          homeX: player.x + 120,
          homeY: player.y,
          stolenCargo: {},
        }),
      ];

      const enemy = state.enemies[0];
      // Step until first hit lands on shield
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
        if (enemy.shield < 40) break;
      }

      // First hit (~14 dmg) absorbed fully by 40 shield -> HP untouched
      expect(enemy.shield).toBeLessThan(40);
      expect(enemy.shield).toBeGreaterThan(0);
      expect(enemy.hp).toBe(150);
      expect(enemy.shieldCooldown).toBeGreaterThan(0);

      // Keep firing until shield breaks and spills into HP
      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
        if (enemy.hp < 150) break;
      }
      expect(enemy.shield).toBe(0);
      expect(enemy.hp).toBeLessThan(150);

      // Pause player fire & wait past 4.5s shieldCooldown for recharge
      player.weaponCooldowns = [999];
      state.projectiles = [];
      for (let i = 0; i < 120; i++) {
        engine.step(0.05); // 6.0s total
      }

      expect(enemy.shieldCooldown).toBe(0);
      expect(enemy.shield).toBeGreaterThan(0);
      expect(enemy.shield).toBeLessThanOrEqual(enemy.maxShield);
    });
  });

  describe('Combat & Death Penalty', () => {
    it('awards loot/credits and increments enemiesDestroyed when destroying an enemy', () => {
      const state = createInitialGameState('vesper', 909);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      // Isolate a single low-HP unshielded bandit within range
      state.enemies = [
        {
          ...createEnemyShip({
            id: 'enemy_target',
            name: 'Test Skiff',
            kind: 'bandit',
            faction: 'bandit',
            disposition: 'hostile',
            provoked: false,
            x: player.x + 120,
            y: player.y,
            angle: Math.PI,
            hp: 10,
            maxShield: 0,
            speed: 0,
            damage: 0,
            range: 200,
            fireRate: 0.5,
            fireCooldown: 99,
            tier: 1,
            homeX: player.x + 120,
            homeY: player.y,
            stolenCargo: {},
          }),
          maxHp: 60,
        },
      ];

      const creditsBefore = player.credits;
      const destroyedBefore = player.stats.enemiesDestroyed;

      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
        if (player.stats.enemiesDestroyed > destroyedBefore) break;
      }

      expect(player.stats.enemiesDestroyed).toBe(destroyedBefore + 1);
      expect(state.enemies.find((e) => e.id === 'enemy_target')).toBeUndefined();
      expect(state.lootDrops.length).toBeGreaterThan(0);

      const drop = state.lootDrops[0];
      player.x = drop.x;
      player.y = drop.y;
      engine.step(0.05);

      expect(player.credits).toBeGreaterThan(creditsBefore);
    });

    it('wipes 100% of cargo & upgraded equipment, despawns chasing/nearby hostiles, keeps credits & colonies, and clears modal via dismiss_death', () => {
      const state = createInitialGameState('solstice', 1010);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      const enemyX = 2400;
      const enemyY = 0;
      player.x = enemyX - 60;
      player.y = enemyY;
      player.shield = 0;
      player.hp = 5;
      player.credits = 777;
      player.mercenaryHeat = 0.7;
      player.cargo.silica = 7;
      player.cargo.alloys = 4;
      player.cargo.contraband = 2;

      const upgradedWeapon: ShipPart = {
        id: 'upgraded_rail_mk3',
        name: 'Amber Railbeam Mk.3',
        slot: 'weapon',
        rarity: 'rare',
        tier: 3,
        energyCost: 6,
        weaponArchetype: 'rail',
        stats: { damage: 52, fireRate: 1.4, range: 580, projectileSpeed: 980 },
        value: 390,
      };
      const unequippedPart: ShipPart = {
        id: 'spare_hull_mk2',
        name: 'Composite Bulkhead Mk.2',
        slot: 'hull',
        rarity: 'uncommon',
        tier: 2,
        energyCost: 4,
        stats: { maxHp: 55, maxShield: 24 },
        value: 210,
      };
      player.loadout.weapon[0] = upgradedWeapon;
      player.inventory.push(unequippedPart);

      const expectedLostCargo = { ...player.cargo };
      const ownedColonyIdsBefore = state.planets
        .filter((p) => p.owner === player.faction)
        .map((p) => p.id);

      player.weaponCooldowns = [99];
      state.enemies = [
        createEnemyShip({
          id: 'enemy_killer',
          name: 'Apex Raider',
          kind: 'bandit',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: true,
          x: enemyX,
          y: enemyY,
          angle: Math.PI,
          hp: 500,
          maxShield: 40,
          speed: 0,
          damage: 45,
          range: 300,
          fireRate: 2.0,
          fireCooldown: 0,
          tier: 3,
          homeX: enemyX,
          homeY: enemyY,
          stolenCargo: {},
        }),
        createEnemyShip({
          id: 'enemy_chaser',
          name: 'Pursuing Interceptor',
          kind: 'bandit',
          faction: 'bandit',
          disposition: 'hostile',
          provoked: false,
          aiState: 'chasing',
          x: enemyX + 180,
          y: enemyY + 40,
          angle: Math.PI,
          hp: 120,
          maxShield: 20,
          speed: 150,
          damage: 12,
          range: 300,
          fireRate: 1.5,
          fireCooldown: 99,
          tier: 2,
          homeX: enemyX + 180,
          homeY: enemyY + 40,
          stolenCargo: {},
        }),
      ];

      state.projectiles.push({
        id: 'hostile_proj_extra',
        ownerId: 'enemy_chaser',
        fromPlayer: false,
        faction: 'bandit',
        archetype: 'pulse',
        x: enemyX + 100,
        y: enemyY,
        vx: -200,
        vy: 0,
        damage: 10,
        ttl: 5,
      });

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
      expect(player.mercenaryHeat).toBe(0);
      expect(player.credits).toBe(777);

      // Upgraded equipment & inventory wiped to starter loadout
      expect(player.inventory).toEqual([]);
      expect(player.loadout.weapon[0]?.id.startsWith('starter_')).toBe(true);
      expect(player.lastDeathLostEquipment.map((p) => p.id)).toEqual(
        expect.arrayContaining([upgradedWeapon.id, unequippedPart.id]),
      );
      expect(player.deathModalPending).toBe(true);

      // Chasing/nearby hostile enemies & hostile projectiles cleared
      expect(state.enemies.find((e) => e.id === 'enemy_killer')).toBeUndefined();
      expect(state.enemies.find((e) => e.id === 'enemy_chaser')).toBeUndefined();
      expect(state.projectiles.filter((p) => !p.fromPlayer)).toHaveLength(0);

      // Colonies remain intact
      expect(
        state.planets.filter((p) => p.owner === player.faction).map((p) => p.id),
      ).toEqual(ownedColonyIdsBefore);

      const stats = computeShipStats(player, state.unlockedTechs);
      expect(player.alive).toBe(true);
      expect(player.hp).toBe(stats.maxHp);
      expect(player.shield).toBe(stats.maxShield);

      const homeworld = state.planets[0];
      expect(Math.hypot(player.x - homeworld.x, player.y - homeworld.y)).toBeLessThanOrEqual(
        homeworld.orbitRadius + 5,
      );

      // Dispatch dismiss_death clears modal state
      engine.dispatch({
        type: 'dismiss_death',
        playerId: player.id,
      });
      expect(player.lastDeathLostCargo).toBeNull();
      expect(player.lastDeathLostEquipment).toEqual([]);
      expect(player.deathModalPending).toBe(false);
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
