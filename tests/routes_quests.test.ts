import { describe, expect, it } from 'vitest';
import {
  ESCORT_CLEAR_COST,
  FACTIONS,
  RAW_RESOURCES,
  RELAY_BUILD_COST,
  RELAY_WARP_FUEL_COST,
} from '../src/core/constants';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';

describe('SUNDRIFT Routes, Colonies, Tech, Quests & Victory', () => {
  describe('Probing & Colonization', () => {
    it('progresses launched probes via step, reveals resources, grants RP, and allows colonizing, changing focus, and upgrading tiers', () => {
      const state = createInitialGameState('solstice', 2001);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const target = state.planets.find((p) => p.owner === 'neutral' && !p.probed)!;
      expect(target).toBeDefined();

      const rpBefore = player.researchPoints;
      engine.dispatch({
        type: 'launch_probe',
        playerId: player.id,
        planetId: target.id,
      });
      expect(state.probes).toHaveLength(1);

      // Step until probe arrives
      for (let i = 0; i < 300; i++) {
        engine.step(0.05);
        if (state.probes.length === 0) break;
      }

      expect(state.probes).toHaveLength(0);
      expect(target.probed).toBe(true);
      expect(target.discovered).toBe(true);
      expect(player.researchPoints).toBeGreaterThan(rpBefore);
      expect(
        RAW_RESOURCES.some((r) => target.richness[r] > 0),
      ).toBe(true);

      // Colonize neutral probed world
      player.credits = 2000;
      player.cargo.alloys = 20;
      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: target.id,
        focus: 'extraction',
      });

      expect(target.owner).toBe('solstice');
      expect(target.focus).toBe('extraction');
      expect(target.colonyTier).toBe(1);

      // Switch focus through all 4 options
      for (const focus of ['industrial', 'science', 'culture', 'extraction'] as const) {
        engine.dispatch({
          type: 'set_colony_focus',
          playerId: player.id,
          planetId: target.id,
          focus,
        });
        expect(target.focus).toBe(focus);
      }

      // Upgrade colony tier 1 -> 2 -> 3
      engine.dispatch({
        type: 'upgrade_colony',
        playerId: player.id,
        planetId: target.id,
      });
      expect(target.colonyTier).toBe(2);

      engine.dispatch({
        type: 'upgrade_colony',
        playerId: player.id,
        planetId: target.id,
      });
      expect(target.colonyTier).toBe(3);

      // Cannot upgrade past tier 3
      engine.dispatch({
        type: 'upgrade_colony',
        playerId: player.id,
        planetId: target.id,
      });
      expect(target.colonyTier).toBe(3);
    });
  });

  describe('Colony Production', () => {
    it('generates raw resources on Extraction, Alloys on Industrial, RP on Science, and Credits on Culture colonies', () => {
      const state = createInitialGameState('solstice', 2002);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const colony = state.planets[0];

      // 1. Extraction
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'extraction',
      });
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05); // 4.5s
      const rawProduced = RAW_RESOURCES.reduce(
        (sum, r) => sum + (colony.stockpile[r] ?? 0),
        0,
      );
      expect(rawProduced).toBeGreaterThan(0);

      // 2. Industrial
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'industrial',
      });
      const alloysBefore = colony.stockpile.alloys;
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05);
      expect(colony.stockpile.alloys).toBeGreaterThan(alloysBefore);

      // 3. Science
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'science',
      });
      const rpBefore = player.researchPoints;
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05);
      expect(player.researchPoints).toBeGreaterThan(rpBefore);

      // 4. Culture
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'culture',
      });
      const creditsBefore = player.credits;
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05);
      expect(player.credits).toBeGreaterThan(creditsBefore);
    });
  });

  describe('Trade & Manufacturing Routes + Raids', () => {
    it('moves trade couriers and generates credits, refines manufacturing output, and clears raids via escort or combat', () => {
      const state = createInitialGameState('meridian', 2003);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const homeworld = state.planets[0];
      const secondPlanet = state.planets.find(
        (p) => p.id !== homeworld.id && p.ring === 1,
      )!;
      secondPlanet.probed = true;
      secondPlanet.discovered = true;
      secondPlanet.owner = 'meridian';
      secondPlanet.focus = 'industrial';

      const station = state.stations[0];
      station.discovered = true;

      // Keep raid timer high while testing normal courier runs
      state.raidCooldown = 9999;

      // 1. Trade route
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'trade',
        fromPlanetId: homeworld.id,
        toPlanetId: station.id,
        resourceId: 'aether',
      });
      expect(state.routes).toHaveLength(1);
      const tradeRoute = state.routes[0];

      const creditsBeforeTrade = player.credits;
      for (let i = 0; i < 400; i++) {
        engine.step(0.05);
        if (tradeRoute.totalGenerated > 0) break;
      }
      expect(tradeRoute.courierProgress).toBeGreaterThan(0);
      expect(tradeRoute.totalGenerated).toBeGreaterThan(0);
      expect(player.credits).toBeGreaterThan(creditsBeforeTrade);

      // 2. Manufacturing route
      homeworld.stockpile.silica = 10;
      const alloysBeforeMfg = secondPlanet.stockpile.alloys;
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'manufacturing',
        fromPlanetId: homeworld.id,
        toPlanetId: secondPlanet.id,
        resourceId: 'silica',
      });
      expect(state.routes).toHaveLength(2);
      const mfgRoute = state.routes[1];

      for (let i = 0; i < 500; i++) {
        engine.step(0.05);
        if (mfgRoute.totalGenerated > 0) break;
      }
      expect(mfgRoute.totalGenerated).toBeGreaterThan(0);
      expect(secondPlanet.stockpile.alloys).toBeGreaterThan(alloysBeforeMfg);
      expect(homeworld.stockpile.silica).toBeLessThan(10);

      // 3. Route raid disruption & clearing via escort_clear_raid
      state.raidCooldown = 0.01;
      engine.step(0.05);

      const disruptedRoute = state.routes.find((r) => r.disrupted);
      expect(disruptedRoute).toBeDefined();
      if (!disruptedRoute) return;

      const raiders = state.enemies.filter((e) => e.routeRaidId === disruptedRoute.id);
      expect(raiders.length).toBeGreaterThan(0);

      const progressWhileDisrupted = disruptedRoute.courierProgress;
      engine.step(0.05);
      expect(disruptedRoute.courierProgress).toBe(progressWhileDisrupted);

      player.credits = 1000;
      engine.dispatch({
        type: 'escort_clear_raid',
        playerId: player.id,
        routeId: disruptedRoute.id,
      });

      expect(player.credits).toBe(1000 - ESCORT_CLEAR_COST);
      expect(disruptedRoute.disrupted).toBe(false);
      expect(state.enemies.filter((e) => e.routeRaidId === disruptedRoute.id)).toHaveLength(0);

      engine.step(0.05);
      expect(disruptedRoute.courierProgress).not.toBe(progressWhileDisrupted);

      // 4. Route raid disruption & clearing by destroying raiders in combat
      state.raidCooldown = 0.01;
      engine.step(0.05);

      const secondDisrupted = state.routes.find((r) => r.disrupted);
      expect(secondDisrupted).toBeDefined();
      if (!secondDisrupted) return;

      const raidEnemies = state.enemies.filter((e) => e.routeRaidId === secondDisrupted.id);
      expect(raidEnemies.length).toBeGreaterThan(0);

      // Place player beside raiders with one-shot lethal weapon & low raider HP
      for (const re of raidEnemies) {
        re.hp = 5;
        re.x = player.x + 80;
        re.y = player.y;
      }
      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
        if (!secondDisrupted.disrupted) break;
      }

      expect(secondDisrupted.disrupted).toBe(false);
      expect(state.enemies.filter((e) => e.routeRaidId === secondDisrupted.id)).toHaveLength(0);
    });
  });

  describe('Tech Tree & Subspace Relay Warp', () => {
    it('enforces prerequisites and allows building a Relay Beacon and warping with fuel cost', () => {
      const state = createInitialGameState('solstice', 2004);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      player.researchPoints = 500;
      player.credits = 5000;

      // Cannot unlock rel_network without rel_sensors
      engine.dispatch({
        type: 'unlock_tech',
        playerId: player.id,
        techId: 'rel_network',
      });
      expect(state.unlockedTechs).not.toContain('rel_network');
      expect(player.credits).toBe(5000);

      // Unlock prerequisite rel_sensors first, then rel_network
      engine.dispatch({
        type: 'unlock_tech',
        playerId: player.id,
        techId: 'rel_sensors',
      });
      expect(state.unlockedTechs).toContain('rel_sensors');

      engine.dispatch({
        type: 'unlock_tech',
        playerId: player.id,
        techId: 'rel_network',
      });
      expect(state.unlockedTechs).toContain('rel_network');

      // Build Relay Beacon on a newly owned planet without a relay
      const remotePlanet = state.planets.find((p) => p.ring >= 3)!;
      remotePlanet.owner = 'solstice';
      remotePlanet.probed = true;
      remotePlanet.hasRelay = false;

      const creditsBeforeRelay = player.credits;
      engine.dispatch({
        type: 'build_relay',
        playerId: player.id,
        planetId: remotePlanet.id,
      });

      expect(remotePlanet.hasRelay).toBe(true);
      expect(player.credits).toBe(creditsBeforeRelay - RELAY_BUILD_COST);

      // Execute relay_warp to remotePlanet and verify teleport + fuel spent
      player.fuel = 80;
      const startDist = Math.hypot(player.x - remotePlanet.x, player.y - remotePlanet.y);
      expect(startDist).toBeGreaterThan(500);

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

  describe('Quests & Bounties', () => {
    it('completes an accepted Delivery quest upon delivering required cargo and pays rewards', () => {
      const state = createInitialGameState('solstice', 2005);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      // Refresh quests so we get unaccepted quests and explicitly test accept_quest
      state.quests = [];
      engine.dispatch({ type: 'refresh_quests', playerId: player.id });

      const delivery = state.quests.find((q) => q.kind === 'delivery')!;
      expect(delivery).toBeDefined();
      expect(delivery.accepted).toBe(false);

      engine.dispatch({
        type: 'accept_quest',
        playerId: player.id,
        questId: delivery.id,
      });
      expect(delivery.accepted).toBe(true);

      const target = state.planets.find((p) => p.id === delivery.targetPlanetId)!;
      const resId = delivery.resourceId!;
      const reqAmt = delivery.amountRequired!;

      player.cargo[resId] = reqAmt;
      player.x = target.x + target.orbitRadius * 0.5;
      player.y = target.y;

      const creditsBefore = player.credits;
      const rpBefore = player.researchPoints;

      engine.step(0.05);

      expect(delivery.completed).toBe(true);
      expect(player.cargo[resId]).toBe(0);
      expect(player.credits).toBe(creditsBefore + delivery.rewardCredits);
      expect(player.researchPoints).toBe(rpBefore + delivery.rewardRp);
    });

    it('spawns the named Bounty mini-boss when approaching its target planet and awards Rare/Relic part + credits on defeat', () => {
      const state = createInitialGameState('vesper', 2006);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const bounty = state.quests.find((q) => q.kind === 'bounty')!;
      expect(bounty).toBeDefined();

      engine.dispatch({
        type: 'accept_quest',
        playerId: player.id,
        questId: bounty.id,
      });
      expect(bounty.accepted).toBe(true);

      const target = state.planets.find((p) => p.id === bounty.targetPlanetId)!;
      // Approach target planet within spawn radius (<= 550)
      player.x = target.x + 250;
      player.y = target.y;

      engine.step(0.05);

      expect(bounty.bountySpawned).toBe(true);
      const boss = state.enemies.find((e) => e.bountyQuestId === bounty.id);
      expect(boss).toBeDefined();
      if (!boss) return;

      expect(boss.kind).toBe('bounty');
      expect(boss.name).toBe(bounty.bountyTargetName);

      // Move boss close to player and make killable within a short combat exchange
      boss.x = player.x + 80;
      boss.y = player.y;
      boss.hp = 12;
      boss.fireCooldown = 99;

      const creditsBefore = player.credits;
      const invBefore = player.inventory.length;
      const bountiesBefore = player.stats.bountiesClaimed;

      for (let i = 0; i < 40; i++) {
        engine.step(0.05);
        if (bounty.completed) break;
      }

      expect(bounty.completed).toBe(true);
      expect(player.stats.bountiesClaimed).toBe(bountiesBefore + 1);
      const expectedCredits = Math.round(
        bounty.rewardCredits * FACTIONS.vesper.bountyRewardMult,
      );
      expect(player.credits).toBeGreaterThanOrEqual(creditsBefore + expectedCredits);
      expect(player.inventory.length).toBeGreaterThan(invBefore);
      expect(
        player.inventory.some(
          (p) => p.rarity === bounty.rewardPartRarity || p.rarity === 'rare' || p.rarity === 'relic',
        ),
      ).toBe(true);
    });
  });

  describe('Victory Condition', () => {
    it('sets state.victoryAchieved to true when all 18 planets belong to the player faction', () => {
      const state = createInitialGameState('solstice', 2007);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      // Own 17 of 18 planets, leave 1 neutral probed world
      for (let i = 0; i < state.planets.length - 1; i++) {
        state.planets[i].owner = player.faction;
        state.planets[i].probed = true;
      }
      const lastPlanet = state.planets[state.planets.length - 1];
      lastPlanet.owner = 'neutral';
      lastPlanet.probed = true;

      engine.step(0.05);
      expect(state.victoryAchieved).toBe(false);

      player.credits = 5000;
      player.cargo.alloys = 30;
      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: lastPlanet.id,
        focus: 'culture',
      });

      expect(state.planets.every((p) => p.owner === player.faction)).toBe(true);
      expect(state.victoryAchieved).toBe(true);
    });
  });
});
