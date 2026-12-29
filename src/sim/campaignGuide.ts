import {
  getCargoUsed,
  getRequiredRingTech,
  getResourceCount,
  TECH_TREE,
} from '../core/constants';
import type { GameState, PlayerShip } from '../core/types';
import { getColonizeCost, getColonyStorageCap, getProbeCost } from './colonies';
import { areRoutesUnlocked, getMaxRoutes } from './routes';
import { getAvailableTechs, getTechProgress } from './techTree';

export interface RingProgress {
  ring: number;
  total: number;
  discovered: number;
  probed: number;
  owned: number;
  neutralDiscovered: number;
  banditDiscovered: number;
  undiscoveredCount: number;
  complete: boolean;
}

export type ColonyAlertKind =
  | 'no_harvest_ore'
  | 'no_science_tech'
  | 'vault_full';

export interface ColonyAlert {
  planetId: string;
  planetName: string;
  kind: ColonyAlertKind;
  label: string;
  detail: string;
}

export type DirectiveActionKind =
  | 'waypoint'
  | 'open_map'
  | 'open_routes'
  | 'open_tech'
  | 'open_events';

export interface CampaignDirective {
  id: string;
  act: number;
  headline: string;
  detail: string;
  ctaLabel: string;
  actionKind: DirectiveActionKind;
  targetLocationId?: string;
  targetRing?: number;
}

export interface CampaignGuideSummary {
  currentAct: number;
  actTitle: string;
  actSubtitle: string;
  ownedCount: number;
  totalCount: number;
  discoveredCount: number;
  rings: RingProgress[];
  alerts: ColonyAlert[];
  nextDirective: CampaignDirective;
}

const ACT_META: Record<number, { title: string; subtitle: string }> = {
  1: {
    title: 'Act I · Inner Frontier',
    subtitle: 'Establish Harvesting, Refining & Science, unlock Automated Logistics, and secure Ring 1.',
  },
  2: {
    title: 'Act II · Mid-Rim Expansion',
    subtitle: 'Research Ring 2 Shielding, upgrade ship hardpoints & gear, clear Raider Holdouts, and unite Ring 2.',
  },
  3: {
    title: 'Act III · Deep Frontier Assault',
    subtitle: 'Research Ring 3 Shielding and expand Science-backed convoys to break Ring 3 fortifications.',
  },
  4: {
    title: 'Act IV · Outer Rim Unification',
    subtitle: 'Research Ring 4 Shielding and conquer the final outer worlds to unify all 18 planets.',
  },
};

function getLocalPlayer(state: GameState): PlayerShip | undefined {
  return state.players[state.localPlayerId] ?? Object.values(state.players)[0];
}

function nearestTo<T extends { x: number; y: number }>(
  list: T[],
  refX: number,
  refY: number,
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const item of list) {
    const d = Math.hypot(item.x - refX, item.y - refY);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

export function getRingProgress(state: GameState): RingProgress[] {
  const result: RingProgress[] = [];
  for (let ring = 1; ring <= 4; ring++) {
    const inRing = state.planets.filter((p) => p.ring === ring);
    const discovered = inRing.filter((p) => p.discovered).length;
    const probed = inRing.filter((p) => p.probed).length;
    const owned = inRing.filter((p) => p.owner === 'player').length;
    const neutralDiscovered = inRing.filter(
      (p) => p.discovered && p.owner === 'neutral',
    ).length;
    const banditDiscovered = inRing.filter(
      (p) => p.discovered && p.owner === 'bandit',
    ).length;
    const total = inRing.length;
    const undiscoveredCount = Math.max(0, total - discovered);
    result.push({
      ring,
      total,
      discovered,
      probed,
      owned,
      neutralDiscovered,
      banditDiscovered,
      undiscoveredCount,
      complete: total > 0 && owned >= total,
    });
  }
  return result;
}

export function getColonyAlerts(state: GameState): ColonyAlert[] {
  const alerts: ColonyAlert[] = [];
  const availableTechs = getAvailableTechs(state);
  let flaggedIdleScience = false;

  for (const p of state.planets) {
    if (p.owner !== 'player') continue;

    if (p.focus === 'harvesting' && (!p.harvestResources || p.harvestResources.length === 0)) {
      alerts.push({
        planetId: p.id,
        planetName: p.name,
        kind: 'no_harvest_ore',
        label: 'No Ore Selected',
        detail: `Dock at ${p.name} and choose a harvest ore in the Colony tab to start mining.`,
      });
      continue;
    }

    if (p.focus === 'science' && !state.activeResearchTechId && !flaggedIdleScience && availableTechs.length > 0) {
      flaggedIdleScience = true;
      alerts.push({
        planetId: p.id,
        planetName: p.name,
        kind: 'no_science_tech',
        label: 'Idle Research Lab',
        detail: `Dock at ${p.name} and schedule the next technology to research.`,
      });
      continue;
    }

    const cap = getColonyStorageCap(state, p);
    const used = getCargoUsed(p.stockpile);
    if (p.focus === 'harvesting' && used >= cap) {
      alerts.push({
        planetId: p.id,
        planetName: p.name,
        kind: 'vault_full',
        label: 'Vault Full',
        detail: `${p.name} storage is full (${used}/${cap}) — extract cargo or connect a Trade Route.`,
      });
    }
  }
  return alerts;
}

function getRingShieldDirective(
  state: GameState,
  ring: number,
  act: number,
): CampaignDirective | null {
  const reqTechId = getRequiredRingTech(ring);
  if (!reqTechId || state.unlockedTechs.includes(reqTechId)) return null;
  const node = TECH_TREE.find((t) => t.id === reqTechId);
  const cost = node?.costRelics ?? 3;
  const prog = getTechProgress(state, reqTechId);
  const sciColony = state.planets.find(
    (p) => p.owner === 'player' && p.focus === 'science',
  );
  return {
    id: `ring_tech_${reqTechId}`,
    act,
    headline: `Research ${node?.name ?? `Ring ${ring} Drive`} (${prog}/${cost} QRL)`,
    detail: sciColony
      ? `Dock at ${sciColony.name} to research ${node?.name ?? `Ring ${ring} shielding`} before entering Ring ${ring} — unshielded hulls take continuous radiation damage.`
      : `Establish a Science colony and research ${node?.name ?? `Ring ${ring} shielding`} before entering Ring ${ring}.`,
    ctaLabel: sciColony ? 'Track Lab' : 'Tech Tree',
    actionKind: sciColony ? 'waypoint' : 'open_tech',
    targetLocationId: sciColony?.id,
    targetRing: ring,
  };
}

function getRingExpansionDirective(
  state: GameState,
  player: PlayerShip | undefined,
  ring: number,
  act: number,
  suggestedFocusNote?: string,
): CampaignDirective | null {
  const refX = player?.x ?? 0;
  const refY = player?.y ?? 0;
  const inRing = state.planets.filter((p) => p.ring === ring);

  // 1. Discovered neutral worlds in this ring (unprobed or ready to colonize)
  const neutralDiscovered = inRing.filter((p) => p.discovered && p.owner === 'neutral');
  const nearestNeutral = nearestTo(neutralDiscovered, refX, refY);
  if (nearestNeutral) {
    if (!nearestNeutral.probed) {
      const probeCost = getProbeCost();
      return {
        id: `probe_${nearestNeutral.id}`,
        act,
        headline: `Probe ${nearestNeutral.name} (R${ring})`,
        detail: `Fly into orbit and launch a Survey Probe (${probeCost} CR) to reveal deposits and colonization options.`,
        ctaLabel: 'Track',
        actionKind: 'waypoint',
        targetLocationId: nearestNeutral.id,
        targetRing: ring,
      };
    }

    const colCost = getColonizeCost(nearestNeutral);
    const alloysHeld = player ? getResourceCount(player.cargo, 'alloys') : 0;
    const creditsHeld = player?.credits ?? 0;
    const needsAlloys = colCost.alloys > 0 && alloysHeld < colCost.alloys;
    const needsCredits = creditsHeld < colCost.credits;

    if (needsAlloys) {
      const refiningColony = state.planets.find(
        (p) => p.owner === 'player' && p.focus === 'refining',
      );
      if (refiningColony) {
        return {
          id: `gather_alloys_${nearestNeutral.id}`,
          act,
          headline: `Gather ${colCost.alloys} Alloys for ${nearestNeutral.name}`,
          detail: `Collect Refined Alloys from ${refiningColony.name} (or buy at a Trade Station) to colonize Ring ${ring} worlds.`,
          ctaLabel: 'Track Refinery',
          actionKind: 'waypoint',
          targetLocationId: refiningColony.id,
          targetRing: ring,
        };
      }
      const station = state.stations.find((s) => s.discovered);
      return {
        id: `need_alloys_${nearestNeutral.id}`,
        act,
        headline: `Get ${colCost.alloys} Alloys for Ring ${ring}`,
        detail: `Smelt ores at a Refining colony or purchase Alloys at ${station?.name ?? 'a Trade Station'} to colonize ${nearestNeutral.name}.`,
        ctaLabel: station ? 'Track Station' : 'Star Map',
        actionKind: station ? 'waypoint' : 'open_map',
        targetLocationId: station?.id,
        targetRing: ring,
      };
    }

    if (needsCredits) {
      const station = state.stations.find((s) => s.discovered);
      return {
        id: `earn_cr_${nearestNeutral.id}`,
        act,
        headline: `Earn ${colCost.credits} CR to colonize ${nearestNeutral.name}`,
        detail: `Extract colony ore and sell at ${station?.name ?? 'a Trade Station'}, or investigate a Frontier Event.`,
        ctaLabel: station ? 'Track Station' : 'Events',
        actionKind: station ? 'waypoint' : 'open_events',
        targetLocationId: station?.id,
        targetRing: ring,
      };
    }

    return {
      id: `colonize_${nearestNeutral.id}`,
      act,
      headline: `Colonize ${nearestNeutral.name} (R${ring})`,
      detail:
        suggestedFocusNote ??
        `Dock at ${nearestNeutral.name} (${colCost.credits} CR${colCost.alloys > 0 ? ` + ${colCost.alloys} Alloys` : ''}) to expand your frontier.`,
      ctaLabel: 'Track',
      actionKind: 'waypoint',
      targetLocationId: nearestNeutral.id,
      targetRing: ring,
    };
  }

  // 2. Discovered Raider Holdouts in this ring
  const holdouts = inRing.filter((p) => p.discovered && p.owner === 'bandit');
  const nearestHoldout = nearestTo(holdouts, refX, refY);
  if (nearestHoldout) {
    const defeated = nearestHoldout.defenseHp <= 0;
    return {
      id: defeated ? `claim_${nearestHoldout.id}` : `siege_${nearestHoldout.id}`,
      act,
      headline: defeated
        ? `Colonize Liberated ${nearestHoldout.name} (R${ring})`
        : `Siege Raider Holdout: ${nearestHoldout.name} (R${ring})`,
      detail: defeated
        ? `Orbital defenses are down — dock to probe & colonize ${nearestHoldout.name}.`
        : `Destroy orbital turrets & garrisons around ${nearestHoldout.name} to claim Ring ${ring}.`,
      ctaLabel: 'Track',
      actionKind: 'waypoint',
      targetLocationId: nearestHoldout.id,
      targetRing: ring,
    };
  }

  // 3. Undiscovered worlds in this ring -> set direct ? waypoint to nearest uncharted planet
  const undiscovered = inRing.filter((p) => !p.discovered);
  const nearestUncharted = nearestTo(undiscovered, refX, refY);
  if (nearestUncharted) {
    return {
      id: `explore_ring_${ring}`,
      act,
      headline: `Explore Ring ${ring} (${undiscovered.length} ? uncharted world${undiscovered.length > 1 ? 's' : ''})`,
      detail: `Track the nearest ? signal in Ring ${ring} to uncover uncharted worlds.`,
      ctaLabel: 'Track',
      actionKind: 'waypoint',
      targetLocationId: nearestUncharted.id,
      targetRing: ring,
    };
  }

  return null;
}

/**
 * Checks whether a user-pinned guide directive is still incomplete/valid.
 * Keeps the guide locked onto a tracked task until it completes or the player untracks it.
 */
export function isDirectiveStillValid(
  state: GameState,
  directive: CampaignDirective,
): boolean {
  const player = getLocalPlayer(state);
  const id = directive.id;

  if (id === 'victory_endless') {
    return state.victoryAchieved;
  }
  if (id.startsWith('alert_no_harvest_ore_')) {
    const pid = id.slice('alert_no_harvest_ore_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    return Boolean(p && p.owner === 'player' && p.focus === 'harvesting' && p.harvestResources.length === 0);
  }
  if (id.startsWith('alert_no_science_tech_')) {
    return !state.activeResearchTechId && getAvailableTechs(state).length > 0;
  }
  if (id.startsWith('ring_tech_')) {
    const techId = id.slice('ring_tech_'.length);
    return !state.unlockedTechs.includes(techId);
  }
  if (id.startsWith('probe_')) {
    const pid = id.slice('probe_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    return Boolean(p && p.owner === 'neutral' && !p.probed);
  }
  if (id.startsWith('colonize_') || id.startsWith('claim_')) {
    const pid = id.startsWith('colonize_')
      ? id.slice('colonize_'.length)
      : id.slice('claim_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    return Boolean(p && p.owner !== 'player');
  }
  if (id.startsWith('siege_')) {
    const pid = id.slice('siege_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    return Boolean(p && p.owner === 'bandit' && p.defenseHp > 0);
  }
  if (id.startsWith('gather_alloys_') || id.startsWith('need_alloys_')) {
    const pid = id.startsWith('gather_alloys_')
      ? id.slice('gather_alloys_'.length)
      : id.slice('need_alloys_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    if (!p || p.owner === 'player') return false;
    const needed = getColonizeCost(p).alloys;
    const held = player ? getResourceCount(player.cargo, 'alloys') : 0;
    return held < needed;
  }
  if (id.startsWith('earn_cr_')) {
    const pid = id.slice('earn_cr_'.length);
    const p = state.planets.find((pl) => pl.id === pid);
    if (!p || p.owner === 'player') return false;
    return (player?.credits ?? 0) < getColonizeCost(p).credits;
  }
  if (id.startsWith('explore_ring_')) {
    if (directive.targetLocationId) {
      const p = state.planets.find((pl) => pl.id === directive.targetLocationId);
      return Boolean(p && !p.discovered);
    }
    const ring = directive.targetRing ?? 1;
    return state.planets.some((p) => p.ring === ring && !p.discovered);
  }
  if (id === 'act1_extract_starter') {
    const homeworld = state.planets.find((p) => p.owner === 'player');
    const stock = homeworld ? getCargoUsed(homeworld.stockpile) : 0;
    return (player?.credits ?? 0) < 165 && stock > 0 && state.planets.filter((p) => p.owner === 'player').length === 1;
  }
  if (id === 'act1_research_logistics' || id === 'act2_research_logistics') {
    return !areRoutesUnlocked(state);
  }
  if (id === 'act1_first_route' || id === 'act2_first_route') {
    const myRoutes = player
      ? state.routes.filter((r) => r.ownerId === player.id)
      : state.routes;
    return myRoutes.length === 0;
  }
  return false;
}

export function getCampaignGuide(state: GameState): CampaignGuideSummary {
  const player = getLocalPlayer(state);
  const rings = getRingProgress(state);
  const alerts = getColonyAlerts(state);
  const ownedPlanets = state.planets.filter((p) => p.owner === 'player');
  const ownedCount = ownedPlanets.length;
  const totalCount = state.planets.length;
  const discoveredCount = state.planets.filter((p) => p.discovered).length;

  const lowestIncomplete = rings.find((r) => !r.complete);
  const currentAct = lowestIncomplete ? lowestIncomplete.ring : 4;
  const actMeta = ACT_META[currentAct] ?? ACT_META[4];

  // Victory achieved
  if (state.victoryAchieved || (totalCount > 0 && ownedCount >= totalCount)) {
    return {
      currentAct: 4,
      actTitle: 'Sector Unified',
      actSubtitle: 'All 18 frontier worlds fly your banner. Continue exploring or investigating Frontier Events.',
      ownedCount,
      totalCount,
      discoveredCount,
      rings,
      alerts,
      nextDirective: {
        id: 'victory_endless',
        act: 4,
        headline: `Sector Unified (${ownedCount}/${totalCount})`,
        detail: 'All worlds conquered — continue endless drift, finish tech, or investigate Frontier Events.',
        ctaLabel: 'Star Map',
        actionKind: 'open_map',
      },
    };
  }

  // Priority 1: Stalled colony configuration alerts (no harvest ore / idle research lab)
  const criticalAlert = alerts.find((a) => a.kind !== 'vault_full');
  if (criticalAlert) {
    return {
      currentAct,
      actTitle: actMeta.title,
      actSubtitle: actMeta.subtitle,
      ownedCount,
      totalCount,
      discoveredCount,
      rings,
      alerts,
      nextDirective: {
        id: `alert_${criticalAlert.kind}_${criticalAlert.planetId}`,
        act: currentAct,
        headline: `${criticalAlert.planetName}: ${criticalAlert.label}`,
        detail: criticalAlert.detail,
        ctaLabel: 'Track',
        actionKind: 'waypoint',
        targetLocationId: criticalAlert.planetId,
      },
    };
  }

  const hasRefining = ownedPlanets.some((p) => p.focus === 'refining');
  const hasScience = ownedPlanets.some((p) => p.focus === 'science');
  const hasMfg = ownedPlanets.some((p) => p.focus === 'manufacturing');
  const routesUnlocked = areRoutesUnlocked(state);
  const myRoutes = player
    ? state.routes.filter((r) => r.ownerId === player.id)
    : state.routes;

  let nextDirective: CampaignDirective | null = null;

  // Act I foundational loop: Extract -> Refining -> Science -> Automated Logistics -> First Route -> Finish Ring 1
  if (currentAct === 1) {
    const logisticsNode = TECH_TREE.find((t) => t.id === 'col_logistics');
    const logisticsCost = logisticsNode?.costRelics ?? 3;
    const logisticsProg = getTechProgress(state, 'col_logistics');

    if (ownedCount === 1) {
      const homeworld = ownedPlanets[0];
      const homeStock = homeworld ? getCargoUsed(homeworld.stockpile) : 0;
      const ring1Neutral = state.planets.find(
        (p) => p.ring === 1 && p.discovered && p.owner === 'neutral',
      );

      // Only prompt extraction if credits are genuinely short and homeworld has stock (no post-loot sell nagging)
      if (player && player.credits < 165 && homeStock > 0 && getCargoUsed(player.cargo) === 0 && homeworld) {
        nextDirective = {
          id: 'act1_extract_starter',
          act: 1,
          headline: `Extract Ore at ${homeworld.name}`,
          detail: 'Orbit your homeworld and tap EXTRACT to haul ore for credits.',
          ctaLabel: 'Track Home',
          actionKind: 'waypoint',
          targetLocationId: homeworld.id,
          targetRing: 1,
        };
      }

      if (!nextDirective) {
        nextDirective = getRingExpansionDirective(
          state,
          player,
          1,
          1,
          ring1Neutral
            ? `Colonize ${ring1Neutral.name} as a Refining colony to smelt raw ores into Alloys.`
            : undefined,
        );
      }
    } else if (!hasRefining) {
      nextDirective = getRingExpansionDirective(
        state,
        player,
        1,
        1,
        'Specialize this colony as Refining to turn base ores into Alloys for Science & Ring 2.',
      );
    } else if (!hasScience) {
      nextDirective = getRingExpansionDirective(
        state,
        player,
        1,
        1,
        'Specialize this colony as Science to synthesize Quantum Relics & unlock Automated Logistics.',
      );
    } else if (!routesUnlocked) {
      const sciColony = ownedPlanets.find((p) => p.focus === 'science');
      nextDirective = {
        id: 'act1_research_logistics',
        act: 1,
        headline: `Research Automated Logistics (${logisticsProg}/${logisticsCost} QRL)`,
        detail: sciColony
          ? `Dock at ${sciColony.name} and schedule Automated Logistics to unlock your first 3 Trade Routes.`
          : 'Research Automated Logistics at a Science colony to unlock automated Trade Routes.',
        ctaLabel: sciColony ? 'Track Lab' : 'Tech Tree',
        actionKind: sciColony ? 'waypoint' : 'open_tech',
        targetLocationId: sciColony?.id,
      };
    } else if (myRoutes.length === 0) {
      nextDirective = {
        id: 'act1_first_route',
        act: 1,
        headline: `Launch First Trade Route (0/${getMaxRoutes(state)})`,
        detail: 'Open Routes in the Command Hub to automate ore or alloy convoys between your worlds.',
        ctaLabel: 'Open Routes',
        actionKind: 'open_routes',
      };
    } else {
      nextDirective = getRingExpansionDirective(state, player, 1, 1);
    }
  } else if (currentAct === 2) {
    const ringShield = getRingShieldDirective(state, 2, 2);
    if (ringShield) {
      nextDirective = ringShield;
    } else if (!routesUnlocked && hasScience) {
      const sciColony = ownedPlanets.find((p) => p.focus === 'science');
      const prog = getTechProgress(state, 'col_logistics');
      nextDirective = {
        id: 'act2_research_logistics',
        act: 2,
        headline: `Unlock Automated Logistics (${prog}/3 QRL)`,
        detail: 'Research Automated Logistics at your Science colony to automate supply chains for Ring 2.',
        ctaLabel: sciColony ? 'Track Lab' : 'Tech Tree',
        actionKind: sciColony ? 'waypoint' : 'open_tech',
        targetLocationId: sciColony?.id,
      };
    } else if (routesUnlocked && myRoutes.length === 0) {
      nextDirective = {
        id: 'act2_first_route',
        act: 2,
        headline: `Establish Trade Routes (0/${getMaxRoutes(state)})`,
        detail: 'Connect your Harvesters, Refineries, and Science Lab to sustain Ring 2 expansion.',
        ctaLabel: 'Open Routes',
        actionKind: 'open_routes',
      };
    } else {
      nextDirective = getRingExpansionDirective(
        state,
        player,
        2,
        2,
        !hasMfg
          ? 'Consider specializing a world as Manufacturing to craft stronger ship gear & repair hulls.'
          : undefined,
      );
    }
  } else {
    const ringShield = getRingShieldDirective(state, currentAct, currentAct);
    if (ringShield) {
      nextDirective = ringShield;
    } else {
      nextDirective = getRingExpansionDirective(state, player, currentAct, currentAct);
    }
  }

  if (!nextDirective) {
    const fallbackPlanet = nearestTo(
      state.planets.filter((p) => p.ring === currentAct && p.owner !== 'player'),
      player?.x ?? 0,
      player?.y ?? 0,
    );
    nextDirective = {
      id: `explore_ring_${currentAct}`,
      act: currentAct,
      headline: `Expand into Ring ${currentAct}`,
      detail: `Unite all ${totalCount} frontier worlds (${ownedCount}/${totalCount} owned).`,
      ctaLabel: fallbackPlanet ? 'Track' : 'Star Map',
      actionKind: fallbackPlanet ? 'waypoint' : 'open_map',
      targetLocationId: fallbackPlanet?.id,
      targetRing: currentAct,
    };
  }

  return {
    currentAct,
    actTitle: actMeta.title,
    actSubtitle: actMeta.subtitle,
    ownedCount,
    totalCount,
    discoveredCount,
    rings,
    alerts,
    nextDirective,
  };
}
