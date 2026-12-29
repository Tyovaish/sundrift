import { describe, expect, it } from 'vitest';
import {
  COLONY_STORAGE_CAP,
  FACTION_ICON_PRESETS,
  PLANET_COUNT,
  QUANTUM_RELIC_RP_VALUE,
  RAW_RESOURCES,
  addCargo,
  cloneCargo,
  createPlayerFaction,
  getResourceCount,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import type { ColonyFocus, FactionIconId, ShipPart } from '../src/core/types';
import {
  getColonyStorageCap,
  getColonyUpkeepCost,
  getProbeCost,
  getRefiningMaxQuality,
} from '../src/sim/colonies';
import {
  canBuyResourceAtPlanet,
  getResourcePrice,
  getStationCargoPreview,
} from '../src/sim/economy';
import { createEnemyShip } from '../src/sim/enemyFactory';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import {
  computeShipStats,
  generateShipPart,
  getCargoUsed,
} from '../src/sim/lootGen';

const V4_FOCUSES: ColonyFocus[] = [
  'harvesting',
  'refining',
  'science',
  'manufacturing',
];

function makeTestFaction(icon: FactionIconId = 'sunburst', name = 'Dawn Collective') {
  return createPlayerFaction(name, icon);
}

describe('SUNDRIFT V4 Core Simulation', () => {
  describe('Custom Faction Creation & Galaxy Generation', () => {
    it('supports all 4 custom faction icon presets and generates 18 planets with zero AI rival factions', () => {
      const presetIds: FactionIconId[] = ['sunburst', 'compass', 'anvil', 'phoenix'];
      expect(Object.keys(FACTION_ICON_PRESETS)).toEqual(presetIds);

      for (const icon of presetIds) {
        const faction = makeTestFaction(icon, `House ${icon}`);
        const state = createInitialGameState(faction, 101);
        expect(state.playerFaction.iconId).toBe(icon);
        expect(state.playerFaction.name).toBe(`House ${icon}`);
        expect(state.players[state.localPlayerId].faction).toBe('player');
      }

      const state = createInitialGameState(makeTestFaction('phoenix', 'Aurelia'), 101);
      expect(state.planets).toHaveLength(PLANET_COUNT);
      expect(PLANET_COUNT).toBe(18);

      const ringCounts = new Map<number, number>();
      for (const planet of state.planets) {
        expect(planet.ring).toBeGreaterThanOrEqual(1);
        expect(planet.ring).toBeLessThanOrEqual(4);
        expect(V4_FOCUSES).toContain(planet.focus);
        expect(['player', 'neutral', 'bandit']).toContain(planet.owner);
        expect(planet.deposits).toBeDefined();
        expect(RAW_RESOURCES.some((r) => (planet.deposits[r]?.probability ?? 0) > 0)).toBe(true);
        ringCounts.set(planet.ring, (ringCounts.get(planet.ring) ?? 0) + 1);
      }
      expect(ringCounts.get(1)).toBe(4);
      expect(ringCounts.get(2)).toBe(5);
      expect(ringCounts.get(3)).toBe(5);
      expect(ringCounts.get(4)).toBe(4);

      // Outer rings contain a mix of Neutral worlds and Bandit Raider Holdouts
      const outerPlanets = state.planets.filter((p) => p.ring >= 2);
      expect(outerPlanets.some((p) => p.owner === 'neutral')).toBe(true);
      expect(outerPlanets.some((p) => p.owner === 'bandit')).toBe(true);

      expect(state.stations).toHaveLength(3);
      expect(state.stations.filter((s) => s.isBlackMarket)).toHaveLength(1);

      // No overlapping planet positions
      for (let i = 0; i < state.planets.length; i++) {
        for (let j = i + 1; j < state.planets.length; j++) {
          const a = state.planets[i];
          const b = state.planets[j];
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.radius + b.radius + 40);
        }
      }

      // Homeworld owned by player, discovered, probed, with relay & harvest resource
      const homeworld = state.planets[0];
      expect(homeworld.owner).toBe('player');
      expect(homeworld.discovered).toBe(true);
      expect(homeworld.probed).toBe(true);
      expect(homeworld.hasRelay).toBe(true);
      expect(homeworld.focus).toBe('harvesting');
      expect(homeworld.harvestResource).not.toBeNull();

      // Every planet has a 3-step quest chain (18 * 3 = 54 quests)
      expect(state.quests.length).toBe(PLANET_COUNT * 3);
    });
  });

  describe('Expanding Fog of War', () => {
    it('adds fog reveal points and marks nearby planets as discovered when player moves into an unexplored region', () => {
      const state = createInitialGameState(makeTestFaction(), 202);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const target = state.planets.find((p) => !p.discovered && p.ring >= 2)!;
      expect(target).toBeDefined();
      const initialFogCount = state.fogRevealPoints.length;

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

  describe('Paid Probes, Buy-Only Planets, Quality Pricing & Sell-Only Trade Stations', () => {
    it('charges probe cost and rejects probe launch when credits are insufficient', () => {
      const cost = getProbeCost();
      expect(cost).toBeGreaterThan(0);

      const state = createInitialGameState(makeTestFaction(), 303);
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
    });

    it('enforces buy-only planet trades based on colony focus and sell-only Trade Space Stations with quality-scaled prices & Relic-to-RP exchange', () => {
      const state = createInitialGameState(makeTestFaction(), 606);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const homeworld = state.planets[0];
      const station = state.stations.find((s) => !s.isBlackMarket)!;

      // Orbit homeworld (harvesting focus)
      player.x = homeworld.x;
      player.y = homeworld.y;
      player.credits = 5000;

      const homeworldPurity = homeworld.deposits.silica?.purity ?? 'low';
      expect(canBuyResourceAtPlanet(homeworld, 'silica', homeworldPurity)).toBe(true);
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'low')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'relics')).toBe(false);

      // Buying silica at a harvesting planet works at the planet's designated purity
      const buyPrice = getResourcePrice(state, homeworld.id, 'silica', 'buy', player, homeworldPurity);
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'silica',
        quality: homeworldPurity,
        amount: 5,
        action: 'buy',
      });
      expect(getResourceCount(player.cargo, 'silica', homeworldPurity)).toBe(5);
      expect(player.credits).toBe(5000 - buyPrice * 5);

      // Selling at a planet is REJECTED (only Trade Space Stations accept sales)
      const creditsBeforeBlockedSell = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'silica',
        quality: homeworldPurity,
        amount: 5,
        action: 'sell',
      });
      expect(getResourceCount(player.cargo, 'silica', homeworldPurity)).toBe(5);
      expect(player.credits).toBe(creditsBeforeBlockedSell);

      // Switch to refining (Lv 1) -> low alloys allowed, normal alloys blocked by Lv 1 cap, raw silica blocked
      homeworld.focus = 'refining';
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'low')).toBe(true);
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'normal')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'silica', homeworldPurity)).toBe(false);

      // Switch to science -> Quantum Relics buyable
      homeworld.focus = 'science';
      expect(canBuyResourceAtPlanet(homeworld, 'relics')).toBe(true);

      // Move to Trade Space Station
      player.x = station.x;
      player.y = station.y;

      // Verify quality sell pricing: low < normal < high
      const lowSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'low');
      const normSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'normal');
      const highSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'high');
      expect(lowSell).toBeLessThan(normSell);
      expect(normSell).toBeLessThan(highSell);

      // Add high-quality silica & Quantum Relics, check quick station cargo preview
      const boughtSellUnit = getResourcePrice(state, station.id, 'silica', 'sell', player, homeworldPurity);
      addCargo(player.cargo, 'silica', 2, 'high');
      addCargo(player.cargo, 'relics', 2);
      const preview = getStationCargoPreview(state, station, player);
      expect(preview.totalSellValue).toBe(boughtSellUnit * 5 + highSell * 2);
      expect(preview.relicsHeld).toBe(2);
      expect(preview.relicRpValue).toBe(2 * QUANTUM_RELIC_RP_VALUE);

      // Sell All sells standard cargo and preserves Quantum Relics
      const creditsBeforeSellAll = player.credits;
      engine.dispatch({
        type: 'sell_all_cargo',
        playerId: player.id,
        locationId: station.id,
      });
      expect(player.credits).toBe(creditsBeforeSellAll + boughtSellUnit * 5 + highSell * 2);
      expect(getResourceCount(player.cargo, 'silica')).toBe(0);
      expect(player.cargo.relics).toBe(2);

      // Exchange Quantum Relics for Research Points at Trade Station
      const rpBefore = player.researchPoints;
      engine.dispatch({
        type: 'exchange_relics_for_rp',
        playerId: player.id,
        locationId: station.id,
        amount: 2,
      });
      expect(player.cargo.relics).toBe(0);
      expect(player.researchPoints).toBe(rpBefore + 2 * QUANTUM_RELIC_RP_VALUE);
    });
  });

  describe('Manual Colony Extraction, Storage Caps & Upkeep Default/Debt', () => {
    it('does NOT auto-extract cargo when flying past an owned colony and requires explicit extract_colony_cargo', () => {
      const state = createInitialGameState(makeTestFaction(), 651);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const homeworld = state.planets[0];
      homeworld.defenseLevel = 0; // undefended colony builds mercenary heat on manual extraction
      addCargo(homeworld.stockpile, 'silica', 10, 'high');
      homeworld.productionTimer = 0;

      // Fly into owned colony orbit and wait 2.5s -> ZERO auto extraction
      player.x = homeworld.x + homeworld.orbitRadius * 0.6;
      player.y = homeworld.y;
      for (let i = 0; i < 50; i++) {
        engine.step(0.05);
      }

      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(getResourceCount(homeworld.stockpile, 'silica', 'high')).toBeGreaterThanOrEqual(10);

      // Press Extract Resources -> moves cargo to player hold preserving quality & raises mercenaryHeat
      engine.dispatch({
        type: 'extract_colony_cargo',
        playerId: player.id,
        planetId: homeworld.id,
      });

      expect(getResourceCount(player.cargo, 'silica', 'high')).toBeGreaterThanOrEqual(10);
      expect(getCargoUsed(homeworld.stockpile)).toBe(0);
      expect(player.mercenaryHeat).toBeGreaterThan(0);
    });

    it('halts colony production when storage cap is reached and expands cap with colony level', () => {
      const state = createInitialGameState(makeTestFaction(), 652);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      player.credits = 5000;

      const homeworld = state.planets[0];
      homeworld.focus = 'harvesting';
      homeworld.harvestResource = 'silica';
      homeworld.deposits.silica = { probability: 1, purity: 'normal' };

      const capLv1 = getColonyStorageCap(state, homeworld);
      expect(capLv1).toBe(COLONY_STORAGE_CAP[1]);

      // Fill to cap - 1, tick once -> stops at exact cap
      homeworld.stockpile = cloneCargo(player.cargo);
      addCargo(homeworld.stockpile, 'silica', capLv1 - 1, 'normal');
      homeworld.productionTimer = 3.9;
      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
      }
      expect(getCargoUsed(homeworld.stockpile)).toBe(capLv1);

      // Upgrade to Lv 2 (needs relics & credits) -> storage cap expands & production resumes
      addCargo(player.cargo, 'relics', 5);
      addCargo(player.cargo, 'alloys', 20, 'normal');
      engine.dispatch({
        type: 'upgrade_colony',
        playerId: player.id,
        planetId: homeworld.id,
      });
      expect(homeworld.colonyTier).toBe(2);
      expect(getColonyStorageCap(state, homeworld)).toBe(COLONY_STORAGE_CAP[2]);
      expect(COLONY_STORAGE_CAP[2]).toBeGreaterThan(COLONY_STORAGE_CAP[1]);

      homeworld.productionTimer = 3.9;
      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
      }
      expect(getCargoUsed(homeworld.stockpile)).toBeGreaterThan(capLv1);
    });

    it('collects continuous colony upkeep, turns colony neutral with frozen assets and debt on default, and restarts when debt is paid', () => {
      const state = createInitialGameState(makeTestFaction(), 653);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const colony = state.planets[0];
      colony.colonyTier = 2;
      colony.focus = 'harvesting';
      colony.harvestResource = 'silica';
      colony.deposits.silica = { probability: 1, purity: 'high' };
      addCargo(colony.stockpile, 'silica', 6, 'high');

      const upkeep = getColonyUpkeepCost(colony);
      expect(upkeep).toBeGreaterThan(0);

      // 1. Paying upkeep deducts credits and keeps colony active
      player.credits = upkeep + 50;
      colony.upkeepTimer = 19.95;
      engine.step(0.1);
      expect(colony.owner).toBe('player');
      expect(colony.debt).toBe(0);
      expect(player.credits).toBe(50);

      // 2. Failing to pay upkeep defaults colony to neutral with accrued debt and frozen upgrades/cargo
      player.credits = 5;
      colony.upkeepTimer = 19.95;
      engine.step(0.1);
      expect(colony.owner).toBe('neutral');
      expect(colony.debt).toBeGreaterThanOrEqual(upkeep);
      expect(colony.colonyTier).toBe(2);
      expect(colony.focus).toBe('harvesting');
      expect(getResourceCount(colony.stockpile, 'silica', 'high')).toBeGreaterThanOrEqual(6);

      // Production stops while defaulted
      const storedWhileDefaulted = getCargoUsed(colony.stockpile);
      colony.productionTimer = 3.95;
      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
      }
      expect(getCargoUsed(colony.stockpile)).toBe(storedWhileDefaulted);

      // 3. Paying debt restores ownership and restarts production
      const debtAmount = colony.debt;
      player.credits = debtAmount + 200;
      engine.dispatch({
        type: 'pay_colony_debt',
        playerId: player.id,
        planetId: colony.id,
      });
      expect(colony.owner).toBe('player');
      expect(colony.debt).toBe(0);
      expect(player.credits).toBe(200);

      colony.productionTimer = 3.95;
      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
      }
      expect(getCargoUsed(colony.stockpile)).toBeGreaterThan(storedWhileDefaulted);
    });
  });

  describe('Refining Quality Cap & Manufacturing Loot Boxes / Equipment Upgrades', () => {
    it('caps Refining output quality by colony level (Lv1=low, Lv2=normal, Lv3=high)', () => {
      const state = createInitialGameState(makeTestFaction(), 654);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      player.credits = 5000;

      const colony = state.planets[0];
      colony.focus = 'refining';

      // Feed high-purity raw ore into Lv 1 Refining -> output capped at 'low'
      colony.colonyTier = 1;
      expect(getRefiningMaxQuality(colony)).toBe('low');
      colony.stockpile = cloneCargo(player.cargo);
      addCargo(colony.stockpile, 'silica', 6, 'high');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'low')).toBeGreaterThan(0);
      expect(getResourceCount(colony.stockpile, 'alloys', 'normal')).toBe(0);
      expect(getResourceCount(colony.stockpile, 'alloys', 'high')).toBe(0);

      // Lv 2 Refining with high-purity ore -> output capped at 'normal'
      colony.colonyTier = 2;
      expect(getRefiningMaxQuality(colony)).toBe('normal');
      colony.stockpile = cloneCargo(player.cargo);
      addCargo(colony.stockpile, 'silica', 6, 'high');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'normal')).toBeGreaterThan(0);
      expect(getResourceCount(colony.stockpile, 'alloys', 'high')).toBe(0);

      // Lv 3 Refining with high-purity ore -> outputs 'high'
      colony.colonyTier = 3;
      expect(getRefiningMaxQuality(colony)).toBe('high');
      colony.stockpile = cloneCargo(player.cargo);
      addCargo(colony.stockpile, 'silica', 6, 'high');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'high')).toBeGreaterThan(0);
    });

    it('holds deposited resources in Manufacturing vault, crafts quality-rated loot boxes with optional Quantum Relics, and upgrades equipment', () => {
      const state = createInitialGameState(makeTestFaction(), 655);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const mfg = state.planets[0];
      mfg.focus = 'manufacturing';
      mfg.colonyTier = 2;
      player.x = mfg.x;
      player.y = mfg.y;
      player.credits = 5000;

      // Deposit resources from ship into Manufacturing vault
      addCargo(player.cargo, 'silica', 10, 'high');
      addCargo(player.cargo, 'alloys', 10, 'high');
      addCargo(player.cargo, 'relics', 5);
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: mfg.id,
        resourceId: 'silica',
        quality: 'high',
        amount: 10,
      });
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: mfg.id,
        resourceId: 'alloys',
        quality: 'high',
        amount: 10,
      });
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: mfg.id,
        resourceId: 'relics',
        amount: 5,
      });
      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(getResourceCount(mfg.stockpile, 'silica', 'high')).toBeGreaterThanOrEqual(10);
      expect(getResourceCount(mfg.stockpile, 'alloys', 'high')).toBeGreaterThanOrEqual(10);
      expect(mfg.stockpile.relics).toBe(5);

      // Craft a High-grade Equipment Loot Box using Quantum Relics for relic chance
      const invBefore = player.inventory.length;
      const relicsBeforeBox = mfg.stockpile.relics;
      engine.dispatch({
        type: 'craft_equipment_box',
        playerId: player.id,
        planetId: mfg.id,
        quality: 'high',
        useQuantumRelic: true,
      });
      expect(player.inventory.length).toBe(invBefore + 1);
      expect(mfg.stockpile.relics).toBeLessThan(relicsBeforeBox);
      const crafted = player.inventory[player.inventory.length - 1];
      expect(['rare', 'relic']).toContain(crafted.rarity);

      // Upgrade player's equipped weapon using Alloys + Quantum Relics without raising energyCost
      const starterWeapon = player.loadout.weapon[0]!;
      const prevTier = starterWeapon.tier;
      const prevDmg = starterWeapon.stats.damage ?? 0;
      const prevEnergy = starterWeapon.energyCost;

      addCargo(mfg.stockpile, 'alloys', 10, 'normal');
      addCargo(mfg.stockpile, 'relics', 3);
      engine.dispatch({
        type: 'upgrade_equipment',
        playerId: player.id,
        planetId: mfg.id,
        partId: starterWeapon.id,
      });

      expect(starterWeapon.tier).toBe(prevTier + 1);
      expect(starterWeapon.stats.damage ?? 0).toBeGreaterThan(prevDmg);
      expect(starterWeapon.energyCost).toBe(prevEnergy);
    });
  });

  describe('Ship Energy Budget & Loot-style Ship Parts', () => {
    it('assigns energyCost > 0 to all parts, computes usedEnergy & maxEnergy, and rejects overweight parts via equip_part', () => {
      const state = createInitialGameState(makeTestFaction(), 707);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const rng = new SeededRng(707);

      for (const slotArr of Object.values(player.loadout)) {
        for (const part of slotArr) {
          if (part) expect(part.energyCost).toBeGreaterThan(0);
        }
      }

      for (const slot of ['weapon', 'storage', 'thruster', 'hull', 'utility'] as const) {
        for (let tier = 1; tier <= 4; tier++) {
          const generated = generateShipPart(rng, `gen_${slot}_${tier}`, tier, 0.2, slot);
          expect(generated.energyCost).toBeGreaterThan(0);
        }
      }

      const baseStats = computeShipStats(player, state.unlockedTechs);
      expect(baseStats.usedEnergy).toBeGreaterThan(0);
      expect(baseStats.maxEnergy).toBeGreaterThanOrEqual(baseStats.usedEnergy);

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
        engine.dispatch({ type: 'equip_part', playerId: player.id, partId: part.id });
      }

      const updated = computeShipStats(player, state.unlockedTechs);
      expect(updated.weapons[0].id).toBe('test_wpn');
      expect(updated.usedEnergy).toBe(20);
      expect(updated.maxEnergy).toBe(22);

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
      expect(events.some((e) => e.kind === 'alert')).toBe(true);
    });

    it('expands weapon slots to 2 and increases maxEnergy when unlocking ship_twin_guns', () => {
      const state = createInitialGameState(makeTestFaction('anvil', 'Iron Guild'), 808);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      player.researchPoints = 100;
      player.credits = 1000;

      const statsBefore = computeShipStats(player, state.unlockedTechs);
      expect(statsBefore.weaponSlots).toBe(1);

      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'ship_twin_guns' });

      expect(state.unlockedTechs).toContain('ship_twin_guns');
      expect(player.loadout.weapon).toHaveLength(2);
      const statsAfterUnlock = computeShipStats(player, state.unlockedTechs);
      expect(statsAfterUnlock.weaponSlots).toBe(2);
      expect(statsAfterUnlock.maxEnergy).toBe(statsBefore.maxEnergy + 4);
    });
  });

  describe('Friendly/Neutral Ships, Piracy (attack_ship) & Rechargeable Shields', () => {
    it('keeps friendly and neutral ships peaceful until attack_ship provokes them into combat', () => {
      const state = createInitialGameState(makeTestFaction(), 850);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      state.enemies = [
        createEnemyShip({
          id: 'friendly_1',
          name: 'Frontier Hauler',
          kind: 'trader',
          faction: 'player',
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
          stolenCargo: [{ id: 'silica', quality: 'normal', amount: 3 }],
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
          stolenCargo: [{ id: 'alloys', quality: 'normal', amount: 2 }],
        }),
      ];

      const playerHpBefore = player.hp;
      const playerShieldBefore = player.shield;

      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
      }

      const friendly = state.enemies.find((e) => e.id === 'friendly_1')!;
      const neutral = state.enemies.find((e) => e.id === 'neutral_1')!;
      expect(friendly.provoked).toBe(false);
      expect(neutral.provoked).toBe(false);
      expect(player.hp).toBe(playerHpBefore);
      expect(player.shield).toBe(playerShieldBefore);

      engine.dispatch({ type: 'attack_ship', playerId: player.id, shipId: neutral.id });
      expect(neutral.provoked).toBe(true);
      expect(neutral.disposition).toBe('hostile');

      neutral.x = player.x - 110;
      neutral.y = player.y;
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(neutral.shield).toBeLessThan(30);
    });

    it('absorbs enemy projectile damage into shield first before HP and recharges shield after shieldCooldown expires', () => {
      const state = createInitialGameState(makeTestFaction(), 860);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

      state.enemies = [
        createEnemyShip({
          id: 'shielded_target',
          name: 'Shielded Raider',
          kind: 'patrol',
          faction: 'bandit',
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
          stolenCargo: [],
        }),
      ];

      const enemy = state.enemies[0];
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
        if (enemy.shield < 40) break;
      }

      expect(enemy.shield).toBeLessThan(40);
      expect(enemy.shield).toBeGreaterThan(0);
      expect(enemy.hp).toBe(150);

      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
        if (enemy.hp < 150) break;
      }
      expect(enemy.shield).toBe(0);
      expect(enemy.hp).toBeLessThan(150);

      player.weaponCooldowns = [999];
      state.projectiles = [];
      for (let i = 0; i < 120; i++) {
        engine.step(0.05);
      }

      expect(enemy.shieldCooldown).toBe(0);
      expect(enemy.shield).toBeGreaterThan(0);
    });
  });

  describe('Combat & Death Penalty', () => {
    it('awards loot/credits and increments enemiesDestroyed when destroying an enemy', () => {
      const state = createInitialGameState(makeTestFaction(), 909);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];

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
            stolenCargo: [],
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
      const state = createInitialGameState(makeTestFaction(), 1010);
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
      addCargo(player.cargo, 'silica', 7, 'high');
      addCargo(player.cargo, 'alloys', 4, 'normal');
      addCargo(player.cargo, 'contraband', 2);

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

      const expectedLostCargo = cloneCargo(player.cargo);
      const ownedColonyIdsBefore = state.planets
        .filter((p) => p.owner === 'player')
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
          stolenCargo: [],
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
          stolenCargo: [],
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
      expect(getCargoUsed(player.cargo)).toBe(0);
      expect(player.lastDeathLostCargo).toEqual(expectedLostCargo);
      expect(player.mercenaryHeat).toBe(0);
      expect(player.credits).toBe(777);
      expect(player.inventory).toEqual([]);
      expect(player.loadout.weapon[0]?.id.startsWith('starter_')).toBe(true);
      expect(player.lastDeathLostEquipment.map((p) => p.id)).toEqual(
        expect.arrayContaining([upgradedWeapon.id, unequippedPart.id]),
      );
      expect(player.deathModalPending).toBe(true);
      expect(state.enemies.find((e) => e.id === 'enemy_killer')).toBeUndefined();
      expect(state.enemies.find((e) => e.id === 'enemy_chaser')).toBeUndefined();
      expect(state.projectiles.filter((p) => !p.fromPlayer)).toHaveLength(0);
      expect(state.planets.filter((p) => p.owner === 'player').map((p) => p.id)).toEqual(
        ownedColonyIdsBefore,
      );

      engine.dispatch({ type: 'dismiss_death', playerId: player.id });
      expect(player.lastDeathLostCargo).toBeNull();
      expect(player.lastDeathLostEquipment).toEqual([]);
      expect(player.deathModalPending).toBe(false);
    });
  });

  describe('Multiplayer readiness', () => {
    it('adds a second player cleanly and moves each player independently via set_input playerId', () => {
      const state = createInitialGameState(makeTestFaction(), 1111);
      const engine = new GameEngine(state);
      state.enemies = [];

      const p1 = state.players[state.localPlayerId];
      const p2 = engine.addRemotePlayer('p2', 'Nova-2');

      expect(Object.keys(state.players)).toHaveLength(2);
      expect(state.players['p2']).toBe(p2);
      expect(p2.callsign).toBe('Nova-2');
      expect(p2.faction).toBe('player');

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
