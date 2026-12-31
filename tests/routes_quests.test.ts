import { describe, expect, it } from 'vitest';
import {
  ESCORT_CLEAR_COST,
  RAW_RESOURCES,
  RELAY_BUILD_COST,
  RELAY_WARP_FUEL_COST,
  addCargo,
  createPlayerFaction,
  emptyCargo,
  getResourceCount,
} from '../src/core/constants';
import { getProbeCost } from '../src/sim/colonies';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import { getRouteCourierPos } from '../src/sim/routes';

function makeFaction() {
  return createPlayerFaction('Helios Vanguard', 'compass');
}

describe('SUNDRIFT V4 Routes, Colonies, Tech & Victory', () => {
  describe('Probing, Colonization & Single-Resource Harvesting Selection', () => {
    it('probes worlds, colonizes with harvesting, lets player pick a single harvest resource, supports all 4 focuses, and upgrades tiers using Quantum Relics', () => {
      const state = createInitialGameState(makeFaction(), 2001);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const target = state.planets.find((p) => p.owner === 'neutral' && !p.probed)!;
      expect(target).toBeDefined();

      const creditsBefore = player.credits;
      const probeCost = getProbeCost();
      expect(probeCost).toBeGreaterThan(0);

      engine.dispatch({
        type: 'launch_probe',
        playerId: player.id,
        planetId: target.id,
      });
      expect(state.probes).toHaveLength(1);
      expect(player.credits).toBe(creditsBefore - probeCost);

      for (let i = 0; i < 300; i++) {
        engine.step(0.05);
        if (state.probes.length === 0) break;
      }

      expect(state.probes).toHaveLength(0);
      expect(target.probed).toBe(true);
      expect(target.discovered).toBe(true);
      expect(player.credits).toBeGreaterThan(creditsBefore - probeCost);
      expect(RAW_RESOURCES.some((r) => (target.deposits[r]?.ratePerSec ?? 0) > 0)).toBe(true);

      // Colonize neutral probed world -> starts with NO harvest resource selected until player chooses
      player.credits = 5000;
      addCargo(player.cargo, 'alloys', 20, 'normal');
      addCargo(player.cargo, 'relics', 10);
      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: target.id,
        focus: 'harvesting',
      });

      expect(target.owner).toBe('player');
      expect(target.focus).toBe('harvesting');
      expect(target.colonyTier).toBe(1);
      expect(target.harvestResources).toEqual([]);

      // Pick an initial harvest resource, then switch to another resource present on this planet
      const availableRaw = RAW_RESOURCES.filter((r) => (target.deposits[r]?.ratePerSec ?? 0) > 0);
      const firstChoice = availableRaw[0];
      engine.dispatch({
        type: 'toggle_harvest_resource',
        playerId: player.id,
        planetId: target.id,
        resourceId: firstChoice,
      });
      expect(target.harvestResources).toEqual([firstChoice]);

      if (availableRaw.length > 1) {
        const alt = availableRaw.find((r) => !target.harvestResources.includes(r))!;
        engine.dispatch({
          type: 'toggle_harvest_resource',
          playerId: player.id,
          planetId: target.id,
          resourceId: alt,
        });
        expect(target.harvestResources).toEqual([alt]);
      }

      // Switch focus through all 4 options
      for (const focus of ['refining', 'science', 'manufacturing', 'harvesting'] as const) {
        engine.dispatch({
          type: 'set_colony_focus',
          playerId: player.id,
          planetId: target.id,
          focus,
        });
        expect(target.focus).toBe(focus);
      }

      // Upgrade colony tier 1 -> 2 -> 3 (consumes Quantum Relics & credits)
      const relicsBeforeUpgrades = player.cargo.relics;
      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: target.id });
      expect(target.colonyTier).toBe(2);

      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: target.id });
      expect(target.colonyTier).toBe(3);
      expect(player.cargo.relics).toBeLessThan(relicsBeforeUpgrades);

      // Cannot upgrade past tier 3
      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: target.id });
      expect(target.colonyTier).toBe(3);
    });
  });

  describe('Colony Production (V4 Focuses)', () => {
    it('harvests deterministically via ratePerSec whole-number accumulation, rolls purity upgrade chance on level-up, refines alloys, and synthesizes Quantum Relics on Science', () => {
      const state = createInitialGameState(makeFaction(), 2002);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      player.credits = 5000;
      addCargo(player.cargo, 'relics', 10);
      addCargo(player.cargo, 'alloys', 20, 'normal');

      const colony = state.planets[0];

      // 1. Harvesting -> deterministic ratePerSec accumulation generating whole units
      colony.deposits.helium = {
        ratePerSec: 0.5,
        purityRating: 1.0, // 100% upgrade chance for deterministic test
        baseQuality: 'low',
        quality: 'low',
      };
      colony.deposits.silica = {
        ratePerSec: 0.5,
        purityRating: 0.0,
        baseQuality: 'low',
        quality: 'low',
      };
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'harvesting',
      });
      engine.dispatch({
        type: 'toggle_harvest_resource',
        playerId: player.id,
        planetId: colony.id,
        resourceId: 'helium',
      });

      // Lv 1 starts at deposit quality ('low'); 0.5/s * 2.0s = 1 whole unit
      colony.colonyTier = 1;
      colony.stockpile = emptyCargo();
      colony.harvestAccumulators = {};
      for (let i = 0; i < 40; i++) engine.step(0.05); // 2.0s
      expect(getResourceCount(colony.stockpile, 'helium', 'low')).toBeGreaterThanOrEqual(1);
      expect(getResourceCount(colony.stockpile, 'silica')).toBe(0);

      // Upgrading Lv 1 -> Lv 2 rolls purityRating (1.0 -> upgrades Low -> Normal)
      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: colony.id });
      expect(colony.colonyTier).toBe(2);
      expect(colony.deposits.helium.quality).toBe('normal');

      colony.stockpile = emptyCargo();
      colony.harvestAccumulators = {};
      for (let i = 0; i < 40; i++) engine.step(0.05);
      expect(getResourceCount(colony.stockpile, 'helium', 'normal')).toBeGreaterThanOrEqual(1);

      // Upgrading Lv 2 -> Lv 3 rolls purityRating (1.0 -> upgrades Normal -> High)
      engine.dispatch({ type: 'upgrade_colony', playerId: player.id, planetId: colony.id });
      expect(colony.colonyTier).toBe(3);
      expect(colony.deposits.helium.quality).toBe('high');

      colony.stockpile = emptyCargo();
      colony.harvestAccumulators = {};
      for (let i = 0; i < 40; i++) engine.step(0.05);
      expect(getResourceCount(colony.stockpile, 'helium', 'high')).toBeGreaterThanOrEqual(1);

      // 2. Refining -> produces Refined Alloys in stockpile from quality base ores
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'refining',
      });
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'helium', 6, 'high');
      colony.colonyTier = 2; // max quality = normal
      colony.productionTimer = 0;
      for (let i = 0; i < 120; i++) engine.step(0.05);
      expect(getResourceCount(colony.stockpile, 'alloys', 'normal')).toBeGreaterThan(0);

      // 3. Science -> synthesizes Quantum Relics from stored base ores + alloys
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'science',
      });
      colony.colonyTier = 3;
      colony.stockpile = emptyCargo();
      addCargo(colony.stockpile, 'silica', 16, 'high');
      addCargo(colony.stockpile, 'alloys', 8, 'high');
      const relicsBefore = colony.stockpile.relics;
      colony.productionTimer = 0;
      for (let i = 0; i < 500; i++) {
        engine.step(0.05);
        if (colony.stockpile.relics > relicsBefore) break;
      }
      expect(colony.stockpile.relics).toBeGreaterThan(relicsBefore);
    });
  });

  describe('Harvesting -> Refining -> Manufacturing Vault Supply Chain, attack_route & Raids', () => {
    it('routes rated resources into Refining and Manufacturing colony vaults and trades at stations', () => {
      const state = createInitialGameState(makeFaction(), 2003);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.raidCooldown = 9999;
      player.credits = 5000;

      const harvestPlanet = state.planets[0];
      harvestPlanet.focus = 'harvesting';
      harvestPlanet.stockpile = emptyCargo();
      addCargo(harvestPlanet.stockpile, 'silica', 14, 'high');

      const ring1Planets = state.planets.filter(
        (p) => p.id !== harvestPlanet.id && p.ring === 1,
      );
      const refinePlanet = ring1Planets[0];
      refinePlanet.probed = true;
      refinePlanet.discovered = true;
      refinePlanet.owner = 'player';
      refinePlanet.focus = 'refining';
      refinePlanet.colonyTier = 3;
      refinePlanet.stockpile = emptyCargo();

      const mfgPlanet = ring1Planets[1];
      mfgPlanet.probed = true;
      mfgPlanet.discovered = true;
      mfgPlanet.owner = 'player';
      mfgPlanet.focus = 'manufacturing';
      mfgPlanet.stockpile = emptyCargo();

      const station = state.stations[0];
      station.discovered = true;
      state.unlockedTechs.push('col_logistics');

      // 1. Unified trade route (Planet -> Station)
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: harvestPlanet.id,
        toPlanetId: station.id,
        resourceId: 'silica',
      });
      expect(state.routes).toHaveLength(1);
      const tradeRoute = state.routes[0];

      const creditsBeforeTrade = player.credits;
      for (let i = 0; i < 400; i++) {
        engine.step(0.05);
        if (tradeRoute.totalGenerated > 0) break;
      }
      expect(tradeRoute.totalGenerated).toBeGreaterThan(0);
      expect(player.credits).toBeGreaterThan(creditsBeforeTrade);

      // 2. Unified route (Harvesting -> Refining) preserves high quality & produces alloys
      addCargo(harvestPlanet.stockpile, 'silica', 10, 'high');
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: harvestPlanet.id,
        toPlanetId: refinePlanet.id,
        resourceId: 'silica',
      });
      const refiningRoute = state.routes[1];

      for (let i = 0; i < 600; i++) {
        engine.step(0.05);
        if (refiningRoute.totalGenerated > 0) break;
      }
      // Run one smelting cycle after the courier delivers ores (no free fallback before delivery!)
      for (let i = 0; i < 100; i++) {
        engine.step(0.05);
      }
      expect(refinePlanet.supplyBonus).toBeGreaterThanOrEqual(1.0);
      expect(getResourceCount(refinePlanet.stockpile, 'alloys')).toBeGreaterThan(0);

      // 3. Unified route (Refining -> Manufacturing) deposits rated alloys into Mfg Vault
      addCargo(refinePlanet.stockpile, 'alloys', 8, 'high');
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: refinePlanet.id,
        toPlanetId: mfgPlanet.id,
        resourceId: 'alloys',
      });
      const mfgRoute = state.routes[2];

      for (let i = 0; i < 600; i++) {
        engine.step(0.05);
        if (mfgRoute.totalGenerated > 0) break;
      }
      expect(mfgPlanet.supplyBonus).toBeGreaterThanOrEqual(1.25);
      expect(getResourceCount(mfgPlanet.stockpile, 'alloys', 'high')).toBeGreaterThan(0);
    });

    it('distributes stockpiled resources round-robin across multiple destination planets from one source', () => {
      const state = createInitialGameState(makeFaction(), 2019);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.raidCooldown = 9999;
      state.unlockedTechs.push('col_logistics');

      const source = state.planets[0];
      source.focus = 'harvesting';
      source.harvestResources = ['silica'];
      source.stockpile = emptyCargo();
      source.productionTimer = -9999; // pause extra production so stockpile is exact

      const destPlanets = state.planets.filter((p) => p.id !== source.id).slice(0, 2);
      const [destA, destB] = destPlanets;
      for (const p of [destA, destB]) {
        p.probed = true;
        p.discovered = true;
        p.owner = 'player';
        p.focus = 'manufacturing';
        p.stockpile = emptyCargo();
      }
      // Put destA much closer than destB so naive shortest-trip polling would starve destB
      destA.x = source.x + 220;
      destA.y = source.y;
      destB.x = source.x + 650;
      destB.y = source.y;

      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: source.id,
        toPlanetId: destA.id,
        resourceId: 'silica',
      });
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: source.id,
        toPlanetId: destB.id,
        resourceId: 'silica',
      });
      expect(state.routes).toHaveLength(2);

      // Feed batch 1 (2 units = Lv1 haulLimit): goes to routeA first, advancing cursor to routeB.
      // Then feed batch 2 (2 units): even though destA is 3x closer and arrives sooner,
      // strict round-robin reserves batch 2 for routeB so destB is never starved!
      addCargo(source.stockpile, 'silica', 2, 'high');
      const [routeA, routeB] = state.routes;
      for (let i = 0; i < 200; i++) {
        engine.step(0.05);
        if (routeA.totalGenerated > 0) break;
      }
      expect(getResourceCount(destA.stockpile, 'silica', 'high')).toBe(2);
      expect(getResourceCount(destB.stockpile, 'silica', 'high')).toBe(0);

      addCargo(source.stockpile, 'silica', 2, 'high');
      for (let i = 0; i < 400; i++) {
        engine.step(0.05);
        if (routeB.totalGenerated > 0) break;
      }

      // First batch went to routeA, second batch went to routeB (strict round-robin!)
      expect(getResourceCount(destA.stockpile, 'silica', 'high')).toBe(2);
      expect(getResourceCount(destB.stockpile, 'silica', 'high')).toBe(2);
      expect(routeA.totalGenerated).toBe(2);
      expect(routeB.totalGenerated).toBe(2);
    });

    it('spawns a hostile cargo freighter on attack_route and clears route raids via escort or combat', () => {
      const state = createInitialGameState(makeFaction(), 2008);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.raidCooldown = 9999;
      state.unlockedTechs.push('col_logistics');

      const homeworld = state.planets[0];
      const secondPlanet = state.planets.find(
        (p) => p.id !== homeworld.id && p.ring === 1,
      )!;
      secondPlanet.probed = true;
      secondPlanet.discovered = true;
      secondPlanet.owner = 'player';
      secondPlanet.focus = 'refining';

      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: homeworld.id,
        toPlanetId: secondPlanet.id,
        resourceId: 'silica',
      });
      const route = state.routes[0];

      for (let i = 0; i < 30; i++) engine.step(0.05);
      const expectedPos = getRouteCourierPos(state, route)!;

      engine.dispatch({
        type: 'attack_route',
        playerId: player.id,
        routeId: route.id,
      });

      expect(route.disrupted).toBe(true);
      const freighter = state.enemies.find((e) => e.routeRaidId === route.id)!;
      expect(freighter).toBeDefined();
      expect(freighter.kind).toBe('trader');
      expect(freighter.disposition).toBe('hostile');
      expect(freighter.x).toBeCloseTo(expectedPos.x, 3);
      expect(freighter.y).toBeCloseTo(expectedPos.y, 3);
      expect(freighter.stolenCargo.some((c) => c.id === 'silica' && c.amount > 0)).toBe(true);

      // Clear via escort_clear_raid
      player.credits = 1000;
      engine.dispatch({
        type: 'escort_clear_raid',
        playerId: player.id,
        routeId: route.id,
      });
      expect(player.credits).toBe(1000 - ESCORT_CLEAR_COST);
      expect(route.disrupted).toBe(false);
      expect(state.enemies.filter((e) => e.routeRaidId === route.id)).toHaveLength(0);

      // Periodic route raid (reduced probability roll) emits no toast (handled by top banner) and is cleared via combat
      let raidEvents: ReturnType<typeof engine.step> = [];
      for (let attempt = 0; attempt < 30; attempt++) {
        state.raidCooldown = 0.01;
        raidEvents = engine.step(0.05);
        if (state.routes.some((r) => r.disrupted)) break;
      }
      const secondDisrupted = state.routes.find((r) => r.disrupted)!;
      expect(secondDisrupted).toBeDefined();
      expect(raidEvents.every((ev) => !ev.text || ev.suppressToast)).toBe(true);

      const raidEnemies = state.enemies.filter((e) => e.routeRaidId === secondDisrupted.id);
      for (const re of raidEnemies) {
        re.shield = 0;
        re.hp = 5;
        re.x = player.x + 80;
        re.y = player.y;
      }
      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
        if (!secondDisrupted.disrupted) break;
      }
      expect(secondDisrupted.disrupted).toBe(false);
    });
  });

  describe('Single-Queue Global Science Tech Tree & Subspace Relay Warp', () => {
    it('enforces single-queue research, prerequisites, Quantum Relic loss on switch, funding, and Relay Beacon warp', () => {
      const state = createInitialGameState(makeFaction(), 2004);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const sciColony = state.planets[0];
      sciColony.focus = 'science';
      state.activeResearchTechId = null;
      state.activeResearchPlanetId = null;
      player.x = sciColony.x;
      player.y = sciColony.y;
      player.credits = 10000;
      addCargo(player.cargo, 'relics', 25);

      // Cannot target a tech whose prerequisite is not unlocked
      engine.dispatch({
        type: 'set_science_target',
        playerId: player.id,
        planetId: sciColony.id,
        techId: 'col_refining',
      });
      expect(state.activeResearchTechId).toBeNull();
      expect(state.unlockedTechs).not.toContain('col_refining');

      // Start researching col_logistics, deposit 1 relic into progress, then switch -> applied relic is discarded!
      engine.dispatch({
        type: 'set_science_target',
        playerId: player.id,
        planetId: sciColony.id,
        techId: 'col_logistics',
      });
      expect(state.activeResearchTechId).toBe('col_logistics');
      expect(state.activeResearchPlanetId).toBe(sciColony.id);
      engine.dispatch({
        type: 'deposit_colony_cargo',
        playerId: player.id,
        planetId: sciColony.id,
        resourceId: 'relics',
        amount: 1,
      });
      expect(state.techProgress['col_logistics']).toBe(1);

      // Switch to rel_sensors -> col_logistics progress is wiped (applied relics lost)
      engine.dispatch({
        type: 'set_science_target',
        playerId: player.id,
        planetId: sciColony.id,
        techId: 'rel_sensors',
      });
      expect(state.activeResearchTechId).toBe('rel_sensors');
      expect(state.techProgress['col_logistics'] ?? 0).toBe(0);

      // Unlock rel_sensors -> rel_network using Quantum Relics and verify Research Completed banner payload
      let completedBannerTechIds: string[] = [];
      for (const techId of ['rel_sensors', 'rel_network']) {
        engine.dispatch({
          type: 'set_science_target',
          playerId: player.id,
          planetId: sciColony.id,
          techId,
        });
        const events = engine.dispatch({
          type: 'fund_science_research',
          playerId: player.id,
          planetId: sciColony.id,
        });
        const bannerEv = events.find((ev) => ev.researchCompleted?.techId === techId);
        expect(bannerEv).toBeDefined();
        expect(bannerEv?.suppressToast).toBe(true);
        expect(bannerEv?.researchCompleted?.branch).toBe('exploration');
        if (bannerEv?.researchCompleted) {
          completedBannerTechIds.push(bannerEv.researchCompleted.techId);
        }
      }
      expect(completedBannerTechIds).toEqual(['rel_sensors', 'rel_network']);
      expect(state.unlockedTechs).toContain('rel_network');
      expect(state.activeResearchTechId).toBeNull();
      expect(state.activeResearchPlanetId).toBeNull();

      const remotePlanet = state.planets.find((p) => p.ring >= 3)!;
      remotePlanet.owner = 'player';
      remotePlanet.probed = true;
      remotePlanet.hasRelay = false;

      const creditsBeforeRelay = player.credits;
      engine.dispatch({ type: 'build_relay', playerId: player.id, planetId: remotePlanet.id });
      expect(remotePlanet.hasRelay).toBe(true);
      expect(player.credits).toBe(creditsBeforeRelay - RELAY_BUILD_COST);

      player.fuel = 80;
      engine.dispatch({
        type: 'relay_warp',
        playerId: player.id,
        targetLocationId: remotePlanet.id,
      });
      expect(player.fuel).toBe(80 - RELAY_WARP_FUEL_COST);
      expect(Math.hypot(player.x - remotePlanet.x, player.y - remotePlanet.y)).toBeLessThanOrEqual(
        remotePlanet.orbitRadius + 1,
      );
    });
  });

  describe('Full-Sector Victory (18/18)', () => {
    it('sets state.victoryAchieved to true when all 18 planets belong to the player faction', () => {
      const state = createInitialGameState(makeFaction(), 2007);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      for (let i = 0; i < state.planets.length - 1; i++) {
        state.planets[i].owner = 'player';
        state.planets[i].probed = true;
      }
      const lastPlanet = state.planets[state.planets.length - 1];
      lastPlanet.owner = 'neutral';
      lastPlanet.probed = true;

      engine.step(0.05);
      expect(state.victoryAchieved).toBe(false);

      player.credits = 5000;
      addCargo(player.cargo, 'alloys', 30, 'normal');
      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: lastPlanet.id,
        focus: 'science',
      });

      expect(state.planets).toHaveLength(18);
      expect(state.planets.every((p) => p.owner === 'player')).toBe(true);
      expect(state.victoryAchieved).toBe(true);
    });
  });
});
