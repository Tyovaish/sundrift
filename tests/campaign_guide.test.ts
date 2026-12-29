import { describe, expect, it } from 'vitest';
import { addCargo, createPlayerFaction } from '../src/core/constants';
import {
  getCampaignGuide,
  getColonyAlerts,
  getNearestUnchartedBearing,
  getRingProgress,
  getUnchartedSignalArcs,
} from '../src/sim/campaignGuide';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import { areRoutesUnlocked, getMaxRoutes } from '../src/sim/routes';

function makeFaction() {
  return createPlayerFaction('Helios Vanguard', 'sunburst');
}

describe('Research-Gated Trade Routes & Campaign Direction', () => {
  it('locks trade routes until Automated Logistics is researched and scales active route capacity via science research', () => {
    const state = createInitialGameState(makeFaction(), 5050);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    const home = state.planets[0];
    const station = state.stations[0];
    station.discovered = true;

    // Campaign start: 0 routes allowed, create_route rejected
    expect(areRoutesUnlocked(state)).toBe(false);
    expect(getMaxRoutes(state)).toBe(0);
    engine.dispatch({
      type: 'create_route',
      playerId: player.id,
      fromPlanetId: home.id,
      toPlanetId: station.id,
      resourceId: 'silica',
    });
    expect(state.routes).toHaveLength(0);

    // Even unlocking rel_convoys alone cannot bypass Automated Logistics unlock gate
    state.unlockedTechs.push('rel_convoys');
    expect(areRoutesUnlocked(state)).toBe(false);
    expect(getMaxRoutes(state)).toBe(0);
    state.unlockedTechs = [];

    // Research Automated Logistics via Science Colony -> unlocks 3 routes
    const sciWorld = state.planets.find((p) => p.id !== home.id && p.ring === 1)!;
    sciWorld.owner = 'player';
    sciWorld.probed = true;
    sciWorld.discovered = true;
    sciWorld.focus = 'science';
    player.x = sciWorld.x;
    player.y = sciWorld.y;
    addCargo(player.cargo, 'relics', 25);

    engine.dispatch({
      type: 'set_science_branch',
      playerId: player.id,
      planetId: sciWorld.id,
      branch: 'colony',
    });
    engine.dispatch({
      type: 'set_science_target',
      playerId: player.id,
      planetId: sciWorld.id,
      techId: 'col_logistics',
    });
    engine.dispatch({
      type: 'fund_science_research',
      playerId: player.id,
      planetId: sciWorld.id,
    });

    expect(areRoutesUnlocked(state)).toBe(true);
    expect(getMaxRoutes(state)).toBe(3);

    // Route creation now succeeds
    engine.dispatch({
      type: 'create_route',
      playerId: player.id,
      fromPlanetId: home.id,
      toPlanetId: station.id,
      resourceId: 'silica',
    });
    expect(state.routes).toHaveLength(1);

    // Sector Freight Grid (+2 -> 5), Catalytic Refineries (+2 -> 7), Long-Haul Convoys (+3 -> 10)
    state.unlockedTechs.push('col_freight_grid');
    expect(getMaxRoutes(state)).toBe(5);
    state.unlockedTechs.push('col_refining');
    expect(getMaxRoutes(state)).toBe(7);
    state.unlockedTechs.push('rel_convoys');
    expect(getMaxRoutes(state)).toBe(10);
  });

  it('tracks per-ring progress, colony alerts, and advances Campaign Acts I through IV cleanly', () => {
    const state = createInitialGameState(makeFaction(), 6060);
    const rings = getRingProgress(state);
    expect(rings).toHaveLength(4);
    expect(rings[0].total).toBe(4);
    expect(rings[0].owned).toBe(1);
    expect(rings[0].complete).toBe(false);

    const startGuide = getCampaignGuide(state);
    expect(startGuide.currentAct).toBe(1);
    expect(startGuide.ownedCount).toBe(1);
    expect(startGuide.totalCount).toBe(18);
    expect(startGuide.nextDirective.headline.length).toBeGreaterThan(0);

    // Stalled colonies surface actionable alerts
    const p2 = state.planets.find((p) => p.ring === 1 && p.owner !== 'player')!;
    p2.owner = 'player';
    p2.probed = true;
    p2.discovered = true;
    p2.focus = 'harvesting';
    p2.harvestResources = [];
    const alerts = getColonyAlerts(state);
    expect(alerts.some((a) => a.planetId === p2.id && a.kind === 'no_harvest_ore')).toBe(true);
    expect(getCampaignGuide(state).nextDirective.targetLocationId).toBe(p2.id);

    // Resolve harvest ore and switch to Science with no branch -> flags no_science_branch
    p2.focus = 'science';
    p2.scienceBranch = null;
    expect(getColonyAlerts(state).some((a) => a.planetId === p2.id && a.kind === 'no_science_branch')).toBe(true);

    // Complete Ring 1 -> advances to Act II
    for (const p of state.planets) {
      if (p.ring === 1) {
        p.owner = 'player';
        p.discovered = true;
        p.probed = true;
        p.focus = p.id === p2.id ? 'science' : 'harvesting';
        if (p.focus === 'harvesting' && p.harvestResources.length === 0) {
          p.harvestResources = ['silica'];
        }
        if (p.focus === 'science') {
          p.scienceBranch = 'colony';
          p.scienceTargetTechId = 'col_logistics';
        }
      }
    }
    const act2Guide = getCampaignGuide(state);
    expect(act2Guide.currentAct).toBe(2);
    expect(act2Guide.rings[0].complete).toBe(true);

    // Unite all 18 worlds -> Victory directive
    for (const p of state.planets) {
      p.owner = 'player';
      p.discovered = true;
      p.probed = true;
    }
    state.victoryAchieved = true;
    const winGuide = getCampaignGuide(state);
    expect(winGuide.nextDirective.id).toBe('victory_endless');
  });

  it('produces deterministic Uncharted Signal Arcs covering true planet angles and clears bearings once discovered', () => {
    const state = createInitialGameState(makeFaction(), 7070);
    const player = state.players[state.localPlayerId];

    // Ring 1 has 2 undiscovered planets initially -> arcs should exist and cover true planet angles
    const arcs = getUnchartedSignalArcs(state);
    expect(arcs.length).toBeGreaterThan(0);
    for (const arc of arcs) {
      const planet = state.planets.find((p) => p.id === arc.planetId)!;
      expect(planet.discovered).toBe(false);
      const trueAngle = Math.atan2(planet.y, planet.x);
      let diff = Math.abs(arc.centerAngle - trueAngle);
      if (diff > Math.PI) diff = Math.PI * 2 - diff;
      expect(diff).toBeLessThanOrEqual(arc.arcSpan * 0.5);
    }

    const bearing = getNearestUnchartedBearing(state, player, 1);
    expect(bearing).not.toBeNull();
    expect(bearing!.ring).toBe(1);

    // Discovering all planets removes all arcs and returns null bearing
    for (const p of state.planets) {
      p.discovered = true;
    }
    expect(getUnchartedSignalArcs(state)).toHaveLength(0);
    expect(getNearestUnchartedBearing(state, player)).toBeNull();
  });
});
