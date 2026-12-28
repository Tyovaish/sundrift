import { describe, expect, it } from 'vitest';
import {
  ESCORT_CLEAR_COST,
  FACTIONS,
  RAW_RESOURCES,
  RELAY_BUILD_COST,
  RELAY_WARP_FUEL_COST,
} from '../src/core/constants';
import { getProbeCost } from '../src/sim/colonies';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import { getRouteCourierPos } from '../src/sim/routes';

describe('SUNDRIFT V2 Routes, Colonies, Tech, Quests & Victory', () => {
  describe('Probing & Colonization', () => {
    it('deducts paid probe cost, progresses launched probes via step, reveals resources, grants RP, and supports all 4 V2 focuses & tier upgrades', () => {
      const state = createInitialGameState('solstice', 2001);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const target = state.planets.find((p) => p.owner === 'neutral' && !p.probed)!;
      expect(target).toBeDefined();

      const rpBefore = player.researchPoints;
      const creditsBefore = player.credits;
      const probeCost = getProbeCost('solstice');
      expect(probeCost).toBeGreaterThan(0);

      engine.dispatch({
        type: 'launch_probe',
        playerId: player.id,
        planetId: target.id,
      });
      expect(state.probes).toHaveLength(1);
      expect(player.credits).toBe(creditsBefore - probeCost);

      // Step until probe arrives
      for (let i = 0; i < 300; i++) {
        engine.step(0.05);
        if (state.probes.length === 0) break;
      }

      expect(state.probes).toHaveLength(0);
      expect(target.probed).toBe(true);
      expect(target.discovered).toBe(true);
      expect(player.researchPoints).toBeGreaterThan(rpBefore);
      expect(RAW_RESOURCES.some((r) => target.richness[r] > 0)).toBe(true);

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

      // Switch focus through all 4 V2 options
      for (const focus of ['refining', 'science', 'manufacturing', 'extraction'] as const) {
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

  describe('Colony Production (V2 Focuses)', () => {
    it('collects raw ores on Extraction, produces Alloys on Refining, generates RP & Relics on Science, and stocks equipment on Manufacturing', () => {
      const state = createInitialGameState('solstice', 2002);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      const colony = state.planets[0];

      // 1. Extraction -> raw ores in stockpile
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'extraction',
      });
      colony.stockpile.silica = 0;
      colony.stockpile.helium = 0;
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05); // 4.5s
      const rawProduced = RAW_RESOURCES.reduce(
        (sum, r) => sum + (colony.stockpile[r] ?? 0),
        0,
      );
      expect(rawProduced).toBeGreaterThan(0);

      // 2. Refining -> Refined Alloys in stockpile
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'refining',
      });
      const alloysBefore = colony.stockpile.alloys;
      colony.productionTimer = 0;
      for (let i = 0; i < 90; i++) engine.step(0.05);
      expect(colony.stockpile.alloys).toBeGreaterThan(alloysBefore);

      // 3. Science -> Research Points & Quantum Relics
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'science',
      });
      colony.colonyTier = 3;
      const rpBefore = player.researchPoints;
      const relicsBefore = colony.stockpile.relics;
      colony.productionTimer = 0;
      for (let i = 0; i < 500; i++) {
        engine.step(0.05); // 25s across multiple 4s science ticks
        if (player.researchPoints > rpBefore && colony.stockpile.relics > relicsBefore) {
          break;
        }
      }
      expect(player.researchPoints).toBeGreaterThan(rpBefore);
      expect(colony.stockpile.relics).toBeGreaterThan(relicsBefore);

      // 4. Manufacturing -> stocks weapons/ship equipment into planet.shopParts
      engine.dispatch({
        type: 'set_colony_focus',
        playerId: player.id,
        planetId: colony.id,
        focus: 'manufacturing',
      });
      colony.shopParts = [];
      colony.craftTimer = 0;
      for (let i = 0; i < 700; i++) {
        engine.step(0.05); // up to 35s (> 32s craftPeriod)
        if (colony.shopParts.length > 0) break;
      }
      expect(colony.shopParts.length).toBeGreaterThan(0);
      expect(colony.shopParts[0].energyCost).toBeGreaterThan(0);
    });
  });

  describe('Extraction -> Refining -> Manufacturing Supply Chain, attack_route & Raids', () => {
    it('boosts target supplyBonus, alloys, and credits along Extraction -> Refining -> Manufacturing routes and supports trade routes', () => {
      const state = createInitialGameState('meridian', 2003);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.raidCooldown = 9999;

      const extractPlanet = state.planets[0];
      extractPlanet.focus = 'extraction';
      extractPlanet.stockpile.silica = 12;

      const ring1Planets = state.planets.filter(
        (p) => p.id !== extractPlanet.id && p.ring === 1,
      );
      const refinePlanet = ring1Planets[0];
      refinePlanet.probed = true;
      refinePlanet.discovered = true;
      refinePlanet.owner = 'meridian';
      refinePlanet.focus = 'refining';
      refinePlanet.stockpile.alloys = 0;

      const mfgPlanet = ring1Planets[1];
      mfgPlanet.probed = true;
      mfgPlanet.discovered = true;
      mfgPlanet.owner = 'meridian';
      mfgPlanet.focus = 'manufacturing';

      const station = state.stations[0];
      station.discovered = true;

      // 1. Trade route (Planet -> Station)
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'trade',
        fromPlanetId: extractPlanet.id,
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
      expect(tradeRoute.totalGenerated).toBeGreaterThan(0);
      expect(player.credits).toBeGreaterThan(creditsBeforeTrade);

      // 2. Refining route (Extraction -> Refining)
      extractPlanet.stockpile.silica = 12;
      refinePlanet.stockpile.alloys = 0;
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'refining',
        fromPlanetId: extractPlanet.id,
        toPlanetId: refinePlanet.id,
        resourceId: 'silica',
      });
      expect(state.routes).toHaveLength(2);
      const refiningRoute = state.routes[1];

      const creditsBeforeRefining = player.credits;
      let silicaJustBeforeArrival = extractPlanet.stockpile.silica;
      for (let i = 0; i < 600; i++) {
        silicaJustBeforeArrival = extractPlanet.stockpile.silica;
        extractPlanet.productionTimer = 0;
        engine.step(0.05);
        if (refiningRoute.totalGenerated > 0) break;
      }
      expect(refinePlanet.supplyBonus).toBeGreaterThanOrEqual(1.0);
      expect(refiningRoute.totalGenerated).toBeGreaterThan(0);
      expect(refinePlanet.stockpile.alloys).toBeGreaterThan(0);
      expect(extractPlanet.stockpile.silica).toBe(silicaJustBeforeArrival - 2);
      expect(player.credits).toBeGreaterThan(creditsBeforeRefining);

      // 3. Manufacturing route (Refining -> Manufacturing)
      refinePlanet.stockpile.alloys = Math.max(refinePlanet.stockpile.alloys, 6);
      const creditsBeforeMfg = player.credits;
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'manufacturing',
        fromPlanetId: refinePlanet.id,
        toPlanetId: mfgPlanet.id,
        resourceId: 'alloys',
      });
      expect(state.routes).toHaveLength(3);
      const mfgRoute = state.routes[2];

      let alloysJustBeforeArrival = refinePlanet.stockpile.alloys;
      for (let i = 0; i < 600; i++) {
        alloysJustBeforeArrival = refinePlanet.stockpile.alloys;
        refinePlanet.productionTimer = 0;
        engine.step(0.05);
        if (mfgRoute.totalGenerated > 0) break;
      }
      expect(mfgPlanet.supplyBonus).toBeGreaterThanOrEqual(1.25);
      expect(mfgRoute.totalGenerated).toBeGreaterThan(0);
      expect(refinePlanet.stockpile.alloys).toBe(alloysJustBeforeArrival - 2);
      expect(player.credits).toBeGreaterThan(creditsBeforeMfg);
    });

    it('spawns a hostile cargo freighter at courier position on attack_route, and clears route raids via escort or combat', () => {
      const state = createInitialGameState('meridian', 2008);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.raidCooldown = 9999;

      const homeworld = state.planets[0];
      const secondPlanet = state.planets.find(
        (p) => p.id !== homeworld.id && p.ring === 1,
      )!;
      secondPlanet.probed = true;
      secondPlanet.discovered = true;
      secondPlanet.owner = 'meridian';
      secondPlanet.focus = 'refining';

      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        kind: 'refining',
        fromPlanetId: homeworld.id,
        toPlanetId: secondPlanet.id,
        resourceId: 'silica',
      });
      const route = state.routes[0];

      // Advance courier partway along the route
      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
      }
      const expectedPos = getRouteCourierPos(state, route)!;

      // 1. Dispatch attack_route
      engine.dispatch({
        type: 'attack_route',
        playerId: player.id,
        routeId: route.id,
      });

      expect(route.disrupted).toBe(true);
      const freighter = state.enemies.find((e) => e.routeRaidId === route.id);
      expect(freighter).toBeDefined();
      if (!freighter) return;

      expect(freighter.kind).toBe('trader');
      expect(freighter.disposition).toBe('hostile');
      expect(freighter.provoked).toBe(true);
      expect(freighter.x).toBeCloseTo(expectedPos.x, 3);
      expect(freighter.y).toBeCloseTo(expectedPos.y, 3);
      expect(freighter.stolenCargo.silica).toBeGreaterThan(0);
      expect(player.input.focusEnemyId).toBe(freighter.id);

      // Clear via escort_clear_raid
      const progressWhileDisrupted = route.courierProgress;
      engine.step(0.05);
      expect(route.courierProgress).toBe(progressWhileDisrupted);

      player.credits = 1000;
      engine.dispatch({
        type: 'escort_clear_raid',
        playerId: player.id,
        routeId: route.id,
      });

      expect(player.credits).toBe(1000 - ESCORT_CLEAR_COST);
      expect(route.disrupted).toBe(false);
      expect(state.enemies.filter((e) => e.routeRaidId === route.id)).toHaveLength(0);

      engine.step(0.05);
      expect(route.courierProgress).not.toBe(progressWhileDisrupted);

      // 2. Periodic route raid disruption & clearing by destroying raiders in combat
      state.raidCooldown = 0.01;
      engine.step(0.05);

      const secondDisrupted = state.routes.find((r) => r.disrupted);
      expect(secondDisrupted).toBeDefined();
      if (!secondDisrupted) return;

      const raidEnemies = state.enemies.filter((e) => e.routeRaidId === secondDisrupted.id);
      expect(raidEnemies.length).toBeGreaterThan(0);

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
      expect(state.enemies.filter((e) => e.routeRaidId === secondDisrupted.id)).toHaveLength(0);
    });
  });

  describe('Tech Tree (V2 Nodes) & Subspace Relay Warp', () => {
    it('enforces prerequisites for col_refining, col_manufacturing, and rel_network, and supports Relay Beacon warp', () => {
      const state = createInitialGameState('solstice', 2004);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

      player.researchPoints = 1000;
      player.credits = 10000;

      // Cannot unlock V2 colony branch or relay nodes without prerequisites
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_refining' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_manufacturing' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'rel_network' });
      expect(state.unlockedTechs).not.toContain('col_refining');
      expect(state.unlockedTechs).not.toContain('col_manufacturing');
      expect(state.unlockedTechs).not.toContain('rel_network');
      expect(player.credits).toBe(10000);

      // Unlock Colony V2 chain: col_drills -> col_logistics -> col_refining, and col_defense -> col_manufacturing
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_drills' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_logistics' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_refining' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_defense' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'col_manufacturing' });
      expect(state.unlockedTechs).toContain('col_refining');
      expect(state.unlockedTechs).toContain('col_manufacturing');

      // Unlock rel_sensors -> rel_network
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'rel_sensors' });
      engine.dispatch({ type: 'unlock_tech', playerId: player.id, techId: 'rel_network' });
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

  describe('Quests & Named Bounties', () => {
    it('completes an accepted Delivery quest upon delivering required cargo and pays rewards', () => {
      const state = createInitialGameState('solstice', 2005);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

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

    it('spawns the shielded named Bounty mini-boss when approaching its target planet and awards Rare/Relic part + credits on defeat', () => {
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
      player.x = target.x + 250;
      player.y = target.y;

      engine.step(0.05);

      expect(bounty.bountySpawned).toBe(true);
      const boss = state.enemies.find((e) => e.bountyQuestId === bounty.id);
      expect(boss).toBeDefined();
      if (!boss) return;

      expect(boss.kind).toBe('bounty');
      expect(boss.name).toBe(bounty.bountyTargetName);
      expect(boss.maxShield).toBeGreaterThan(0);
      expect(boss.shield).toBe(boss.maxShield);

      // Verify boss shield absorbs initial damage before HP, then finish off
      boss.x = player.x + 80;
      boss.y = player.y;
      boss.fireCooldown = 99;
      const bossStartHp = boss.hp;
      for (let i = 0; i < 15; i++) {
        engine.step(0.05);
        if (boss.shield < boss.maxShield) break;
      }
      expect(boss.shield).toBeLessThan(boss.maxShield);
      expect(boss.hp).toBe(bossStartHp);

      boss.shield = 0;
      boss.hp = 12;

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

  describe('Full-Sector Victory (18/18)', () => {
    it('sets state.victoryAchieved to true when all 18 planets belong to the player faction', () => {
      const state = createInitialGameState('solstice', 2007);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];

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
        focus: 'science',
      });

      expect(state.planets).toHaveLength(18);
      expect(state.planets.every((p) => p.owner === player.faction)).toBe(true);
      expect(state.victoryAchieved).toBe(true);
    });
  });
});
