import { describe, expect, it } from 'vitest';
import {
  BOOST_EXHAUST_COOLDOWN_SEC,
  COLONY_FOCUSES,
  COLONY_STORAGE_CAP,
  FACTION_ICON_PRESETS,
  PLANET_COUNT,
  RAW_RESOURCES,
  RESOURCES,
  addCargo,
  cloneCargo,
  createPlayerFaction,
  emptyCargo,
  getMaxSafeRing,
  getPlayerCargoUsed,
  getResourceCount,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import type { ColonyFocus, FactionIconId, PartSlotType, ShipPart } from '../src/core/types';
import {
  getColonyDepositOrderedEntries,
  getColonyExtractOrderedEntries,
  getColonyOrbitNeedsStatus,
  getColonyProductionSummary,
  getColonyStorageCap,
  getColonyVisualNeedsIcons,
  getFocusSwitchCost,
  getManufacturingMaxQuality,
  getMaxHarvestSlots,
  getProbeCost,
  getRefiningMaxQuality,
  getScienceReadiness,
  getScienceRelicChance,
} from '../src/sim/colonies';
import {
  canBuyResourceAtPlanet,
  getResourcePrice,
  getStationCargoPreview,
  getStationMarketSignal,
} from '../src/sim/economy';
import { createEnemyShip } from '../src/sim/enemyFactory';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import {
  compareParts,
  computeShipStats,
  generateShipPart,
  getCargoUsed,
  getPartSalvageYield,
} from '../src/sim/lootGen';
import { getActiveResearchPlanet, getTechProgress } from '../src/sim/techTree';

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
        expect(RAW_RESOURCES.some((r) => (planet.deposits[r]?.ratePerSec ?? 0) > 0)).toBe(true);
        for (const r of RAW_RESOURCES) {
          const dep = planet.deposits[r];
          if (dep) {
            expect(dep.ratePerSec).toBeGreaterThan(0);
            expect(dep.purityRating).toBeGreaterThanOrEqual(0.15);
            expect(dep.purityRating).toBeLessThanOrEqual(0.9);
            expect(['low', 'normal']).toContain(dep.baseQuality);
            expect(dep.quality).toBe(dep.baseQuality);
          }
        }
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
      expect(homeworld.harvestResources.length).toBeGreaterThan(0);

      // Campaign starts with an immediate Ring 1 uninvestigated Frontier Signal
      expect(state.worldEvents.length).toBeGreaterThanOrEqual(1);
      expect(state.worldEvents[0].phase).toBe('uninvestigated');
      expect(state.worldEvents[0].ring).toBe(1);
    });
  });

  describe('Expanding Fog of War', () => {
    it('adds fog reveal points and marks nearby planets as discovered when player moves into an unexplored region', () => {
      const state = createInitialGameState(makeTestFaction(), 202);
      state.unlockedTechs.push('ring_2_drive', 'ring_3_drive', 'ring_4_drive');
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

  describe('Paid Probes, Station-Only Buy/Sell, Hull Repair Restriction & Equipment-as-Cargo', () => {
    it('charges probe cost, suppresses top probe toasts, emits floating loot popups, and rejects launch when credits are insufficient', () => {
      const cost = getProbeCost();
      expect(cost).toBeGreaterThan(0);

      const state = createInitialGameState(makeTestFaction(), 303);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const target = state.planets.find((p) => p.owner === 'neutral' && !p.probed)!;

      const startCredits = player.credits;
      const launchEvs = engine.dispatch({
        type: 'launch_probe',
        playerId: player.id,
        planetId: target.id,
      });

      expect(state.probes).toHaveLength(1);
      expect(player.credits).toBe(startCredits - cost);
      expect(launchEvs.every((e) => !e.text || e.suppressToast)).toBe(true);

      // Step until probe arrives -> suppresses top toast and emits floating lootPopup credits
      const probePopups: Array<NonNullable<ReturnType<typeof engine.step>[number]['lootPopup']>> = [];
      let sawUnsuppressedProbeToast = false;
      for (let i = 0; i < 300; i++) {
        const stepEvs = engine.step(0.05);
        for (const ev of stepEvs) {
          if (ev.lootPopup) probePopups.push(ev.lootPopup);
          if (ev.text && !ev.suppressToast) sawUnsuppressedProbeToast = true;
        }
        if (state.probes.length === 0) break;
      }
      expect(target.probed).toBe(true);
      expect(sawUnsuppressedProbeToast).toBe(false);
      expect(probePopups.some((p) => p.kind === 'credits')).toBe(true);

      const nextTarget = state.planets.find(
        (p) => p.owner === 'neutral' && !p.probed && p.id !== target.id,
      )!;
      player.credits = cost - 1;
      engine.dispatch({
        type: 'launch_probe',
        playerId: player.id,
        planetId: nextTarget.id,
      });
      expect(state.probes).toHaveLength(0);
      expect(player.credits).toBe(cost - 1);
    });

    it('blocks ALL resource buying and selling at colonies and allows full Base + Alloy buy/sell & equipment selling at Trade Stations', () => {
      const state = createInitialGameState(makeTestFaction(), 606);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const homeworld = state.planets[0];
      const station = state.stations.find((s) => !s.isBlackMarket)!;

      // Orbit homeworld (harvesting focus)
      player.x = homeworld.x;
      player.y = homeworld.y;
      player.credits = 5000;
      homeworld.deposits.silica = {
        ratePerSec: 0.35,
        purityRating: 0.55,
        baseQuality: 'normal',
        quality: 'normal',
      };
      homeworld.deposits.helium = {
        ratePerSec: 0.5,
        purityRating: 0.8,
        baseQuality: 'normal',
        quality: 'normal',
      };
      homeworld.harvestResources = ['silica'];

      // Buying resources at ANY colony is completely removed (Trade Stations only!)
      expect(canBuyResourceAtPlanet(homeworld, 'silica', 'normal')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'helium', 'normal')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'low')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'relics')).toBe(false);

      const creditsBeforeBlockedBuy = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'silica',
        quality: 'normal',
        amount: 3,
        action: 'buy',
      });
      expect(player.credits).toBe(creditsBeforeBlockedBuy);
      expect(getResourceCount(player.cargo, 'silica')).toBe(0);

      // Selling resources at a planet is REJECTED (only Trade Space Stations accept sales)
      addCargo(player.cargo, 'silica', 4, 'low');
      const creditsBeforeBlockedSell = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'silica',
        quality: 'low',
        amount: 4,
        action: 'sell',
      });
      expect(getResourceCount(player.cargo, 'silica', 'low')).toBe(4);
      expect(player.credits).toBe(creditsBeforeBlockedSell);

      // Refining planets CANNOT sell Alloys for credits (alloys only buyable at Trade Stations)
      homeworld.focus = 'refining';
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'low')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'alloys', 'normal')).toBe(false);
      expect(canBuyResourceAtPlanet(homeworld, 'silica', 'normal')).toBe(false);
      const creditsBeforeAlloyBlock = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'alloys',
        quality: 'low',
        amount: 2,
        action: 'buy',
      });
      expect(player.credits).toBe(creditsBeforeAlloyBlock);
      expect(getResourceCount(player.cargo, 'alloys')).toBe(0);

      // Science colony BLOCKS buying Quantum Relics with credits
      homeworld.focus = 'science';
      expect(canBuyResourceAtPlanet(homeworld, 'relics')).toBe(false);
      const creditsBeforeRelicBlock = player.credits;
      const relicsBeforeBlock = player.cargo.relics ?? 0;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: homeworld.id,
        resourceId: 'relics',
        amount: 1,
        action: 'buy',
      });
      expect(player.credits).toBe(creditsBeforeRelicBlock);
      expect(player.cargo.relics).toBe(relicsBeforeBlock);

      // Selling ship equipment is REJECTED at planets
      const testPart: ShipPart = {
        id: 'part_sell_test',
        name: 'Frontier Blaster Mk.2',
        slot: 'weapon',
        rarity: 'uncommon',
        tier: 2,
        energyCost: 3,
        weaponArchetype: 'pulse',
        stats: { damage: 28, fireRate: 2.0, range: 400, projectileSpeed: 760 },
        value: 200,
      };
      player.inventory.push(testPart);
      expect(getPlayerCargoUsed(player)).toBe(getCargoUsed(player.cargo) + 1);

      const creditsBeforePlanetPartSell = player.credits;
      engine.dispatch({
        type: 'sell_part',
        playerId: player.id,
        locationId: homeworld.id,
        partId: testPart.id,
      });
      expect(player.inventory).toHaveLength(1);
      expect(player.credits).toBe(creditsBeforePlanetPartSell);

      // Move to Trade Space Station
      player.x = station.x;
      player.y = station.y;

      // Trade Station ALWAYS allows buying & selling Base resources AND Alloys
      const alloyBuyPrice = getResourcePrice(state, station.id, 'alloys', 'buy', player, 'normal');
      const creditsBeforeStationBuy = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: station.id,
        resourceId: 'alloys',
        quality: 'normal',
        amount: 2,
        action: 'buy',
      });
      expect(getResourceCount(player.cargo, 'alloys', 'normal')).toBe(2);
      expect(player.credits).toBe(creditsBeforeStationBuy - alloyBuyPrice * 2);

      // Selling ship equipment SUCCEEDS at Trade Space Station
      const creditsBeforeStationPartSell = player.credits;
      engine.dispatch({
        type: 'sell_part',
        playerId: player.id,
        locationId: station.id,
        partId: testPart.id,
      });
      expect(player.inventory).toHaveLength(0);
      expect(player.credits).toBeGreaterThan(creditsBeforeStationPartSell);

      // On-ship Salvage (scrap_part) breaks down into Base Ores + Alloys and awards 0 CR
      const salvagePart: ShipPart = {
        id: 'part_salvage_test',
        name: 'Reinforced Thruster Mk.2',
        slot: 'thruster',
        rarity: 'rare',
        tier: 2,
        energyCost: 3,
        stats: { speedBonus: 35, boostBonus: 60 },
        value: 280,
      };
      player.inventory.push(salvagePart);
      const expectedYield = getPartSalvageYield(salvagePart);
      const creditsBeforeSalvage = player.credits;
      const baseBeforeSalvage = getResourceCount(player.cargo, expectedYield.baseRes, expectedYield.quality);
      const alloysBeforeSalvage = getResourceCount(player.cargo, 'alloys', expectedYield.quality);
      engine.dispatch({
        type: 'scrap_part',
        playerId: player.id,
        partId: salvagePart.id,
      });
      expect(player.inventory).toHaveLength(0);
      expect(player.credits).toBe(creditsBeforeSalvage); // 0 CR
      expect(getResourceCount(player.cargo, expectedYield.baseRes, expectedYield.quality)).toBe(
        baseBeforeSalvage + expectedYield.baseQty,
      );
      expect(getResourceCount(player.cargo, 'alloys', expectedYield.quality)).toBe(
        alloysBeforeSalvage + expectedYield.alloyQty,
      );

      // Verify quality sell pricing: low < normal < high
      const lowSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'low');
      const normSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'normal');
      const highSell = getResourcePrice(state, station.id, 'silica', 'sell', player, 'high');
      expect(lowSell).toBeLessThan(normSell);
      expect(normSell).toBeLessThan(highSell);

      // Clear cargo and verify quick station cargo preview + Sell All + Relic -> Credits
      player.cargo = emptyCargo();
      addCargo(player.cargo, 'silica', 5, 'normal');
      addCargo(player.cargo, 'silica', 2, 'high');
      addCargo(player.cargo, 'relics', 2);
      const preview = getStationCargoPreview(state, station, player);
      expect(preview.totalSellValue).toBe(normSell * 5 + highSell * 2);
      expect(preview.relicsHeld).toBe(2);
      expect(preview.relicCreditValue).toBe(2 * preview.relicUnitPrice);
      expect(preview.relicUnitPrice).toBeGreaterThan(0);

      const creditsBeforeSellAll = player.credits;
      engine.dispatch({
        type: 'sell_all_cargo',
        playerId: player.id,
        locationId: station.id,
      });
      expect(player.credits).toBe(creditsBeforeSellAll + normSell * 5 + highSell * 2);
      expect(getResourceCount(player.cargo, 'silica')).toBe(0);
      expect(player.cargo.relics).toBe(2);

      // Convert Quantum Relics into Credits at Trade Station
      const creditsBeforeRelicSell = player.credits;
      engine.dispatch({
        type: 'trade_resource',
        playerId: player.id,
        locationId: station.id,
        resourceId: 'relics',
        amount: 2,
        action: 'sell',
      });
      expect(player.cargo.relics).toBe(0);
      expect(player.credits).toBe(creditsBeforeRelicSell + 2 * preview.relicUnitPrice);

      // Over-time orbital SELL ALL streams sellable cargo gradually and preserves Quantum Relics
      player.cargo = emptyCargo();
      addCargo(player.cargo, 'silica', 8, 'normal');
      addCargo(player.cargo, 'relics', 3);
      const creditsBeforeStream = player.credits;
      engine.dispatch({
        type: 'toggle_station_sell',
        playerId: player.id,
        stationId: station.id,
      });
      expect(player.sellingStationId).toBe(station.id);
      expect(getResourceCount(player.cargo, 'silica')).toBe(8);

      // Mid-stream after 0.5s: partial sale
      for (let i = 0; i < 10; i++) engine.step(0.05);
      const midSilica = getResourceCount(player.cargo, 'silica');
      expect(midSilica).toBeLessThan(8);
      expect(midSilica).toBeGreaterThan(0);
      expect(player.credits).toBeGreaterThan(creditsBeforeStream);

      // Finish streaming -> all silica sold, Relics untouched, beam automatically clears
      for (let i = 0; i < 120; i++) engine.step(0.05);
      expect(getResourceCount(player.cargo, 'silica')).toBe(0);
      expect(player.cargo.relics).toBe(3);
      expect(player.sellingStationId).toBeNull();
    });

    it('restricts Hull Repair strictly to Trade Stations and player Manufacturing colonies', () => {
      const state = createInitialGameState(makeTestFaction(), 609);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const homeworld = state.planets[0];
      const station = state.stations[0];
      const neutral = state.planets.find((p) => p.owner === 'neutral')!;

      player.credits = 2000;
      player.hp = 40;

      // Harvesting colony -> repair_ship REJECTED
      homeworld.focus = 'harvesting';
      player.x = homeworld.x;
      player.y = homeworld.y;
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: homeworld.id });
      expect(player.hp).toBe(40);

      // Refining colony -> repair_ship REJECTED
      homeworld.focus = 'refining';
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: homeworld.id });
      expect(player.hp).toBe(40);

      // Science colony -> repair_ship REJECTED
      homeworld.focus = 'science';
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: homeworld.id });
      expect(player.hp).toBe(40);

      // Neutral world -> repair_ship REJECTED
      player.x = neutral.x;
      player.y = neutral.y;
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: neutral.id });
      expect(player.hp).toBe(40);

      // Player Manufacturing colony -> repair_ship SUCCEEDS
      homeworld.focus = 'manufacturing';
      player.x = homeworld.x;
      player.y = homeworld.y;
      const crBeforeMfgRepair = player.credits;
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: homeworld.id });
      expect(player.hp).toBeGreaterThan(40);
      expect(player.credits).toBeLessThan(crBeforeMfgRepair);

      // Trade Station -> repair_ship SUCCEEDS
      player.hp = 50;
      player.x = station.x;
      player.y = station.y;
      const crBeforeStRepair = player.credits;
      engine.dispatch({ type: 'repair_ship', playerId: player.id, locationId: station.id });
      expect(player.hp).toBeGreaterThan(50);
      expect(player.credits).toBeLessThan(crBeforeStRepair);
    });
  });

  describe('Over-Time Colony Extraction & Deposit, Storage Caps, Lv 3 Dual-Harvest, Switch Penalty & Zero Upkeep', () => {
    it('streams cargo gradually over time when toggling extraction (never auto-extracts) and supports over-time quick deposit into planetary storage', () => {
      const state = createInitialGameState(makeTestFaction(), 651);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const homeworld = state.planets[0];
      homeworld.defenseLevel = 0;
      homeworld.stockpile = emptyCargo();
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

      // Toggle extraction ON -> does NOT dump everything instantaneously; transfers gradually over time
      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: homeworld.id,
      });
      expect(player.extractingPlanetId).toBe(homeworld.id);
      expect(getCargoUsed(player.cargo)).toBe(0);

      // Step 0.5s -> partial transfer (between 1 and 9 units) AND near-ship extraction lootPopup events
      const extractPopups: Array<NonNullable<ReturnType<typeof engine.step>[number]['lootPopup']>> = [];
      for (let i = 0; i < 10; i++) {
        for (const ev of engine.step(0.05)) {
          if (ev.lootPopup) extractPopups.push(ev.lootPopup);
        }
      }
      const midTransfer = getResourceCount(player.cargo, 'silica', 'high');
      expect(midTransfer).toBeGreaterThan(0);
      expect(midTransfer).toBeLessThan(10);
      expect(extractPopups.length).toBeGreaterThan(0);
      expect(extractPopups[0]).toMatchObject({
        kind: 'resource',
        resourceId: 'silica',
        quality: 'high',
      });
      expect(player.mercenaryHeat).toBeGreaterThan(0);

      // Toggle extraction OFF stops beaming
      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: homeworld.id,
      });
      expect(player.extractingPlanetId).toBeNull();
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(getResourceCount(player.cargo, 'silica', 'high')).toBe(midTransfer);

      // Toggle back ON and finish draining storage -> automatically stops when empty
      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: homeworld.id,
      });
      for (let i = 0; i < 120; i++) {
        engine.step(0.05);
      }
      expect(getResourceCount(player.cargo, 'silica', 'high')).toBeGreaterThanOrEqual(10);

      // Over-time quick deposit streams cargo back into planetary storage gradually
      homeworld.stockpile = emptyCargo();
      player.cargo = emptyCargo();
      addCargo(player.cargo, 'silica', 8, 'high');
      addCargo(player.cargo, 'contraband', 2); // contraband is NOT deposited into colonies

      engine.dispatch({
        type: 'toggle_deposit',
        playerId: player.id,
        planetId: homeworld.id,
      });
      expect(player.depositingPlanetId).toBe(homeworld.id);
      expect(getResourceCount(player.cargo, 'silica', 'high')).toBe(8);

      // Step 0.5s -> partial deposit
      for (let i = 0; i < 10; i++) engine.step(0.05);
      const midDeposited = getResourceCount(homeworld.stockpile, 'silica', 'high');
      expect(midDeposited).toBeGreaterThan(0);
      expect(midDeposited).toBeLessThan(8);

      // Finish deposit -> all silica deposited, contraband untouched, beam stops
      for (let i = 0; i < 120; i++) engine.step(0.05);
      expect(getResourceCount(player.cargo, 'silica', 'high')).toBe(0);
      expect(getResourceCount(homeworld.stockpile, 'silica', 'high')).toBeGreaterThanOrEqual(8);
      expect(player.cargo.contraband).toBe(2);
      expect(player.depositingPlanetId).toBeNull();
    });

    it('halts colony production when storage cap is reached, expands cap with level, charges zero ongoing upkeep, and supports Lv 3 dual-harvest + switch penalty/reset', () => {
      const state = createInitialGameState(makeTestFaction(), 652);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const homeworld = state.planets[0];
      homeworld.focus = 'harvesting';
      homeworld.harvestResources = ['silica'];
      homeworld.deposits.silica = {
        ratePerSec: 0.5,
        purityRating: 0.5,
        baseQuality: 'normal',
        quality: 'normal',
      };
      homeworld.deposits.helium = {
        ratePerSec: 0.5,
        purityRating: 1.0,
        baseQuality: 'normal',
        quality: 'normal',
      };
      homeworld.deposits.aether = {
        ratePerSec: 0.5,
        purityRating: 0.0,
        baseQuality: 'low',
        quality: 'low',
      };

      // Zero continuous credit upkeep: even with 0 CR over 60+ seconds, colony stays owned
      player.credits = 0;
      for (let i = 0; i < 1200; i++) {
        engine.step(0.05); // 60s
      }
      expect(homeworld.owner).toBe('player');
      expect(player.credits).toBe(0);

      // Storage cap enforcement at Lv 1
      player.credits = 5000;
      const capLv1 = getColonyStorageCap(state, homeworld);
      expect(capLv1).toBe(COLONY_STORAGE_CAP[1]);
      homeworld.stockpile = emptyCargo();
      homeworld.harvestAccumulators = {};
      addCargo(homeworld.stockpile, 'silica', capLv1 - 1, 'normal');
      for (let i = 0; i < 60; i++) engine.step(0.05);
      expect(getCargoUsed(homeworld.stockpile)).toBe(capLv1);

      // Parallel harvest slots: Lv 1 = 1, Lv 2 = 1, Lv 3 = 2
      expect(getMaxHarvestSlots(homeworld)).toBe(1);
      addCargo(player.cargo, 'relics', 10);
      addCargo(player.cargo, 'alloys', 20, 'normal');

      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: homeworld.id });
      expect(homeworld.colonyTier).toBe(2);
      expect(getMaxHarvestSlots(homeworld)).toBe(1);
      expect(getColonyStorageCap(state, homeworld)).toBe(COLONY_STORAGE_CAP[2]);
      // helium has purityRating 1.0 so it upgrades normal -> high on upgrade!
      expect(homeworld.deposits.helium.quality).toBe('high');
      // aether has purityRating 0.0 so it stays low
      expect(homeworld.deposits.aether.quality).toBe('low');

      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: homeworld.id });
      expect(homeworld.colonyTier).toBe(3);
      expect(getMaxHarvestSlots(homeworld)).toBe(2);

      // At Lv 3, toggling a second resource runs BOTH in parallel (max 2)
      engine.dispatch({
        type: 'toggle_harvest_resource',
        playerId: player.id,
        planetId: homeworld.id,
        resourceId: 'helium',
      });
      expect(homeworld.harvestResources).toEqual(['silica', 'helium']);

      // Toggling a 3rd resource replaces the oldest so max stays at 2
      engine.dispatch({
        type: 'toggle_harvest_resource',
        playerId: player.id,
        planetId: homeworld.id,
        resourceId: 'aether',
      });
      expect(homeworld.harvestResources).toEqual(['helium', 'aether']);

      // Both active resources produce deterministically once accumulators hit whole numbers
      homeworld.stockpile = emptyCargo();
      homeworld.harvestAccumulators = {};
      for (let i = 0; i < 60; i++) engine.step(0.05);
      expect(getResourceCount(homeworld.stockpile, 'helium', 'high')).toBeGreaterThan(0);
      expect(getResourceCount(homeworld.stockpile, 'aether', 'low')).toBeGreaterThan(0);

      // Switching specialization fails if credits < switchCost
      const switchCost = getFocusSwitchCost(homeworld);
      expect(switchCost).toBeGreaterThan(0);
      player.credits = switchCost - 1;
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: homeworld.id,
        focus: 'refining',
      });
      expect(homeworld.focus).toBe('harvesting');
      expect(homeworld.colonyTier).toBe(3);

      // With sufficient credits, switching focus deducts switchCost AND resets colonyTier to 1
      player.credits = switchCost + 100;
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: homeworld.id,
        focus: 'refining',
      });
      expect(homeworld.focus).toBe('refining');
      expect(homeworld.colonyTier).toBe(1);
      expect(player.credits).toBe(100);
    });
  });

  describe('Refining Strict Multi-Resource Alloys & Slot-Specific Manufacturing Crates', () => {
    it('requires quality base ores (no free fallback), supports mixed-resource synergy bonus, and caps output alloy quality by level', () => {
      const state = createInitialGameState(makeTestFaction(), 654);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      player.credits = 500;

      const colony = state.planets[0];
      colony.focus = 'refining';

      // Empty storage produces 0 alloys (strict base-ore requirement, no free trace fallback)
      colony.colonyTier = 1;
      colony.stockpile = emptyCargo();
      colony.productionTimer = 4.95;
      for (let i = 0; i < 40; i++) engine.step(0.05);
      expect(getResourceCount(colony.stockpile, 'alloys')).toBe(0);

      // Lv 1 Refining with 2 mixed Low+ ores (1 silica + 1 helium) -> produces Low Alloy +1 Synergy Bonus
      addCargo(colony.stockpile, 'silica', 1, 'high');
      addCargo(colony.stockpile, 'helium', 1, 'high');
      expect(getRefiningMaxQuality(colony)).toBe('low');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      // Base 1 + 1 multi-resource synergy = 2 Low Alloys
      expect(getResourceCount(colony.stockpile, 'alloys', 'low')).toBe(2);
      expect(getResourceCount(colony.stockpile, 'alloys', 'normal')).toBe(0);

      // Lv 2 Refining with Normal+ base ores -> produces Normal Alloy, capped at 'normal'
      colony.colonyTier = 2;
      expect(getRefiningMaxQuality(colony)).toBe('normal');
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'silica', 3, 'high');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'normal')).toBe(1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'high')).toBe(0);

      // Lv 3 Refining with mixed High base ores -> produces High Alloys + synergy
      colony.colonyTier = 3;
      expect(getRefiningMaxQuality(colony)).toBe('high');
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'silica', 2, 'high');
      addCargo(colony.stockpile, 'helium', 2, 'high');
      colony.productionTimer = 4.95;
      engine.step(0.1);
      expect(getResourceCount(colony.stockpile, 'alloys', 'high')).toBeGreaterThanOrEqual(2);
    });

    it('gates Manufacturing loot crate quality by colony level, restricts Quantum Relics strictly to High crates, and crafts all 5 slot-specific crate types', () => {
      const state = createInitialGameState(makeTestFaction(), 655);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const mfg = state.planets[0];
      mfg.focus = 'manufacturing';
      mfg.colonyTier = 1;
      player.x = mfg.x;
      player.y = mfg.y;
      player.credits = 5000;
      mfg.stockpile = emptyCargo();

      // Lv 1 caps crate quality to 'low'
      expect(getManufacturingMaxQuality(mfg)).toBe('low');

      // Quantum Relics CANNOT be used on Low or Normal crates (relics stay untouched even if requested)
      addCargo(mfg.stockpile, 'relics', 5);
      addCargo(mfg.stockpile, 'aether', 4, 'low');
      addCargo(mfg.stockpile, 'alloys', 4, 'low');
      engine.dispatch({
        type: 'craft_equipment_box',
        playerId: player.id,
        planetId: mfg.id,
        slot: 'weapon',
        quality: 'low',
        useQuantumRelic: true,
      });
      expect(mfg.stockpile.relics).toBe(5);
      expect(player.inventory[player.inventory.length - 1].rarity).not.toBe('relic');
      mfg.stockpile = emptyCargo();

      // Deposit ONLY High-quality Aether & High-quality Alloys -> MUST satisfy a Low-grade Blaster Crate (higher quality -> lower crate)
      addCargo(player.cargo, 'aether', 4, 'high');
      addCargo(player.cargo, 'alloys', 4, 'high');
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: mfg.id,
        resourceId: 'aether',
        quality: 'high',
        amount: 4,
      });
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: mfg.id,
        resourceId: 'alloys',
        quality: 'high',
        amount: 4,
      });

      // Normal crate is BLOCKED at Lv 1
      const invBefore = player.inventory.length;
      engine.dispatch({
        type: 'craft_equipment_box',
        playerId: player.id,
        planetId: mfg.id,
        slot: 'weapon',
        quality: 'normal',
        useQuantumRelic: false,
      });
      expect(player.inventory.length).toBe(invBefore);

      // Low Blaster crate SUCCEEDS using High-quality Aether + High-quality Alloys
      engine.dispatch({
        type: 'craft_equipment_box',
        playerId: player.id,
        planetId: mfg.id,
        slot: 'weapon',
        quality: 'low',
        useQuantumRelic: false,
      });
      expect(player.inventory.length).toBe(invBefore + 1);
      expect(player.inventory[player.inventory.length - 1].slot).toBe('weapon');
      expect(getResourceCount(mfg.stockpile, 'aether', 'high')).toBeLessThan(4);
      expect(getResourceCount(mfg.stockpile, 'alloys', 'high')).toBeLessThan(4);

      // Lv 2 unlocks Normal crates (still blocks High)
      mfg.colonyTier = 2;
      expect(getManufacturingMaxQuality(mfg)).toBe('normal');
      addCargo(mfg.stockpile, 'helium', 10, 'high');
      addCargo(mfg.stockpile, 'alloys', 10, 'high');
      engine.dispatch({
        type: 'craft_equipment_box',
        playerId: player.id,
        planetId: mfg.id,
        slot: 'thruster',
        quality: 'high',
        useQuantumRelic: false,
      });
      expect(player.inventory.length).toBe(invBefore + 1);

      // Lv 3 unlocks High crates across all 5 slot types with optional Quantum Relics
      mfg.colonyTier = 3;
      expect(getManufacturingMaxQuality(mfg)).toBe('high');
      addCargo(mfg.stockpile, 'silica', 20, 'high');
      addCargo(mfg.stockpile, 'helium', 20, 'high');
      addCargo(mfg.stockpile, 'aether', 20, 'high');
      addCargo(mfg.stockpile, 'biospice', 20, 'high');
      addCargo(mfg.stockpile, 'alloys', 30, 'high');
      addCargo(mfg.stockpile, 'relics', 20);

      const slots: PartSlotType[] = ['weapon', 'thruster', 'hull', 'storage', 'utility'];
      for (const slot of slots) {
        const beforeCount = player.inventory.length;
        const relicsBefore = mfg.stockpile.relics;
        engine.dispatch({
          type: 'craft_equipment_box',
          playerId: player.id,
          planetId: mfg.id,
          slot,
          quality: 'high',
          useQuantumRelic: true,
        });
        expect(player.inventory.length).toBe(beforeCount + 1);
        expect(mfg.stockpile.relics).toBeLessThan(relicsBefore);
        const crafted = player.inventory[player.inventory.length - 1];
        expect(crafted.slot).toBe(slot);
        expect(['rare', 'relic']).toContain(crafted.rarity);
      }
    });

    it('generates Quantum Relics in Science colonies ONLY from base resources + alloys with higher likelihood for higher quality', () => {
      const state = createInitialGameState(makeTestFaction(), 656);
      const engine = new GameEngine(state);
      state.enemies = [];

      const sci = state.planets[0];
      sci.focus = 'science';
      sci.colonyTier = 2;

      // Probability strictly increases with quality: low < normal < high
      const lowChance = getScienceRelicChance(state, sci, 'low');
      const normChance = getScienceRelicChance(state, sci, 'normal');
      const highChance = getScienceRelicChance(state, sci, 'high');
      expect(lowChance).toBeLessThan(normChance);
      expect(normChance).toBeLessThan(highChance);

      // 1. Empty vault or missing alloys/ores generates 0 Relics
      sci.stockpile = emptyCargo();
      expect(getScienceReadiness(state, sci).readyQuality).toBeNull();
      addCargo(sci.stockpile, 'silica', 10, 'high'); // ores only, 0 alloys
      expect(getScienceReadiness(state, sci).readyQuality).toBeNull();
      for (let i = 0; i < 200; i++) engine.step(0.05);
      expect(sci.stockpile.relics).toBe(0);

      sci.stockpile = emptyCargo();
      addCargo(sci.stockpile, 'alloys', 10, 'high'); // alloys only, 0 ores
      expect(getScienceReadiness(state, sci).readyQuality).toBeNull();
      for (let i = 0; i < 200; i++) engine.step(0.05);
      expect(sci.stockpile.relics).toBe(0);

      // 2. Compare 20 synthesis cycles with Low inputs vs 20 cycles with High inputs
      sci.stockpile = emptyCargo();
      sci.productionTimer = 0;
      addCargo(sci.stockpile, 'silica', 40, 'low');
      addCargo(sci.stockpile, 'alloys', 20, 'low');
      expect(getScienceReadiness(state, sci).readyQuality).toBe('low');
      for (let cycle = 0; cycle < 20; cycle++) {
        sci.productionTimer = 3.95;
        engine.step(0.1);
      }
      const lowRelics = sci.stockpile.relics;
      expect(getResourceCount(sci.stockpile, 'silica', 'low')).toBe(0);
      expect(getResourceCount(sci.stockpile, 'alloys', 'low')).toBe(0);

      sci.stockpile = emptyCargo();
      sci.productionTimer = 0;
      addCargo(sci.stockpile, 'silica', 40, 'high');
      addCargo(sci.stockpile, 'alloys', 20, 'high');
      expect(getScienceReadiness(state, sci).readyQuality).toBe('high');
      for (let cycle = 0; cycle < 20; cycle++) {
        sci.productionTimer = 3.95;
        engine.step(0.1);
      }
      const highRelics = sci.stockpile.relics;
      expect(getResourceCount(sci.stockpile, 'silica', 'high')).toBe(0);
      expect(getResourceCount(sci.stockpile, 'alloys', 'high')).toBe(0);
      expect(highRelics).toBeGreaterThan(lowRelics);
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

    it('expands weapon slots via ship_twin_guns, increases maxEnergy via energy_core_1, tracks global active research planet, and compares parts cleanly', () => {
      const state = createInitialGameState(makeTestFaction('anvil', 'Iron Guild'), 808);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      const sci = state.planets[0];
      sci.focus = 'science';
      sci.stockpile = emptyCargo();
      player.x = sci.x;
      player.y = sci.y;
      player.credits = 1000;

      const statsBefore = computeShipStats(player, state.unlockedTechs);
      expect(statsBefore.weaponSlots).toBe(1);

      // Select ship_twin_guns (in ship_slots section), deposit 1 QRL -> auto-feeds progress to 1/2
      engine.dispatch({
        type: 'set_science_target',
        playerId: player.id,
        planetId: sci.id,
        techId: 'ship_twin_guns',
      });
      expect(state.activeResearchTechId).toBe('ship_twin_guns');
      expect(state.activeResearchPlanetId).toBe(sci.id);
      expect(getActiveResearchPlanet(state)?.id).toBe(sci.id);

      addCargo(player.cargo, 'relics', 5);
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: sci.id,
        resourceId: 'relics',
        amount: 1,
      });
      expect(getTechProgress(state, 'ship_twin_guns')).toBe(1);
      expect(state.unlockedTechs).not.toContain('ship_twin_guns');

      // Quick-fund remaining 1 QRL from ship hold -> unlocks tech
      engine.dispatch({
        type: 'fund_science_research',
        playerId: player.id,
        planetId: sci.id,
      });

      expect(state.unlockedTechs).toContain('ship_twin_guns');
      expect(state.activeResearchTechId).toBeNull();
      expect(player.loadout.weapon).toHaveLength(2);
      const statsAfterSlots = computeShipStats(player, state.unlockedTechs);
      expect(statsAfterSlots.weaponSlots).toBe(2);

      // Unlock energy_core_1 (in ship_energy section) -> increases maxEnergy by +5
      engine.dispatch({
        type: 'set_science_target',
        playerId: player.id,
        planetId: sci.id,
        techId: 'energy_core_1',
      });
      engine.dispatch({
        type: 'fund_science_research',
        playerId: player.id,
        planetId: sci.id,
      });
      expect(state.unlockedTechs).toContain('energy_core_1');
      const statsAfterEnergy = computeShipStats(player, state.unlockedTechs);
      expect(statsAfterEnergy.maxEnergy).toBe(statsBefore.maxEnergy + 5);

      // Verify compareParts identifies better vs lower weapons and emits stat deltas
      const starterWpn = player.loadout.weapon[0]!;
      const strongerWpn: ShipPart = {
        ...starterWpn,
        id: 'stronger_wpn',
        name: 'Solar Lance Mk.3',
        rarity: 'rare',
        tier: 3,
        stats: { ...starterWpn.stats, damage: (starterWpn.stats.damage ?? 15) + 30 },
      };
      const cmpBetter = compareParts(strongerWpn, starterWpn);
      expect(cmpBetter.verdict).toBe('better');
      expect(cmpBetter.scoreDiff).toBeGreaterThan(0);
      expect(cmpBetter.deltas.some((d) => d.label === 'DMG' && d.isBetter)).toBe(true);

      const cmpLower = compareParts(starterWpn, strongerWpn);
      expect(cmpLower.verdict).toBe('lower');
    });

    it('continuously damages shield then hull in unshielded outer rings until the ring drive tech is unlocked', () => {
      const state = createInitialGameState(makeTestFaction('sunburst', 'Solaris'), 809);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];

      expect(getMaxSafeRing(state.unlockedTechs)).toBe(1);

      // Move player into Ring 2 without ring_2_drive
      player.x = state.worldRadius * 0.38;
      player.y = 0;
      const stats = computeShipStats(player, state.unlockedTechs);
      player.shield = stats.maxShield;
      player.hp = stats.maxHp;

      // Step 1 second -> shield takes hazard damage first while hull stays intact
      for (let i = 0; i < 20; i++) engine.step(0.05);
      expect(player.shield).toBeLessThan(stats.maxShield);
      expect(player.hp).toBe(stats.maxHp);

      // Drain shield completely -> hull now takes continuous hazard damage
      player.shield = 0;
      const hpBefore = player.hp;
      for (let i = 0; i < 20; i++) engine.step(0.05);
      expect(player.hp).toBeLessThan(hpBefore);

      // Unlock ring_2_drive -> Ring 2 is now safe (zero hazard damage, shield recharges)
      state.unlockedTechs.push('ring_2_drive');
      expect(getMaxSafeRing(state.unlockedTechs)).toBe(2);
      const hpSafe = player.hp;
      for (let i = 0; i < 20; i++) engine.step(0.05);
      expect(player.hp).toBeGreaterThanOrEqual(hpSafe);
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

  describe('Station Market Signals, Colony Production Summaries & Palette Distinctness', () => {
    it('computes exploit-free high/low station market signals, accurate colony production previews, and distinct Aether/Harvesting/Refining colors', () => {
      const state = createInitialGameState(
        createPlayerFaction('Solar Vanguard', 'sunburst'),
        2029,
      );
      const player = state.players[state.localPlayerId];

      // 1. Palette distinctness (including dusk-lavender Manufacturing to distinguish from red raiders)
      expect(RESOURCES.aether.color).toBe('#b88cd8');
      expect(COLONY_FOCUSES.harvesting.color).not.toBe(COLONY_FOCUSES.refining.color);
      expect(COLONY_FOCUSES.harvesting.color).toBe('#7ea88e');
      expect(COLONY_FOCUSES.refining.color).toBe('#e8a863');
      expect(COLONY_FOCUSES.manufacturing.color).toBe('#b88cd8');

      // 2. Station market signals: spread is always exploit-free (stationSellsPrice > stationBuysPrice)
      //    and across stations+resources we get genuine high and low signals.
      const buySignals = new Set<string>();
      const sellSignals = new Set<string>();
      for (const station of state.stations) {
        for (const resId of [...RAW_RESOURCES, 'alloys'] as const) {
          const sig = getStationMarketSignal(state, station, resId, player, 'normal');
          expect(sig.stationSellPrice).toBeGreaterThan(sig.stationBuyPrice);
          buySignals.add(sig.stationBuys);
          sellSignals.add(sig.stationSells);
        }
      }
      expect(buySignals.has('high')).toBe(true);
      expect(buySignals.has('low')).toBe(true);
      expect(sellSignals.has('high')).toBe(true);
      expect(sellSignals.has('low')).toBe(true);

      // 3. Colony production summary reflects active resource rate/sec + deposit quality
      const colony = state.planets[0];
      colony.focus = 'harvesting';
      colony.colonyTier = 1;
      colony.deposits.aether = {
        ratePerSec: 0.45,
        purityRating: 0.72,
        baseQuality: 'low',
        quality: 'low',
      };
      colony.harvestResources = ['aether'];
      const harvestLv1 = getColonyProductionSummary(state, colony);
      expect(harvestLv1.active).toBe(true);
      expect(harvestLv1.items).toHaveLength(1);
      expect(harvestLv1.items[0].resourceId).toBe('aether');
      expect(harvestLv1.items[0].quality).toBe('low');
      expect(harvestLv1.items[0].detail).toContain('/s');

      colony.deposits.aether.quality = 'normal';
      expect(getColonyProductionSummary(state, colony).items[0].quality).toBe('normal');

      colony.deposits.aether.quality = 'high';
      expect(getColonyProductionSummary(state, colony).items[0].quality).toBe('high');

      colony.focus = 'refining';
      colony.colonyTier = 2;
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'aether', 6, 'normal');
      const refineSummary = getColonyProductionSummary(state, colony);
      expect(refineSummary.active).toBe(true);
      expect(refineSummary.items[0].resourceId).toBe('alloys');
      expect(refineSummary.items[0].quality).toBe('normal');

      colony.focus = 'science';
      colony.colonyTier = 2;
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'aether', 10, 'high');
      addCargo(colony.stockpile, 'alloys', 4, 'high');
      const sciSummary = getColonyProductionSummary(state, colony);
      expect(sciSummary.active).toBe(true);
      expect(sciSummary.items[0].resourceId).toBe('relics');
    });

    it('reports exact input needs for refining and science colonies when orbiting', () => {
      const state = createInitialGameState(
        createPlayerFaction('Orbit Guild', 'sunburst'),
        9221,
      );
      const colony = state.planets.find((p) => p.owner === 'player')!;

      // Harvesting colony returns null (handled by ore chips)
      colony.focus = 'harvesting';
      expect(getColonyOrbitNeedsStatus(state, colony)).toBeNull();

      // Refining colony: empty or holding only alloys still needs 2 Ore
      colony.focus = 'refining';
      colony.colonyTier = 2;
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'alloys', 5, 'low');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Needs 2 Ore',
        isMissingInput: true,
      });

      // Refining colony with 1 Ore needs 1 Ore
      addCargo(colony.stockpile, 'silica', 1, 'low');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Needs 1 Ore',
        isMissingInput: true,
      });

      // Refining colony with 3 Normal Ore at Lv2 reports active Refining NRM
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'helium', 3, 'normal');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Refining NRM',
        isMissingInput: false,
      });

      // Science colony: empty needs 2 Ore & 1 Alloy
      colony.focus = 'science';
      state.activeResearchTechId = null;
      state.activeResearchPlanetId = null;
      colony.stockpile = emptyCargo();
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Needs 2 Ore & 1 Alloy',
        isMissingInput: true,
      });

      // Science colony with Ore only needs 1 Alloy
      addCargo(colony.stockpile, 'silica', 4, 'low');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Needs 1 Alloy',
        isMissingInput: true,
      });
      expect(getColonyProductionSummary(state, colony).items[0].detail).toBe('Needs 1 Alloy');

      // Science colony with 1 Ore & 1 Alloy needs 1 Ore
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'silica', 1, 'low');
      addCargo(colony.stockpile, 'alloys', 1, 'low');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Needs 1 Ore',
        isMissingInput: true,
      });

      // Science colony with Ore + Alloy prompts Select Research when no global tech is active, then active Synth %
      addCargo(colony.stockpile, 'silica', 1, 'low');
      expect(getColonyOrbitNeedsStatus(state, colony)).toEqual({
        label: 'Select Research',
        isMissingInput: true,
      });

      state.activeResearchTechId = 'col_drills';
      state.activeResearchPlanetId = colony.id;
      const activeSci = getColonyOrbitNeedsStatus(state, colony);
      expect(activeSci?.isMissingInput).toBe(false);
      expect(activeSci?.label).toMatch(/^Synth \d+%$/);
      expect(getColonyVisualNeedsIcons(state, colony).mode).toBe('produce');
    });

    it('enforces a boost cooldown wait time when fuel drops to zero while allowing fuel to regenerate', () => {
      const state = createInitialGameState(makeTestFaction(), 915);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const stats = computeShipStats(player, state.unlockedTechs);
      player.fuel = 0.5;
      player.boostCooldown = 0;

      // Boost while moving -> drains remaining 0.5 fuel to 0 and engages cooldown
      engine.dispatch({
        type: 'set_input',
        playerId: player.id,
        input: { moveX: 1, moveY: 0, boost: true, focusEnemyId: null },
      });
      engine.step(0.05);

      expect(player.fuel).toBe(0);
      expect(player.boostCooldown).toBeCloseTo(BOOST_EXHAUST_COOLDOWN_SEC, 2);

      // Keep holding boost during cooldown -> fuel regenerates normally (no micro-boost drain) and speed caps at normal cruise
      for (let i = 0; i < 40; i++) {
        engine.step(0.05); // 2.0s elapsed (< 3.0s cooldown)
      }
      expect(player.boostCooldown).toBeGreaterThan(0.9);
      expect(player.fuel).toBeGreaterThan(stats.fuelRegen * 1.8);
      expect(Math.hypot(player.vx, player.vy)).toBeLessThanOrEqual(stats.speed + 2);

      // Advance the remaining 1.0s to finish the 3.0s cooldown
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(player.boostCooldown).toBe(0);
      const fuelAtCooldownEnd = player.fuel;

      // Next 0.5s after cooldown expires -> boost engages again, draining fuel and exceeding cruise speed
      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
      }
      expect(player.fuel).toBeLessThan(fuelAtCooldownEnd);
      expect(Math.hypot(player.vx, player.vy)).toBeGreaterThan(stats.speed + 30);
    });

    it('prioritizes planet needs first on deposit, produced outputs first on extraction, and supports 1-tap extract_colony_cargo', () => {
      const state = createInitialGameState(makeTestFaction(), 916);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const refinery = state.planets[0];
      refinery.owner = 'player';
      refinery.focus = 'refining';
      refinery.colonyTier = 2;
      refinery.defenseLevel = 0;
      refinery.stockpile = emptyCargo();
      refinery.productionTimer = -999; // pause smelting cycle during transfer assertion

      player.x = refinery.x + refinery.orbitRadius * 0.5;
      player.y = refinery.y;
      player.cargo = emptyCargo();
      // Give ship alloys, relics, AND raw biospice -> Refining needs raw ore first!
      addCargo(player.cargo, 'alloys', 4, 'normal');
      addCargo(player.cargo, 'relics', 2);
      addCargo(player.cargo, 'biospice', 3, 'normal');

      const orderedDeposit = getColonyDepositOrderedEntries(state, refinery, player.cargo);
      expect(orderedDeposit[0].id).toBe('biospice');
      expect(orderedDeposit[0].isPrimary).toBe(true);

      // Stream deposit briefly -> biospice transfers before alloys/relics
      engine.dispatch({
        type: 'toggle_deposit',
        playerId: player.id,
        planetId: refinery.id,
      });
      for (let i = 0; i < 12; i++) engine.step(0.05);
      engine.dispatch({
        type: 'toggle_deposit',
        playerId: player.id,
        planetId: refinery.id,
      });
      expect(getResourceCount(refinery.stockpile, 'biospice', 'normal')).toBeGreaterThan(0);
      expect(getResourceCount(player.cargo, 'alloys', 'normal')).toBe(4);

      // Populate refinery vault with raw silica AND produced alloys -> Extraction pulls alloys first!
      refinery.stockpile = emptyCargo();
      addCargo(refinery.stockpile, 'silica', 5, 'normal');
      addCargo(refinery.stockpile, 'alloys', 3, 'normal');
      player.cargo = emptyCargo();

      const orderedExtract = getColonyExtractOrderedEntries(refinery);
      expect(orderedExtract[0].id).toBe('alloys');
      expect(orderedExtract[0].isPrimary).toBe(true);

      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: refinery.id,
      });
      for (let i = 0; i < 12; i++) engine.step(0.05);
      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: refinery.id,
      });
      expect(getResourceCount(player.cargo, 'alloys', 'normal')).toBeGreaterThan(0);
      expect(getResourceCount(refinery.stockpile, 'silica', 'normal')).toBe(5);

      // Direct 1-tap extract_colony_cargo pulls requested stack immediately
      const heatBefore = player.mercenaryHeat;
      engine.dispatch({
        type: 'extract_colony_cargo',
        playerId: player.id,
        planetId: refinery.id,
        resourceId: 'silica',
        quality: 'normal',
        amount: 4,
      });
      expect(getResourceCount(player.cargo, 'silica', 'normal')).toBe(4);
      expect(getResourceCount(refinery.stockpile, 'silica', 'normal')).toBe(1);
      expect(player.mercenaryHeat).toBeGreaterThan(heatBefore);
    });
  });
});
