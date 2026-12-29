import {
  getCargoUsed,
  getResourceCount,
  TECH_TREE,
} from '../core/constants';
import type { GameState, Planet, PlayerShip } from '../core/types';
import { getColonizeCost, getColonyStorageCap, getProbeCost } from './colonies';
import { areRoutesUnlocked, getMaxRoutes } from './routes';
import { getAvailableBranchTechs, getTechProgress, hasTech } from './techTree';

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
  | 'no_science_branch'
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
  | 'open_quests'
  | 'ping_ring';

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

export interface UnchartedSignalArc {
  planetId: string;
  ring: number;
  centerAngle: number;
  arcSpan: number;
}

export interface UnchartedBearing {
  planetId: string;
  ring: number;
  x: number;
  y: number;
  dist: number;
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
    subtitle: 'Upgrade ship hardpoints & gear, clear Raider Holdouts, and unite Ring 2.',
  },
  3: {
    title: 'Act III · Deep Frontier Assault',
    subtitle: 'Expand Science-backed routes & Subspace Relays to break Ring 3 fortifications.',
  },
  4: {
    title: 'Act IV · Outer Rim Unification',
    subtitle: 'Locate and conquer the final outer worlds to unify all 18 planets.',
  },
};

function hashSeed(seed: number, str: string): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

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

    if (p.focus === 'science') {
      if (!p.scienceBranch) {
        alerts.push({
          planetId: p.id,
          planetName: p.name,
          kind: 'no_science_branch',
          label: 'Pick Tech Tree',
          detail: `Dock at ${p.name} and select a free Research Specialization (Extraction, Ship, or Relay).`,
        });
        continue;
      }
      if (!p.scienceTargetTechId) {
        const available = getAvailableBranchTechs(state, p.scienceBranch);
        if (available.length > 0) {
          alerts.push({
            planetId: p.id,
            planetName: p.name,
            kind: 'no_science_tech',
            label: 'Idle Research Lab',
            detail: `Dock at ${p.name} and pick the next technology to research in its Research tab.`,
          });
          continue;
        }
      }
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

export function getUnchartedSignalArcs(state: GameState): UnchartedSignalArc[] {
  const rings = getRingProgress(state);
  const lowestIncomplete = rings.find((r) => !r.complete)?.ring ?? 4;
  const hasSensors = hasTech(state, 'rel_sensors');

  const arcs: UnchartedSignalArc[] = [];
  for (const planet of state.planets) {
    if (planet.discovered) continue;
    const ringInfo = rings[planet.ring - 1];
    const eligible =
      hasSensors ||
      planet.ring <= lowestIncomplete ||
      (ringInfo && ringInfo.discovered > 0);
    if (!eligible) continue;

    const trueAngle = Math.atan2(planet.y, planet.x);
    const h = hashSeed(state.seed, planet.id);
    // Deterministic jitter within +/- 0.20 rad (~11.5 deg) inside a 0.48 rad (~27.5 deg) arc,
    // so the true planet angle always lies within the displayed sensor arc without revealing exact coords.
    const normalized = ((h % 1000) / 1000) * 2 - 1;
    const jitter = normalized * 0.2;
    arcs.push({
      planetId: planet.id,
      ring: planet.ring,
      centerAngle: trueAngle + jitter,
      arcSpan: 0.48,
    });
  }
  return arcs;
}

export function getNearestUnchartedBearing(
  state: GameState,
  player?: Pick<PlayerShip, 'x' | 'y'>,
  preferredRing?: number,
): UnchartedBearing | null {
  const refX = player?.x ?? 0;
  const refY = player?.y ?? 0;

  let pool: Planet[] = [];
  if (preferredRing !== undefined) {
    pool = state.planets.filter((p) => !p.discovered && p.ring === preferredRing);
  }
  if (pool.length === 0) {
    const rings = getRingProgress(state);
    const targetRing = rings.find((r) => r.undiscoveredCount > 0)?.ring;
    if (targetRing !== undefined) {
      pool = state.planets.filter((p) => !p.discovered && p.ring === targetRing);
    }
  }
  if (pool.length === 0) return null;

  const chosen = nearestTo(pool, refX, refY);
  if (!chosen) return null;
  return {
    planetId: chosen.id,
    ring: chosen.ring,
    x: chosen.x,
    y: chosen.y,
    dist: Math.hypot(chosen.x - refX, chosen.y - refY),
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
        detail: `Extract colony ore and sell at ${station?.name ?? 'a Trade Station'}, or complete a Planet Quest.`,
        ctaLabel: station ? 'Track Station' : 'Quests',
        actionKind: station ? 'waypoint' : 'open_quests',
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

  // 3. Undiscovered worlds in this ring -> Deep-Space Ping!
  const undiscovered = inRing.filter((p) => !p.discovered);
  if (undiscovered.length > 0) {
    return {
      id: `ping_ring_${ring}`,
      act,
      headline: `Scan Ring ${ring} (${undiscovered.length} uncharted world${undiscovered.length > 1 ? 's' : ''})`,
      detail: `Use Deep-Space Ping to lock a long-range sensor bearing toward an undiscovered Ring ${ring} planet.`,
      ctaLabel: `Ping R${ring}`,
      actionKind: 'ping_ring',
      targetRing: ring,
    };
  }

  return null;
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
      actSubtitle: 'All 18 frontier worlds fly your banner. Continue exploring or completing remaining quests.',
      ownedCount,
      totalCount,
      discoveredCount,
      rings,
      alerts,
      nextDirective: {
        id: 'victory_endless',
        act: 4,
        headline: `Sector Unified (${ownedCount}/${totalCount})`,
        detail: 'All worlds conquered — continue endless drift, finish tech, or start a new campaign.',
        ctaLabel: 'Star Map',
        actionKind: 'open_map',
      },
    };
  }

  // Priority 1: Ready-to-claim planet quest
  const readyQuest = state.quests.find((q) => q.status === 'ready_to_turn_in');
  if (readyQuest) {
    const giver = state.planets.find((p) => p.id === readyQuest.planetId);
    if (giver) {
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
          id: `turnin_${readyQuest.id}`,
          act: currentAct,
          headline: `Claim Quest at ${giver.name}`,
          detail: `${readyQuest.title} is complete — fly back and dock to collect your payout.`,
          ctaLabel: 'Track',
          actionKind: 'waypoint',
          targetLocationId: giver.id,
          targetRing: giver.ring,
        },
      };
    }
  }

  // Priority 2: Stalled colony configuration alerts (no harvest ore / no science branch or target)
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

  // Act I foundational loop: Haul -> Refining -> Science -> Automated Logistics -> First Route -> Finish Ring 1
  if (currentAct === 1) {
    const logisticsNode = TECH_TREE.find((t) => t.id === 'col_logistics');
    const logisticsCost = logisticsNode?.costRelics ?? 3;
    const logisticsProg = getTechProgress(state, 'col_logistics');

    if (ownedCount === 1) {
      const homeworld = ownedPlanets[0];
      const homeStock = homeworld ? getCargoUsed(homeworld.stockpile) : 0;
      const playerCargo = player ? getCargoUsed(player.cargo) : 0;
      const station = state.stations.find((s) => s.discovered);
      const ring1Neutral = state.planets.find(
        (p) => p.ring === 1 && p.discovered && p.owner === 'neutral',
      );

      // If player is short on credits to probe + colonize, guide them to extract & sell first
      if (player && player.credits < 165 && (homeStock > 0 || playerCargo > 0)) {
        if (playerCargo > 0 && station) {
          nextDirective = {
            id: 'act1_sell_starter',
            act: 1,
            headline: `Sell Cargo at ${station.name}`,
            detail: 'Fly to Solace Trade Station and tap SELL ALL or Dock to fund your first colony.',
            ctaLabel: 'Track Station',
            actionKind: 'waypoint',
            targetLocationId: station.id,
            targetRing: 1,
          };
        } else if (homeworld) {
          nextDirective = {
            id: 'act1_extract_starter',
            act: 1,
            headline: `Extract Ore at ${homeworld.name}`,
            detail: 'Orbit your homeworld and tap EXTRACT, then haul ore to Solace Trade Station for Credits.',
            ctaLabel: 'Track Home',
            actionKind: 'waypoint',
            targetLocationId: homeworld.id,
            targetRing: 1,
          };
        }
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
      const sciColony =
        ownedPlanets.find((p) => p.focus === 'science' && p.scienceBranch === 'colony') ??
        ownedPlanets.find((p) => p.focus === 'science');
      nextDirective = {
        id: 'act1_research_logistics',
        act: 1,
        headline: `Research Automated Logistics (${logisticsProg}/${logisticsCost} QRL)`,
        detail: sciColony
          ? `Deliver ores + alloys (or QRL from Planet Quests) to ${sciColony.name} to unlock your first 3 Trade Routes.`
          : 'Research Automated Logistics in the Extraction tech tree to unlock automated Trade Routes.',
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
    if (!routesUnlocked && hasScience) {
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
          ? 'Consider specializing a world as Manufacturing to craft stronger ship gear for Raider Holdouts.'
          : undefined,
      );
    }
  } else {
    nextDirective = getRingExpansionDirective(state, player, currentAct, currentAct);
  }

  if (!nextDirective) {
    nextDirective = {
      id: `explore_ring_${currentAct}`,
      act: currentAct,
      headline: `Expand into Ring ${currentAct}`,
      detail: `Unite all ${totalCount} frontier worlds (${ownedCount}/${totalCount} owned).`,
      ctaLabel: 'Star Map',
      actionKind: 'open_map',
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
