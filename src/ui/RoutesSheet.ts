import {
  COLONY_FOCUSES,
  ESCORT_CLEAR_COST,
  QUALITY_META,
  RESOURCE_LIST,
  RESOURCES,
  TECH_TREE,
} from '../core/constants';
import type { GameState, Planet, PlayerShip, ResourceId, ResourceQuality } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import { getColonyProductionSummary, getEffectiveHarvestQuality } from '../sim/colonies';
import { getLocationById, getStationMarketSignal, type MarketPriceLevel } from '../sim/economy';
import {
  areRoutesUnlocked,
  getMaxRoutes,
  isRouteProtectedByDefenseShips,
  isRouteRoundRobin,
  isRouteToStation,
} from '../sim/routes';
import { getTechProgress, hasTech } from '../sim/techTree';

export interface RoutesSheetCallbacks {
  onOpenTech?: () => void;
  onTrackLocation?: (locationId: string) => void;
}

interface LocationOption {
  id: string;
  label: string;
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hasSupplyChainBonus(state: GameState, fromId: string, toId: string): boolean {
  const fromLoc = getLocationById(state, fromId);
  const toLoc = getLocationById(state, toId);
  if (!fromLoc || !toLoc || !('biome' in fromLoc) || !('biome' in toLoc)) {
    return false;
  }
  return (
    (fromLoc.focus === 'harvesting' && toLoc.focus === 'refining') ||
    ((fromLoc.focus === 'harvesting' || fromLoc.focus === 'refining') &&
      toLoc.focus === 'science') ||
    ((fromLoc.focus === 'refining' || fromLoc.focus === 'harvesting' || fromLoc.focus === 'science') &&
      toLoc.focus === 'manufacturing')
  );
}

function formatMarketLevelBadge(
  prefix: 'Buying' | 'Selling',
  level: MarketPriceLevel,
  pctDelta: number,
  price: number,
): string {
  const pctStr = pctDelta > 0 ? `+${pctDelta}%` : `${pctDelta}%`;
  if (prefix === 'Buying') {
    // Station buying from player: HIGH is great for player (sage), LOW is bad (terra)
    const cls = level === 'high' ? 'sage' : level === 'low' ? 'terra' : '';
    const label =
      level === 'high' ? 'BUYING HIGH' : level === 'low' ? 'BUYING LOW' : 'BUYING AVG';
    return `<span class="sd-badge ${cls}">${label} (${pctStr} · ${price} CR)</span>`;
  }
  // Station selling to player: LOW is cheap (sage), HIGH is expensive (amber/terra)
  const cls = level === 'low' ? 'sage' : level === 'high' ? 'amber' : '';
  const label =
    level === 'high' ? 'SELLING HIGH' : level === 'low' ? 'SELLING LOW' : 'SELLING AVG';
  return `<span class="sd-badge ${cls}">${label} (${pctStr} · ${price} CR)</span>`;
}

function renderColonyProductionPreview(
  state: GameState,
  planet: Planet,
  title: string,
  extraFooterHtml = '',
): string {
  const summary = getColonyProductionSummary(state, planet);
  const focusMeta = COLONY_FOCUSES[planet.focus];

  let itemsHtml = '';
  if (summary.items.length > 0) {
    itemsHtml = `<div class="sd-row" style="gap:5px;margin-top:5px;">
      ${summary.items
        .map((item) => {
          const rMeta = RESOURCES[item.resourceId];
          const qMeta = item.quality ? QUALITY_META[item.quality] : null;
          const qBadge = qMeta
            ? `<span class="sd-badge ${esc(qMeta.badgeClass)}" style="padding:1px 5px;font-size:9px;">${esc(qMeta.label)}</span>`
            : '';
          const detail = item.detail
            ? `<span class="sd-mono" style="font-size:10px;color:#a9b0c2;">${esc(item.detail)}</span>`
            : '';
          return `<span class="sd-row" style="gap:4px;padding:3px 7px;border-radius:8px;background:rgba(16,19,29,0.75);border:1px solid rgba(242,231,211,0.12);">
            ${getResourceIconSvg(item.resourceId, 13)}
            <span style="font-size:11px;font-weight:600;color:${esc(rMeta.color)};">${esc(rMeta.name)}</span>
            ${qBadge}
            ${detail}
          </span>`;
        })
        .join('')}
    </div>`;
  } else {
    const maxQBadge = summary.maxQuality
      ? ` <span class="sd-badge ${esc(QUALITY_META[summary.maxQuality].badgeClass)}" style="padding:1px 5px;font-size:9px;">Up to ${esc(QUALITY_META[summary.maxQuality].label)}</span>`
      : '';
    itemsHtml = `<div class="sd-sub" style="font-size:11px;margin-top:4px;">${esc(summary.statusLabel)}${maxQBadge}</div>`;
  }

  return `
    <div style="padding:7px 9px;border-radius:10px;background:rgba(16,19,29,0.62);border:1px solid rgba(242,231,211,0.12);">
      <div class="sd-between" style="font-size:10px;">
        <span class="sd-row" style="gap:5px;color:${esc(focusMeta.color)};font-weight:600;">
          ${getColonyFocusIconSvg(planet.focus, 13)}
          <span>${esc(title)} · ${esc(focusMeta.name)} Lv${planet.colonyTier}</span>
        </span>
        <span class="sd-badge ${summary.active ? 'sage' : 'amber'}" style="padding:1px 5px;font-size:9px;">
          ${esc(summary.statusLabel)}
        </span>
      </div>
      ${itemsHtml}
      ${extraFooterHtml}
    </div>
  `;
}

export class RoutesSheet {
  private container: HTMLElement | null = null;
  private draftFromId = '';
  private draftToId = '';
  private draftResourceId: ResourceId = 'silica';
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: RoutesSheetCallbacks = {},
  ) {}

  private pickDefaultResourceForSource(state: GameState, planetId: string): ResourceId | null {
    const loc = getLocationById(state, planetId);
    if (!loc || !('biome' in loc)) return null;
    const summary = getColonyProductionSummary(state, loc);
    if (summary.items.length > 0) {
      return summary.items[0].resourceId;
    }
    return null;
  }

  private getExpectedSourceQuality(
    state: GameState,
    fromId: string,
    resourceId: ResourceId,
  ): ResourceQuality {
    const loc = getLocationById(state, fromId);
    if (!loc || !('biome' in loc)) return 'normal';
    const summary = getColonyProductionSummary(state, loc);
    const match = summary.items.find((it) => it.resourceId === resourceId && it.quality);
    if (match?.quality) return match.quality;
    if (resourceId === 'silica' || resourceId === 'helium' || resourceId === 'aether' || resourceId === 'biospice') {
      return getEffectiveHarvestQuality(loc, resourceId);
    }
    return 'normal';
  }

  render(container: HTMLElement, state: GameState, force = false): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const activeEl = document.activeElement;
    if (
      !force &&
      this.container === container &&
      activeEl &&
      container.contains(activeEl) &&
      activeEl.tagName === 'SELECT'
    ) {
      return;
    }

    const now = performance.now();
    if (!force && this.container === container && now - this.lastRenderMs < 400 && this.lastSig !== '') {
      return;
    }

    const myRoutes = state.routes.filter((r) => r.ownerId === player.id);
    const maxRoutes = getMaxRoutes(state);
    const { fromOptions, toOptions } = this.getValidOptions(state);

    if (!fromOptions.some((o) => o.id === this.draftFromId)) {
      this.draftFromId = fromOptions[0]?.id ?? '';
      const suggested = this.pickDefaultResourceForSource(state, this.draftFromId);
      if (suggested) this.draftResourceId = suggested;
    }
    const filteredTo = toOptions.filter((o) => o.id !== this.draftFromId);
    if (!filteredTo.some((o) => o.id === this.draftToId)) {
      this.draftToId = filteredTo[0]?.id ?? '';
    }

    const sig = this.computeSignature(
      state,
      player,
      myRoutes.length,
      maxRoutes,
      fromOptions,
      filteredTo,
    );
    if (!force && this.container === container && sig === this.lastSig) {
      return;
    }

    this.container = container;
    this.lastSig = sig;
    this.lastRenderMs = now;
    const prevScroll = container.scrollTop;

    const routesHtml =
      myRoutes.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No active trade routes yet. Connect your colonies to each other or to discovered Trade Stations below. Multiple routes from the same source colony automatically round-robin resources.</div></div>`
        : myRoutes
            .map((r) => {
              const fromLoc = getLocationById(state, r.fromPlanetId);
              const toLoc = getLocationById(state, r.toPlanetId);
              const fromName = fromLoc?.name ?? r.fromPlanetId;
              const toName = toLoc?.name ?? r.toPlanetId;
              const resMeta = RESOURCES[r.resourceId];
              const pct = Math.max(0, Math.min(100, Math.round(r.courierProgress * 100)));
              const dirArrow = r.courierDirection >= 0 ? '→' : '←';
              const canEscort = player.credits >= ESCORT_CLEAR_COST;
              const toStation = isRouteToStation(state, r);
              const chainBonus = hasSupplyChainBonus(state, r.fromPlanetId, r.toPlanetId);
              const defenseEscorted = isRouteProtectedByDefenseShips(state, r);
              const roundRobin = isRouteRoundRobin(state, r);
              const metricText = toStation
                ? `+${Math.round(r.totalGenerated)} CR`
                : `${Math.round(r.totalGenerated)} hauled`;

              let stationSignalBadge = '';
              if (toStation && toLoc && !('biome' in toLoc)) {
                const expectedQ = this.getExpectedSourceQuality(state, r.fromPlanetId, r.resourceId);
                const sigInfo = getStationMarketSignal(state, toLoc, r.resourceId, player, expectedQ);
                if (sigInfo.stationBuys === 'high') {
                  stationSignalBadge = `<span class="sd-badge sage">BUYING HIGH</span>`;
                } else if (sigInfo.stationBuys === 'low') {
                  stationSignalBadge = `<span class="sd-badge terra">BUYING LOW</span>`;
                }
              }

              return `
                <div class="sd-card ${r.disrupted ? 'alert' : ''}">
                  <div class="sd-between">
                    <div class="sd-row" style="gap:5px;">
                      <span class="sd-badge" style="gap:4px;color:${esc(resMeta.color)};">${getResourceIconSvg(r.resourceId, 12)}<span>${esc(resMeta.name)}</span></span>
                      ${chainBonus ? `<span class="sd-badge amber">CHAIN</span>` : ''}
                      ${roundRobin ? `<span class="sd-badge ice">ROUND-ROBIN</span>` : ''}
                      ${stationSignalBadge}
                      ${defenseEscorted ? `<span class="sd-badge ice">ESCORT</span>` : ''}
                    </div>
                    <span class="sd-mono" style="font-size:12px;color:#e8a863;">${esc(metricText)}</span>
                  </div>

                  <div class="sd-title" style="margin-top:6px;">
                    ${esc(fromName)} ${dirArrow} ${esc(toName)}
                  </div>

                  <div style="margin-top:8px;">
                    <div class="sd-between" style="font-size:11px;color:#a9b0c2;">
                      <span>${r.disrupted ? 'CONVOY HALTED' : 'Courier Transit'}</span>
                      <span class="sd-mono">${pct}%</span>
                    </div>
                    <div class="sd-bar-track" style="margin-top:3px;">
                      <div class="sd-bar-fill" style="width:${pct}%;background:${r.disrupted ? '#d46b54' : '#7ea88e'};"></div>
                    </div>
                  </div>

                  ${
                    r.disrupted
                      ? `<div class="sd-card" style="margin-top:8px;padding:8px 10px;background:rgba(130,36,32,0.35);border-color:rgba(212,107,84,0.7);">
                          <div class="sd-title" style="font-size:12px;color:#ffb8a8;">⚠ DISRUPTED BY RAIDERS</div>
                          <div class="sd-sub" style="font-size:11px;margin-top:2px;">
                            ${
                              defenseEscorted
                                ? 'Colony Defense Ships are intercepting the raiders — or engage them yourself.'
                                : 'Intercept raiders, hire a mercenary escort, or upgrade colony defenses to Lv 3+.'
                            }
                          </div>
                        </div>`
                      : ''
                  }

                  <div class="sd-row" style="margin-top:9px;justify-content:flex-end;">
                    ${
                      r.disrupted
                        ? `<button type="button" class="sd-btn sm primary" data-escort-route="${esc(r.id)}" ${canEscort ? '' : 'disabled'}>
                            Pay Mercenary (${ESCORT_CLEAR_COST} CR)
                          </button>`
                        : ''
                    }
                    <button type="button" class="sd-btn sm danger" data-delete-route="${esc(r.id)}">
                      Delete
                    </button>
                  </div>
                </div>
              `;
            })
            .join('');

    const canLaunch =
      myRoutes.length < maxRoutes &&
      this.draftFromId !== '' &&
      this.draftToId !== '' &&
      this.draftFromId !== this.draftToId;

    const draftFromLoc = this.draftFromId ? getLocationById(state, this.draftFromId) : null;
    const draftToLoc = this.draftToId ? getLocationById(state, this.draftToId) : null;
    const draftHasChainBonus =
      canLaunch && hasSupplyChainBonus(state, this.draftFromId, this.draftToId);

    const expectedQ = this.getExpectedSourceQuality(
      state,
      this.draftFromId,
      this.draftResourceId,
    );
    const resMeta = RESOURCES[this.draftResourceId];
    const expectedUnitValue = Math.max(
      5,
      Math.round(resMeta.basePrice * (resMeta.rated ? QUALITY_META[expectedQ].priceMult : 1.0)),
    );

    let sourcePreviewHtml = '';
    if (draftFromLoc && 'biome' in draftFromLoc) {
      sourcePreviewHtml = renderColonyProductionPreview(
        state,
        draftFromLoc,
        'Currently Producing',
      );
    } else if (draftFromLoc && !('biome' in draftFromLoc)) {
      const signal = getStationMarketSignal(
        state,
        draftFromLoc,
        this.draftResourceId,
        player,
        expectedQ,
      );
      const qLabel = resMeta.rated ? ` (${QUALITY_META[expectedQ].label})` : '';
      sourcePreviewHtml = `
        <div style="padding:8px 10px;border-radius:10px;background:rgba(16,19,29,0.68);border:1px solid rgba(232,168,99,0.28);">
          <div class="sd-between" style="font-size:11px;margin-bottom:6px;">
            <span class="sd-row" style="gap:5px;font-weight:600;color:#f2e7d3;">
              ${getResourceIconSvg(this.draftResourceId, 13)}
              <span>${esc(draftFromLoc.name)} Source · ${esc(resMeta.name)}${esc(qLabel)}</span>
            </span>
            <span class="sd-badge ${draftFromLoc.isBlackMarket ? 'terra' : 'amber'}" style="padding:1px 5px;font-size:9px;">
              ${draftFromLoc.isBlackMarket ? 'BLACK MARKET' : 'TRADE STATION'}
            </span>
          </div>
          <div class="sd-row" style="gap:6px;">
            ${formatMarketLevelBadge('Selling', signal.stationSells, signal.sellPctDelta, signal.stationSellPrice)}
          </div>
          <div class="sd-sub" style="font-size:10px;margin-top:5px;">
            Route purchases cargo from this station at <strong style="color:#e8a863;">${signal.stationSellPrice} CR/unit</strong> <span class="sd-mono">(Base ${expectedUnitValue} CR)</span>.
          </div>
        </div>
      `;
    }

    let destPreviewHtml = '';
    if (draftToLoc && 'biome' in draftToLoc) {
      const qBadge = resMeta.rated
        ? `<span class="sd-badge ${esc(QUALITY_META[expectedQ].badgeClass)}" style="padding:1px 5px;font-size:9px;">${esc(QUALITY_META[expectedQ].label)}</span>`
        : '';
      const haulFooter = `
        <div class="sd-between" style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(242,231,211,0.08);font-size:10px;color:#a9b0c2;">
          <span class="sd-row" style="gap:4px;">
            <span>Cargo:</span>
            ${getResourceIconSvg(this.draftResourceId, 12)}
            <strong style="color:${esc(resMeta.color)};">${esc(resMeta.name)}</strong>
            ${qBadge}
          </span>
          <span class="sd-mono" style="color:#e8a863;">~${expectedUnitValue} CR/unit value</span>
        </div>
      `;
      destPreviewHtml = renderColonyProductionPreview(
        state,
        draftToLoc,
        'Destination Colony',
        haulFooter,
      );
    } else if (draftToLoc && !('biome' in draftToLoc)) {
      const signal = getStationMarketSignal(
        state,
        draftToLoc,
        this.draftResourceId,
        player,
        expectedQ,
      );
      const qLabel = resMeta.rated ? ` (${QUALITY_META[expectedQ].label})` : '';
      destPreviewHtml = `
        <div style="padding:8px 10px;border-radius:10px;background:rgba(16,19,29,0.68);border:1px solid rgba(232,168,99,0.28);">
          <div class="sd-between" style="font-size:11px;margin-bottom:6px;">
            <span class="sd-row" style="gap:5px;font-weight:600;color:#f2e7d3;">
              ${getResourceIconSvg(this.draftResourceId, 13)}
              <span>${esc(draftToLoc.name)} Market · ${esc(resMeta.name)}${esc(qLabel)}</span>
            </span>
            <span class="sd-badge ${draftToLoc.isBlackMarket ? 'terra' : 'amber'}" style="padding:1px 5px;font-size:9px;">
              ${draftToLoc.isBlackMarket ? 'BLACK MARKET' : 'TRADE STATION'}
            </span>
          </div>
          <div class="sd-row" style="gap:6px;">
            ${formatMarketLevelBadge('Buying', signal.stationBuys, signal.buyPctDelta, signal.stationBuyPrice)}
          </div>
          <div class="sd-sub" style="font-size:10px;margin-top:5px;">
            Route delivers cargo to this station for <strong style="color:#e8a863;">${signal.stationBuyPrice} CR/unit</strong> <span class="sd-mono">(Base ${expectedUnitValue} CR)</span>.
          </div>
        </div>
      `;
    }

    const formNote =
      fromOptions.length === 0 || filteredTo.length === 0
        ? `<div class="sd-sub" style="color:#e8a863;">Colonize another world or discover a Trade Station to establish a route.</div>`
        : '';

    const sharedSourceCount = state.routes.filter(
      (r) =>
        r.active &&
        r.fromPlanetId === this.draftFromId &&
        r.resourceId === this.draftResourceId,
    ).length;
    const roundRobinNote =
      sharedSourceCount >= 1
        ? `<div class="sd-sub" style="font-size:11px;color:#88b7c4;">
            Source already exports ${esc(RESOURCES[this.draftResourceId].name)} on ${sharedSourceCount} route${sharedSourceCount > 1 ? 's' : ''} — resources will distribute <strong>round-robin</strong> across destinations.
          </div>`
        : '';

    const routesUnlocked = areRoutesUnlocked(state);
    const logisticsNode = TECH_TREE.find((t) => t.id === 'col_logistics');
    const logisticsCost = logisticsNode?.costRelics ?? 3;
    const logisticsProg = getTechProgress(state, 'col_logistics');
    const logisticsPct = Math.min(100, Math.round((logisticsProg / Math.max(1, logisticsCost)) * 100));
    const scienceColony =
      state.planets.find(
        (p) => p.owner === 'player' && p.focus === 'science' && p.scienceBranch === 'colony',
      ) ?? state.planets.find((p) => p.owner === 'player' && p.focus === 'science');

    const nextRouteTechs = [
      { id: 'col_freight_grid', label: 'Sector Freight Grid (+2)' },
      { id: 'col_refining', label: 'Catalytic Refineries (+2)' },
      { id: 'rel_convoys', label: 'Long-Haul Convoys (+3)' },
    ].filter((t) => !hasTech(state, t.id));

    const capExpansionHint =
      routesUnlocked && myRoutes.length >= maxRoutes && nextRouteTechs.length > 0
        ? `<div class="sd-between" style="padding:7px 9px;border-radius:9px;background:rgba(136,183,196,0.12);border:1px solid rgba(136,183,196,0.3);">
            <span class="sd-sub" style="font-size:11px;color:#c7e1ea;">
              Expand capacity via Science: <strong>${esc(nextRouteTechs.map((t) => t.label).join(' · '))}</strong>
            </span>
            <button type="button" class="sd-btn sm" id="btn-routes-open-tech">Tech</button>
          </div>`
        : '';

    const createSectionHtml = !routesUnlocked
      ? `
        <div class="sd-section-hdr" style="margin-top:4px;">Automated Logistics Locked</div>
        <div class="sd-card amber">
          <div class="sd-between">
            <span class="sd-title">Research Automated Logistics</span>
            <span class="sd-badge ice">${logisticsProg}/${logisticsCost} QRL</span>
          </div>
          <div class="sd-bar-track" style="margin:7px 0;">
            <div class="sd-bar-fill" style="width:${logisticsPct}%;background:#88b7c4;"></div>
          </div>
          <div class="sd-sub" style="font-size:12px;">
            Trade routes start locked while you haul cargo manually. Colonize a <strong>Science</strong> world, choose the <strong>Extraction</strong> tree, and research <strong>Automated Logistics</strong> (${logisticsCost} QRL) to unlock your first <strong>3 routes</strong>.
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:6px;color:#a9b0c2;">
            Science Route Scaling: Automated Logistics (+3) → Sector Freight Grid (+2) → Catalytic Refineries (+2) → Long-Haul Convoys (+3) = up to <strong>10 active routes</strong>.
          </div>
          <div class="sd-row" style="margin-top:10px;">
            <button type="button" class="sd-btn sm primary" id="btn-routes-open-tech">Open Tech Tree</button>
            ${
              scienceColony
                ? `<button type="button" class="sd-btn sm sage" data-routes-track-loc="${esc(scienceColony.id)}">Track ${esc(scienceColony.name)}</button>`
                : ''
            }
          </div>
        </div>
      `
      : `
        <div class="sd-between" style="margin-top:4px;">
          <div class="sd-section-hdr" style="margin:0;">Establish Trade Route</div>
          ${draftHasChainBonus ? `<span class="sd-badge amber">SUPPLY CHAIN</span>` : ''}
        </div>
        <div class="sd-card">
          <div class="sd-stack" style="gap:9px;">
            <div>
              <label class="sd-stat-k" for="route-from-sel">Source Colony</label>
              <select id="route-from-sel" class="sd-select" style="margin-top:4px;">
                ${
                  fromOptions.length > 0
                    ? fromOptions
                        .map(
                          (o) =>
                            `<option value="${esc(o.id)}" ${o.id === this.draftFromId ? 'selected' : ''}>${esc(o.label)}</option>`,
                        )
                        .join('')
                    : `<option value="">No colonized worlds</option>`
                }
              </select>
            </div>

            ${sourcePreviewHtml}

            <div>
              <label class="sd-stat-k" for="route-to-sel">Destination (Colony or Trade Station)</label>
              <select id="route-to-sel" class="sd-select" style="margin-top:4px;">
                ${
                  filteredTo.length > 0
                    ? filteredTo
                        .map(
                          (o) =>
                            `<option value="${esc(o.id)}" ${o.id === this.draftToId ? 'selected' : ''}>${esc(o.label)}</option>`,
                        )
                        .join('')
                    : `<option value="">No valid destinations</option>`
                }
              </select>
            </div>

            <div>
              <label class="sd-stat-k" for="route-res-sel">Resource to Transport</label>
              <select id="route-res-sel" class="sd-select" style="margin-top:4px;">
                ${RESOURCE_LIST.filter((r) => r !== 'contraband')
                  .map((r) => {
                    const meta = RESOURCES[r];
                    return `<option value="${esc(r)}" ${r === this.draftResourceId ? 'selected' : ''}>${esc(meta.name)}</option>`;
                  })
                  .join('')}
              </select>
            </div>

            ${destPreviewHtml}
            ${roundRobinNote}
            ${formNote}
            ${capExpansionHint}

            <button type="button" id="btn-launch-route" class="sd-btn primary block" ${canLaunch ? '' : 'disabled'}>
              ${myRoutes.length >= maxRoutes ? `Max Routes Reached (${myRoutes.length}/${maxRoutes})` : 'Launch Route'}
            </button>
          </div>
        </div>
      `;

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-between">
          <div class="sd-section-hdr" style="margin:0;">Active Routes (${myRoutes.length} / ${maxRoutes})</div>
          <span class="sd-mono" style="font-size:11px;color:#a9b0c2;">${Math.floor(player.credits)} CR</span>
        </div>

        ${myRoutes.length > 0 || routesUnlocked ? `<div class="sd-stack">${routesHtml}</div>` : ''}

        ${createSectionHtml}
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private getValidOptions(
    state: GameState,
  ): { fromOptions: LocationOption[]; toOptions: LocationOption[] } {
    const ownedPlanets: LocationOption[] = state.planets
      .filter((p) => p.probed && p.owner === 'player')
      .map((p) => ({
        id: p.id,
        label: `★ ${p.name} (${COLONY_FOCUSES[p.focus].short} Lv${p.colonyTier})`,
      }));

    const discoveredStations: LocationOption[] = state.stations
      .filter((s) => s.discovered)
      .map((s) => ({
        id: s.id,
        label: `◈ ${s.name} (${s.isBlackMarket ? 'Black Market' : 'Trade Station'})`,
      }));

    return {
      fromOptions: ownedPlanets,
      toOptions: [...ownedPlanets, ...discoveredStations],
    };
  }

  private computeSignature(
    state: GameState,
    player: PlayerShip,
    count: number,
    maxRoutes: number,
    fromOptions: LocationOption[],
    toOptions: LocationOption[],
  ): string {
    const rSig = state.routes
      .filter((r) => r.ownerId === player.id)
      .map(
        (r) =>
          `${r.id}:${r.disrupted ? 1 : 0}:${Math.round(r.courierProgress * 20)}:${r.courierDirection}:${Math.round(r.totalGenerated)}:${isRouteProtectedByDefenseShips(state, r) ? 1 : 0}`,
      )
      .join('|');
    const fromLoc = this.draftFromId ? getLocationById(state, this.draftFromId) : null;
    const toLoc = this.draftToId ? getLocationById(state, this.draftToId) : null;
    const fromProdSig =
      fromLoc && 'biome' in fromLoc
        ? `${fromLoc.focus}:${fromLoc.colonyTier}:${(fromLoc.harvestResources ?? []).join(',')}:${JSON.stringify(fromLoc.stockpile)}`
        : '';
    const toProdSig =
      toLoc && 'biome' in toLoc
        ? `${toLoc.focus}:${toLoc.colonyTier}:${(toLoc.harvestResources ?? []).join(',')}:${JSON.stringify(toLoc.stockpile)}`
        : toLoc?.id ?? '';
    const techSig = `${areRoutesUnlocked(state) ? 1 : 0}:${getTechProgress(state, 'col_logistics')}:${state.unlockedTechs.join(',')}`;
    return `${techSig}::${this.draftFromId}:${this.draftToId}:${this.draftResourceId}:${count}/${maxRoutes}:${Math.floor(player.credits)}:${fromOptions.map((o) => o.id).join(',')}:${toOptions.map((o) => o.id).join(',')}:${fromProdSig}:${toProdSig}:${rSig}`;
  }

  private dispatchAndRefresh(
    state: GameState,
    cmd: Parameters<IGameTransport['sendCommand']>[0],
  ): void {
    this.transport.sendCommand(cmd);
    this.lastSig = '';
    this.lastRenderMs = 0;
    if (this.container) {
      this.render(this.container, this.transport.getState() ?? state, true);
    }
  }

  private bindEvents(container: HTMLElement, state: GameState): void {
    const pid = state.localPlayerId;

    container.querySelector('#btn-routes-open-tech')?.addEventListener('click', () => {
      this.callbacks.onOpenTech?.();
    });

    container.querySelectorAll<HTMLElement>('[data-routes-track-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const locId = btn.dataset.routesTrackLoc;
        if (!locId) return;
        this.callbacks.onTrackLocation?.(locId);
      });
    });

    container.querySelector<HTMLSelectElement>('#route-from-sel')?.addEventListener('change', (ev) => {
      this.draftFromId = (ev.target as HTMLSelectElement).value;
      const latest = this.transport.getState();
      const suggested = this.pickDefaultResourceForSource(latest, this.draftFromId);
      if (suggested) {
        this.draftResourceId = suggested;
      }
      this.lastSig = '';
      this.lastRenderMs = 0;
      this.render(container, latest, true);
    });

    container.querySelector<HTMLSelectElement>('#route-to-sel')?.addEventListener('change', (ev) => {
      this.draftToId = (ev.target as HTMLSelectElement).value;
      this.lastSig = '';
      this.lastRenderMs = 0;
      this.render(container, this.transport.getState(), true);
    });

    container.querySelector<HTMLSelectElement>('#route-res-sel')?.addEventListener('change', (ev) => {
      this.draftResourceId = (ev.target as HTMLSelectElement).value as ResourceId;
      this.lastSig = '';
      this.lastRenderMs = 0;
      this.render(container, this.transport.getState(), true);
    });

    container.querySelector('#btn-launch-route')?.addEventListener('click', () => {
      if (!this.draftFromId || !this.draftToId || this.draftFromId === this.draftToId) return;
      this.dispatchAndRefresh(state, {
        type: 'create_route',
        playerId: pid,
        fromPlanetId: this.draftFromId,
        toPlanetId: this.draftToId,
        resourceId: this.draftResourceId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-escort-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const routeId = btn.dataset.escortRoute;
        if (!routeId) return;
        this.dispatchAndRefresh(state, {
          type: 'escort_clear_raid',
          playerId: pid,
          routeId,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-delete-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const routeId = btn.dataset.deleteRoute;
        if (!routeId) return;
        this.dispatchAndRefresh(state, {
          type: 'delete_route',
          playerId: pid,
          routeId,
        });
      });
    });
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
