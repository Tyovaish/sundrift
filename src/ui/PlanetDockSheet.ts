import {
  BIOME_PALETTES,
  COLONY_FOCUSES,
  getCargoUsed,
  getPlayerCargoUsed,
  getResourceCount,
  getResourceCountAtLeastQuality,
  MANUFACTURING_BOX_SPECS,
  MANUFACTURING_CRATE_SLOT_ORDER,
  MANUFACTURING_CRATE_SLOTS,
  PLANET_DEFENSE_LEVELS,
  QUALITY_META,
  QUALITY_ORDER,
  QUALITY_RANK,
  RARITY_META,
  RATED_RESOURCES,
  RAW_RESOURCES,
  REFINING_ALLOY_RECIPES,
  RELAY_BUILD_COST,
  RESOURCES,
  SCIENCE_RELIC_SYNTHESIS_RECIPES,
  TECH_BRANCH_META,
  TECH_BRANCH_ORDER,
  TECH_TREE,
} from '../core/constants';
import type {
  ColonyFocus,
  GameState,
  PartSlotType,
  Planet,
  PlayerShip,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  Station,
  TechBranch,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { getFactionIconSvg } from '../render/factionIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import {
  getColonizeCost,
  getColonyDepositOrderedEntries,
  getColonyExtractOrderedEntries,
  getColonyStorageCap,
  getCombinedResourceTotal,
  getCombinedResourceTotalAtLeastQuality,
  getCrateIngredientCosts,
  getEffectiveHarvestQuality,
  getEffectiveHarvestRatePerSec,
  getFocusSwitchCost,
  getManufacturingMaxQuality,
  getMaxHarvestSlots,
  getPlanetDefenseUpgradeCost,
  getProbeCost,
  getRefiningMaxQuality,
  getRefiningReadiness,
  getScienceReadiness,
  getScienceRelicChance,
  getUpgradeColonyCost,
} from '../sim/colonies';
import {
  getLocationById,
  getResourcePrice,
  getStationCargoPreview,
  getStationMarketSignal,
} from '../sim/economy';
import { computeShipStats, formatPartSummary } from '../sim/lootGen';
import {
  getActiveResearchPlanet,
  getTechProgress,
  hasTech,
} from '../sim/techTree';

type DockTab = 'trade' | 'colony' | 'salvage';

const FOCUS_OPTIONS: ColonyFocus[] = [
  'harvesting',
  'refining',
  'science',
  'manufacturing',
];

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ownerLabel(planet: Planet, factionName: string): string {
  if (planet.owner === 'player') return `${factionName} Colony`;
  if (planet.owner === 'bandit') return 'Raider Holdout';
  return 'Neutral Frontier World';
}

export class PlanetDockSheet {
  private container: HTMLElement | null = null;
  private locationId: string | null = null;
  private activeTab: DockTab = 'trade';
  private selectedFocus: ColonyFocus = 'harvesting';
  private pendingFocusSwitch: ColonyFocus | null = null;
  private selectedScienceBranch: TechBranch = 'extraction';
  private pendingTechSwitchId: string | null = null;
  private selectedMfgQuality: ResourceQuality = 'low';
  private selectedStationQuality: ResourceQuality = 'normal';
  private useQuantumRelicForCrate: Record<PartSlotType, boolean> = {
    weapon: false,
    thruster: false,
    hull: false,
    storage: false,
    utility: false,
  };
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(private readonly transport: IGameTransport) {}

  render(container: HTMLElement, state: GameState, locationId?: string): void {
    const resolvedId = locationId ?? this.locationId;
    if (!resolvedId) return;

    const loc = getLocationById(state, resolvedId);
    const player = state.players[state.localPlayerId];
    if (!loc || !player) {
      container.innerHTML = `<div class="sd-card"><div class="sd-sub">Location out of sensor range.</div></div>`;
      return;
    }

    const isPlanet = 'biome' in loc;
    if (locationId && locationId !== this.locationId) {
      this.locationId = locationId;
      this.pendingFocusSwitch = null;
      this.pendingTechSwitchId = null;
      if (isPlanet) {
        this.selectedMfgQuality = getManufacturingMaxQuality(loc);
        if (
          !loc.probed ||
          loc.owner !== 'player' ||
          (loc.focus === 'harvesting' && (!loc.harvestResources || loc.harvestResources.length === 0))
        ) {
          this.activeTab = 'colony';
        } else {
          this.activeTab = 'trade';
        }
      } else {
        this.activeTab = 'trade';
      }
      this.lastSig = '';
      this.lastRenderMs = 0;
    } else {
      this.locationId = resolvedId;
    }

    if (isPlanet && this.activeTab === 'salvage') {
      this.activeTab = 'trade';
    }
    if (!isPlanet && this.activeTab === 'colony') {
      this.activeTab = 'trade';
    }

    const now = performance.now();
    if (this.container === container && now - this.lastRenderMs < 400 && this.lastSig !== '') {
      return;
    }

    const sig = this.computeSignature(state, player, resolvedId, isPlanet);
    if (this.container === container && sig === this.lastSig) {
      return;
    }

    this.container = container;
    this.lastSig = sig;
    this.lastRenderMs = now;

    const prevScroll = container.scrollTop;
    const stats = computeShipStats(player, state.unlockedTechs);
    const cargoUsed = getPlayerCargoUsed(player);
    const isHostileShielded =
      isPlanet && loc.owner === 'bandit' && loc.defenseHp > 0;

    const subtitle = isPlanet
      ? `${ownerLabel(loc, state.playerFaction.name)} · Ring ${loc.ring}`
      : `${loc.isBlackMarket ? 'Black Market Contraband Hub' : 'Trade Space Station'} · Ring ${loc.ring}`;

    const accentColor = isPlanet
      ? loc.owner === 'player'
        ? state.playerFaction.color
        : BIOME_PALETTES[loc.biome].accent
      : loc.isBlackMarket
        ? '#d46b54'
        : '#e8a863';

    const planetTitleHtml =
      isPlanet && loc.owner === 'player'
        ? `<div class="sd-row" style="gap:7px;">${getFactionIconSvg(state.playerFaction.iconId, state.playerFaction.color, 20)}<span class="sd-title" style="font-size:16px;">${esc(loc.name)}</span>${getColonyFocusIconSvg(loc.focus, 16)}</div>`
        : `<div class="sd-title" style="font-size:16px;">${esc(loc.name)}</div>`;

    const focusTabLabel =
      isPlanet && loc.owner === 'player'
        ? loc.focus === 'harvesting'
          ? 'Harvest'
          : loc.focus === 'refining'
            ? 'Refine'
            : loc.focus === 'manufacturing'
              ? 'Manufacture'
              : 'Research'
        : 'Overview';

    const tabsHtml = isPlanet
      ? `
        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeTab === 'trade' ? 'active' : ''}" data-dock-tab="trade">${esc(focusTabLabel)}</button>
          <button type="button" class="sd-tab ${this.activeTab === 'colony' ? 'active' : ''}" data-dock-tab="colony">Colony</button>
        </div>
      `
      : `
        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeTab === 'trade' ? 'active' : ''}" data-dock-tab="trade">Trade</button>
          <button type="button" class="sd-tab ${this.activeTab === 'salvage' ? 'active' : ''}" data-dock-tab="salvage">Equipment (${loc.shopParts.length + player.inventory.length})</button>
        </div>
      `;

    let bodyHtml = '';
    if (isPlanet) {
      if (this.activeTab === 'trade') {
        bodyHtml = this.renderPlanetTradeTab(
          state,
          player,
          loc,
          stats.cargoCapacity,
          cargoUsed,
          stats.maxHp,
          isHostileShielded,
        );
      } else {
        bodyHtml = this.renderColonyTab(state, player, loc);
      }
    } else {
      if (this.activeTab === 'trade') {
        bodyHtml = this.renderStationTradeTab(
          state,
          player,
          loc,
          stats.cargoCapacity,
          cargoUsed,
          stats.maxHp,
        );
      } else {
        bodyHtml = this.renderStationSalvageTab(player, loc, stats.cargoCapacity, cargoUsed);
      }
    }

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              ${planetTitleHtml}
              <div class="sd-sub" style="color:${esc(accentColor)};">${esc(subtitle)}</div>
            </div>
            <div style="text-align:right;">
              <div class="sd-mono" style="font-size:12px;color:#e8a863;">${Math.floor(player.credits)} CR</div>
              <div class="sd-mono" style="font-size:11px;color:#88b7c4;">${Math.floor(player.cargo.relics ?? 0)} QRL · Cargo ${cargoUsed}/${stats.cargoCapacity}</div>
            </div>
          </div>
        </div>

        ${tabsHtml}

        <div id="dock-tab-content" class="sd-stack">
          ${bodyHtml}
        </div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state, resolvedId);
  }

  private computeSignature(
    state: GameState,
    player: PlayerShip,
    locationId: string,
    isPlanet: boolean,
  ): string {
    const loc = getLocationById(state, locationId);
    const cargoSig = JSON.stringify(player.cargo);
    const invSig = player.inventory.map((x) => x.id).join(',');
    const techSig = `${state.activeResearchTechId ?? ''}:${state.activeResearchPlanetId ?? ''}:${state.unlockedTechs.join(',')}:${JSON.stringify(state.techProgress ?? {})}`;
    const qrlSig = MANUFACTURING_CRATE_SLOT_ORDER.map((s) =>
      this.useQuantumRelicForCrate[s] ? '1' : '0',
    ).join('');
    if (!loc) return 'missing';
    if (isPlanet) {
      const p = loc as Planet;
      const stockSig = JSON.stringify(p.stockpile);
      const accumSig = (p.harvestResources ?? [])
        .map((r) => `${r}:${Math.round((p.harvestAccumulators?.[r] ?? 0) * 10)}:${p.deposits[r].quality}`)
        .join(',');
      return `${this.activeTab}:${this.selectedFocus}:${this.pendingFocusSwitch ?? ''}:${this.selectedScienceBranch}:${this.pendingTechSwitchId ?? ''}:${this.selectedMfgQuality}:${qrlSig}:${Math.floor(player.credits)}:${Math.round(player.hp)}:${cargoSig}:${invSig}:${techSig}:${p.probed}:${p.owner}:${p.focus}:${(p.harvestResources ?? []).join(',')}:${accumSig}:${p.colonyTier}:${p.defenseLevel ?? 0}:${Math.round(p.defenseHp)}:${p.hasRelay}:${stockSig}`;
    }
    return `${this.activeTab}:${this.selectedStationQuality}:${Math.floor(player.credits)}:${Math.round(player.hp)}:${cargoSig}:${invSig}:${techSig}:${loc.shopParts.map((sp) => sp.id).join(',')}`;
  }

  /**
   * Science Research Console (Colony Dock Only):
   * Schedules a single global technology across all 5 tech sections.
   * Switching away from a tech with applied Quantum Relics warns and requires confirmation.
   */
  private renderScienceResearchTiers(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
  ): string {
    const vaultRelics = planet.stockpile.relics ?? 0;
    const cargoRelics = player.cargo.relics ?? 0;
    const totalRelicsAvail = vaultRelics + cargoRelics;

    const activeTechId = state.activeResearchTechId;
    const activeNode = activeTechId
      ? TECH_TREE.find((t) => t.id === activeTechId) ?? null
      : null;
    const activeProgress = activeTechId ? getTechProgress(state, activeTechId) : 0;
    const activePlanet = getActiveResearchPlanet(state);

    let activeCardHtml = '';
    if (activeNode) {
      const remaining = Math.max(0, activeNode.costRelics - activeProgress);
      const pct = Math.min(
        100,
        Math.round((activeProgress / Math.max(1, activeNode.costRelics)) * 100),
      );
      const activeBranchMeta = TECH_BRANCH_META[activeNode.branch];
      activeCardHtml = `
        <div class="sd-card amber" style="padding:10px 11px;border-color:${esc(activeBranchMeta.color)}88;">
          <div class="sd-between">
            <div class="sd-row" style="gap:6px;min-width:0;">
              ${getColonyFocusIconSvg('science', 15)}
              <span class="sd-title" style="font-size:13px;">${esc(activeNode.name)}</span>
            </div>
            <span class="sd-badge ice">ACTIVE · ${activeProgress}/${activeNode.costRelics} QRL</span>
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:3px;">
            ${esc(activeNode.description)}
            ${activePlanet ? `<br/>Actively researching at <strong>${esc(activePlanet.name)}</strong>.` : ''}
          </div>
          <div class="sd-bar-track" style="margin-top:6px;">
            <div class="sd-bar-fill" style="width:${pct}%;background:${esc(activeBranchMeta.color)};"></div>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            <span class="sd-sub" style="font-size:10.5px;">
              Auto-feeds lab QRL · Avail: <strong>${totalRelicsAvail} QRL</strong>
            </span>
            <div class="sd-row" style="gap:5px;">
              <button type="button" class="sd-btn sm sage" data-fund-sci="1" ${totalRelicsAvail >= 1 ? '' : 'disabled'}>
                +1 QRL
              </button>
              ${
                remaining > 1
                  ? `<button type="button" class="sd-btn sm primary" data-fund-sci="${remaining}" ${totalRelicsAvail >= 1 ? '' : 'disabled'}>
                      ${totalRelicsAvail >= remaining ? `Complete (${remaining} QRL)` : `Fund +${totalRelicsAvail}`}
                    </button>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    } else {
      activeCardHtml = `
        <div class="sd-card amber" style="padding:10px 11px;">
          <div class="sd-row" style="gap:6px;">
            ${getColonyFocusIconSvg('science', 15)}
            <span class="sd-title">No Active Research Scheduled</span>
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:4px;">
            Select any available technology below to schedule research. Only one technology can be researched at a time — switching later discards any Quantum Relics already applied.
          </div>
        </div>
      `;
    }

    const branchTabs = TECH_BRANCH_ORDER.map((branch) => {
      const meta = TECH_BRANCH_META[branch];
      const total = TECH_TREE.filter((t) => t.branch === branch).length;
      const done = TECH_TREE.filter((t) => t.branch === branch && hasTech(state, t.id)).length;
      return `
        <button type="button" class="sd-tab ${this.selectedScienceBranch === branch ? 'active' : ''}" data-sci-branch-tab="${esc(branch)}" style="flex-direction:column;gap:1px;padding:5px 3px;font-size:10px;">
          <span>${esc(meta.short)}</span>
          <span class="sd-mono" style="font-size:9px;opacity:0.8;">${done}/${total}</span>
        </button>
      `;
    }).join('');

    const branchMeta = TECH_BRANCH_META[this.selectedScienceBranch];
    const branchNodes = TECH_TREE.filter((t) => t.branch === this.selectedScienceBranch);
    const tiers = Array.from(new Set(branchNodes.map((n) => n.tier))).sort((a, b) => a - b);

    const tiersHtml = tiers
      .map((tier) => {
        const tierNodes = branchNodes.filter((t) => t.tier === tier);
        const cardsHtml = tierNodes
          .map((node) => {
            const unlocked = hasTech(state, node.id);
            const prereqsMet = node.requires.every((reqId) => hasTech(state, reqId));
            const isTarget = !unlocked && activeTechId === node.id;
            const progress = getTechProgress(state, node.id);

            if (unlocked) {
              return `
                <div class="sd-card sage" style="padding:8px 10px;background:rgba(28,44,38,0.68);">
                  <div class="sd-between">
                    <span class="sd-title" style="font-size:12px;color:#b9dcc6;">${esc(node.name)}</span>
                    <span class="sd-badge sage">Unlocked ✓</span>
                  </div>
                  <div class="sd-sub" style="font-size:11px;margin-top:3px;">${esc(node.description)}</div>
                </div>
              `;
            }

            if (!prereqsMet) {
              const reqItems = node.requires
                .map((reqId) => {
                  const reqNode = TECH_TREE.find((t) => t.id === reqId);
                  const met = hasTech(state, reqId);
                  const name = reqNode?.name ?? reqId;
                  return `<span class="sd-badge ${met ? 'sage' : 'terra'}" style="font-size:10px;gap:4px;">${met ? '✓' : '🔒'} ${esc(name)}</span>`;
                })
                .join('');

              return `
                <div class="sd-card" style="padding:8px 10px;background:rgba(14,17,26,0.62);opacity:0.78;border-color:rgba(242,231,211,0.12);">
                  <div class="sd-between">
                    <span class="sd-title" style="font-size:12px;color:#b8bfd0;">🔒 ${esc(node.name)}</span>
                    <span class="sd-badge" style="color:#a9b0c2;">Locked</span>
                  </div>
                  <div class="sd-sub" style="font-size:11px;margin-top:3px;">${esc(node.description)}</div>
                  <div style="margin-top:6px;padding-top:5px;border-top:1px solid rgba(242,231,211,0.08);">
                    <div class="sd-row" style="gap:5px;flex-wrap:wrap;">
                      ${reqItems}
                      <span class="sd-badge ice" style="font-size:10px;gap:4px;">
                        ${getResourceIconSvg('relics', 11)}
                        <span>${node.costRelics} QRL</span>
                      </span>
                    </div>
                  </div>
                </div>
              `;
            }

            const wouldLoseRelics = Boolean(activeTechId && activeTechId !== node.id && activeProgress > 0);
            const confirmingSwitch = this.pendingTechSwitchId === node.id;

            let actionBtn = '';
            if (isTarget) {
              actionBtn = `<span class="sd-badge ice">Researching</span>`;
            } else if (wouldLoseRelics && !confirmingSwitch) {
              actionBtn = `<button type="button" class="sd-btn sm" data-stage-sci-target="${esc(node.id)}">Switch Tech</button>`;
            } else if (wouldLoseRelics && confirmingSwitch) {
              actionBtn = `<button type="button" class="sd-btn sm danger" data-set-sci-target="${esc(node.id)}">Confirm (Lose ${activeProgress} QRL)</button>`;
            } else {
              actionBtn = `<button type="button" class="sd-btn sm amber" data-set-sci-target="${esc(node.id)}">Schedule Research</button>`;
            }

            return `
              <div class="sd-card ${isTarget ? 'amber' : ''}" style="padding:8px 10px;background:${isTarget ? 'rgba(38,44,62,0.95)' : 'rgba(18,22,34,0.8)'};">
                <div class="sd-between">
                  <span class="sd-title" style="font-size:12px;">${esc(node.name)}</span>
                  <span class="sd-badge ${isTarget ? 'ice' : 'amber'}">
                    ${isTarget ? `${progress}/${node.costRelics} QRL` : `${node.costRelics} QRL`}
                  </span>
                </div>
                <div class="sd-sub" style="font-size:11px;margin-top:3px;">${esc(node.description)}</div>
                <div class="sd-between" style="margin-top:7px;">
                  <span class="sd-row sd-mono" style="gap:4px;font-size:11px;color:#88b7c4;">
                    ${getResourceIconSvg('relics', 12)}
                    <span>${progress}/${node.costRelics} Quantum Relics</span>
                  </span>
                  ${actionBtn}
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <div class="sd-section-hdr" style="margin-top:8px;">Tier ${tier}</div>
          <div class="sd-stack" style="gap:6px;">${cardsHtml}</div>
        `;
      })
      .join('');

    return `
      ${activeCardHtml}
      <div class="sd-card" style="padding:10px 11px;border-color:${esc(branchMeta.color)}66;">
        <div class="sd-tabs" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;margin-bottom:8px;">${branchTabs}</div>
        <div class="sd-sub" style="font-size:11px;color:${esc(branchMeta.color)};">
          <strong>${esc(branchMeta.name)}:</strong> ${esc(branchMeta.desc)}
        </div>
        ${tiersHtml}
      </div>
    `;
  }

  private renderPlanetTradeTab(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
    cargoCap: number,
    cargoUsed: number,
    maxHp: number,
    isHostileShielded: boolean,
  ): string {
    const needsRepair = player.hp < maxHp - 0.5;
    // Hull repairs are restricted strictly to Trade Stations and player Manufacturing colonies
    const repairBtn = `
      <button type="button" class="sd-btn sage block" id="dock-repair" ${!isHostileShielded && needsRepair ? '' : 'disabled'}>
        Repair Hull (${Math.round(player.hp)}/${Math.round(maxHp)})
      </button>
    `;

    if (isHostileShielded) {
      return `
        <div class="sd-card alert">
          <div class="sd-sub" style="color:#ffd1c7;">
            Raider orbital defense shields are active. Neutralize defenses in orbit before docking.
          </div>
        </div>
      `;
    }

    // Case A: Manufacturing Colony -> Hull Repair + 5 Slot-Specific Loot Crates
    if (planet.owner === 'player' && planet.focus === 'manufacturing') {
      return `
        ${repairBtn}
        ${this.renderManufacturingTrade(state, player, planet, cargoCap, cargoUsed)}
      `;
    }

    // Case B: Refining Colony -> Alloy Smelter ONLY (no mineral quality upgrades, no hull repair)
    if (planet.owner === 'player' && planet.focus === 'refining') {
      return this.renderRefiningTrade(state, player, planet);
    }

    // Case C: Science Colony -> Single-Queue Research Console + Quantum Synthesis Lab (no hull repair)
    if (planet.owner === 'player' && planet.focus === 'science') {
      const vaultUsed = getCargoUsed(planet.stockpile);
      const vaultCap = getColonyStorageCap(state, planet);
      const readiness = getScienceReadiness(state, planet);
      const vaultEntries = getColonyExtractOrderedEntries(planet);
      const depositCandidates = getColonyDepositOrderedEntries(state, planet, player.cargo);
      const shipFull = cargoUsed >= cargoCap;

      const recipeRows = QUALITY_ORDER.map((q) => {
        const rec = SCIENCE_RELIC_SYNTHESIS_RECIPES[q];
        const qMeta = QUALITY_META[q];
        const chancePct = Math.round(getScienceRelicChance(state, planet, q) * 100);
        const alloysAvail = getResourceCountAtLeastQuality(planet.stockpile, 'alloys', q);
        let baseAvail = 0;
        for (const r of RAW_RESOURCES) {
          baseAvail += getResourceCountAtLeastQuality(planet.stockpile, r, q);
        }
        const activeTier = readiness.readyQuality === q;
        return `
          <div class="sd-between" style="padding:5px 8px;border-radius:7px;background:${activeTier ? 'rgba(136,183,196,0.16)' : 'rgba(16,19,29,0.55)'};border:1px solid ${activeTier ? 'rgba(136,183,196,0.45)' : 'rgba(242,231,211,0.08)'};">
            <div class="sd-row" style="gap:5px;">
              <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.short)}</span>
              <span class="sd-mono" style="font-size:11px;color:#f2e7d3;">${rec.baseRequired} Base + ${rec.alloyRequired} Alloy → <strong>${chancePct}% QRL</strong></span>
            </div>
            <span class="sd-mono" style="font-size:10px;color:${baseAvail >= rec.baseRequired && alloysAvail >= rec.alloyRequired ? '#9bc4aa' : '#a9b0c2'};">
              Base ${baseAvail}/${rec.baseRequired} · ALY ${alloysAvail}/${rec.alloyRequired}
            </span>
          </div>
        `;
      }).join('');

      return `
        ${this.renderScienceResearchTiers(state, player, planet)}
        <div class="sd-card" style="padding:10px 11px;border-color:rgba(136,183,196,0.4);">
          <div class="sd-between">
            <span class="sd-title" style="color:#88b7c4;">Quantum Synthesis Lab · Lv ${planet.colonyTier}/3</span>
            <span class="sd-badge ${readiness.readyQuality ? 'sage' : 'terra'}">
              ${readiness.readyQuality ? `${QUALITY_META[readiness.readyQuality].short} · ${Math.round(readiness.activeChance * 100)}%` : 'Needs Ores + Alloys'}
            </span>
          </div>
          <div class="sd-sub" style="font-size:11px;margin:4px 0 8px;">
            Synthesizes <strong>Quantum Relics</strong> from base resources &amp; Refined Alloys stored here. Higher-quality inputs yield higher Relic odds. Vault ${vaultUsed}/${vaultCap}.
          </div>
          <div class="sd-stack" style="gap:4px;">${recipeRows}</div>
          ${
            vaultEntries.length > 0
              ? `<div class="sd-row" style="margin-top:8px;gap:5px;">
                  ${vaultEntries
                    .map((e) => {
                      const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                      return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'sage' : ''}" data-extract-res="${esc(e.id)}" data-extract-q="${esc(e.quality ?? '')}" data-extract-amt="${e.amount}" ${shipFull ? 'disabled' : ''}>
                        ↓ Ship ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}
                      </button>`;
                    })
                    .join('')}
                </div>`
              : `<div class="sd-sub" style="margin-top:6px;font-size:11px;">Vault empty — route ores &amp; alloys here or deposit below.</div>`
          }
          ${
            depositCandidates.length > 0
              ? `<div class="sd-row" style="margin-top:7px;">
                  ${depositCandidates
                    .slice(0, 6)
                    .map((e) => {
                      const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                      return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'amber' : ''}" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}" ${vaultUsed >= vaultCap ? 'disabled' : ''}>
                        ↑ Lab ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}
                      </button>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </div>
      `;
    }

    // Case D: Neutral world -> Colonization prompt (no resource purchasing or hull repair)
    if (planet.owner !== 'player') {
      return `
        <div class="sd-card amber" style="padding:12px;">
          <div class="sd-title">Unclaimed Frontier World</div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            Resources cannot be bought or sold at planetary outposts — visit <strong>Trade Space Stations</strong> for market trading and hull repairs. Use the <strong>Colony</strong> tab to survey &amp; colonize this world.
          </p>
          <button type="button" class="sd-btn primary block" data-dock-tab="colony">
            Open Colony Tab to Probe / Colonize
          </button>
        </div>
      `;
    }

    // Case E: Owned Harvesting Colony -> Deterministic rate/sec generation overview (NO credit purchasing!)
    const activeHarvests = planet.harvestResources ?? [];
    const vaultUsed = getCargoUsed(planet.stockpile);
    const vaultCap = getColonyStorageCap(state, planet);
    const stockEntries = getColonyExtractOrderedEntries(planet);
    const shipFull = cargoUsed >= cargoCap;

    if (activeHarvests.length === 0) {
      return `
        <div class="sd-card amber" style="padding:12px;">
          <div class="sd-title">Select a Harvest Resource First</div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            This Harvesting Colony has no active ore selected yet. Pick a resource in the <strong>Colony</strong> tab to start continuous mining.
          </p>
          <button type="button" class="sd-btn primary block" data-dock-tab="colony">
            Choose Harvest Ore in Colony Tab
          </button>
        </div>
      `;
    }

    const rows = activeHarvests
      .map((resId) => {
        const meta = RESOURCES[resId];
        const deposit = planet.deposits[resId];
        const quality = getEffectiveHarvestQuality(planet, resId);
        const qMeta = QUALITY_META[quality];
        const ratePerSec = getEffectiveHarvestRatePerSec(state, planet, resId);
        const accum = Math.max(0, Math.min(1, planet.harvestAccumulators?.[resId] ?? 0));
        const accumPct = Math.round(accum * 100);
        const purityPct = Math.round(deposit.purityRating * 100);
        const inVault = getResourceCount(planet.stockpile, resId, quality);
        const inHold = getResourceCount(player.cargo, resId, quality);

        return `
          <div class="sd-card sage" style="padding:10px 11px;">
            <div class="sd-between">
              <div class="sd-row" style="gap:6px;">
                ${getResourceIconSvg(resId, 16)}
                <span class="sd-title" style="color:${esc(meta.color)};">${esc(meta.name)}</span>
                <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.label)}</span>
              </div>
              <span class="sd-mono" style="font-size:12px;color:#7ea88e;font-weight:600;">+${ratePerSec.toFixed(2)}/s</span>
            </div>
            <div style="margin-top:7px;">
              <div class="sd-between" style="font-size:10.5px;color:#a9b0c2;">
                <span>Next Whole Unit Progress</span>
                <span class="sd-mono">${accumPct}%</span>
              </div>
              <div class="sd-bar-track" style="margin-top:3px;">
                <div class="sd-bar-fill" style="width:${accumPct}%;background:${esc(meta.color)};"></div>
              </div>
            </div>
            <div class="sd-between" style="margin-top:7px;font-size:11px;color:#a9b0c2;">
              <span>Purity Upgrade Chance: <strong style="color:#f2e7d3;">${purityPct}%</strong>${quality === 'high' ? ' (Max Quality)' : ' on Lv-Up'}</span>
              <span class="sd-mono">Vault ${inVault} · Hold ${inHold}</span>
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="sd-card" style="padding:9px 11px;">
        <div class="sd-between">
          <span class="sd-title">Harvesting Operations · Lv ${planet.colonyTier}/3</span>
          <span class="sd-mono" style="font-size:11px;color:${vaultUsed >= vaultCap ? '#f0957f' : '#7ea88e'};">Vault ${vaultUsed}/${vaultCap}</span>
        </div>
        <div class="sd-sub" style="font-size:11px;margin-top:4px;">
          Mines base resources continuously — each time progress reaches 100%, 1 whole unit is stored. Extract in orbit or tap below.
        </div>
        ${
          stockEntries.length > 0
            ? `<div class="sd-row" style="margin-top:7px;gap:5px;">
                ${stockEntries
                  .map((e) => {
                    const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                    return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'sage' : ''}" data-extract-res="${esc(e.id)}" data-extract-q="${esc(e.quality ?? '')}" data-extract-amt="${e.amount}" ${shipFull ? 'disabled' : ''}>↓ Ship ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}</button>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </div>
      <div class="sd-stack">${rows}</div>
    `;
  }

  private renderRefiningTrade(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
  ): string {
    const maxQ = getRefiningMaxQuality(planet);
    const readiness = getRefiningReadiness(planet);
    const vaultUsed = getCargoUsed(planet.stockpile);
    const vaultCap = getColonyStorageCap(state, planet);
    const vaultEntries = getColonyExtractOrderedEntries(planet);
    const depositOres = getColonyDepositOrderedEntries(state, planet, player.cargo);
    const stats = computeShipStats(player, state.unlockedTechs);
    const shipFull = getPlayerCargoUsed(player) >= stats.cargoCapacity;

    const recipeRows = QUALITY_ORDER.map((q) => {
      const r = REFINING_ALLOY_RECIPES[q];
      const unlocked = planet.colonyTier >= r.minColonyTier;
      const qMeta = QUALITY_META[q];
      return `
        <div class="sd-between" style="font-size:11px;opacity:${unlocked ? '1' : '0.45'};">
          <span class="sd-row" style="gap:5px;">
            ${getResourceIconSvg('alloys', 13)}
            <strong style="color:${esc(qMeta.color)};">${esc(qMeta.label)} Alloy</strong>
          </span>
          <span class="sd-mono">${r.baseRequired} ${esc(qMeta.short)}+ Base → ${r.outputBase} (+${r.synergyBonus} if mixed ores)${unlocked ? '' : ` · Lv ${r.minColonyTier}`}</span>
        </div>
      `;
    }).join('');

    return `
      <div class="sd-section-hdr" style="margin-top:0;">Alloy Refinement</div>
      <div class="sd-card amber" style="padding:10px 11px;">
        <div class="sd-between">
          <span class="sd-title">Alloy Smelter · Lv ${planet.colonyTier}/3</span>
          <span class="sd-badge ${readiness.readyQuality ? 'sage' : 'terra'}">
            ${readiness.readyQuality ? `Refining ${QUALITY_META[readiness.readyQuality].short}` : 'Needs Base Ores'}
          </span>
        </div>
        <div class="sd-sub" style="font-size:11px;margin:4px 0 8px;">
          Smelts stored base ores into <strong>Refined Alloys</strong> matching your input grade. Upgrade Harvesting colonies with high purity % for higher-grade ores. Max Output: <strong>${esc(QUALITY_META[maxQ].label)}</strong> · Vault ${vaultUsed}/${vaultCap}.
        </div>
        <div class="sd-stack" style="gap:4px;">${recipeRows}</div>
        ${
          vaultEntries.length > 0
            ? `<div class="sd-row" style="margin-top:8px;gap:5px;">
                ${vaultEntries
                  .map((e) => {
                    const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                    return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'sage' : ''}" data-extract-res="${esc(e.id)}" data-extract-q="${esc(e.quality ?? '')}" data-extract-amt="${e.amount}" ${shipFull ? 'disabled' : ''}>↓ Ship ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}</button>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
        ${
          depositOres.length > 0
            ? `<div class="sd-row" style="margin-top:7px;">
                ${depositOres
                  .slice(0, 6)
                  .map((e) => {
                    const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                    return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'amber' : ''}" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}" ${vaultUsed >= vaultCap ? 'disabled' : ''}>
                      ↑ Smelter ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}
                    </button>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </div>
    `;
  }

  private renderManufacturingTrade(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
    cargoCap: number,
    cargoUsed: number,
  ): string {
    const vaultUsed = getCargoUsed(planet.stockpile);
    const vaultCap = getColonyStorageCap(state, planet);
    const maxQ = getManufacturingMaxQuality(planet);
    const maxRank = QUALITY_RANK[maxQ];
    if (QUALITY_RANK[this.selectedMfgQuality] > maxRank) {
      this.selectedMfgQuality = maxQ;
    }

    const activeQ = this.selectedMfgQuality;
    const boxSpec = MANUFACTURING_BOX_SPECS[activeQ];
    const qMeta = QUALITY_META[activeQ];
    const hasCargoSlot = cargoUsed < cargoCap;
    const relicsAvail = getCombinedResourceTotal(planet, player, 'relics');
    const alloysAvail = getCombinedResourceTotalAtLeastQuality(planet, player, 'alloys', activeQ);

    const qualityBtns = QUALITY_ORDER.map((q) => {
      const unlocked = QUALITY_RANK[q] <= maxRank;
      const spec = MANUFACTURING_BOX_SPECS[q];
      const active = activeQ === q;
      return `
        <button type="button" class="sd-tab ${active ? 'active' : ''}" data-mfg-quality="${esc(q)}" ${unlocked ? '' : 'disabled'}>
          ${esc(QUALITY_META[q].label)}${unlocked ? '' : ` (Lv${spec.minColonyTier})`}
        </button>
      `;
    }).join('');

    const crateCards = MANUFACTURING_CRATE_SLOT_ORDER.map((slot) => {
      const slotSpec = MANUFACTURING_CRATE_SLOTS[slot];
      const costs = getCrateIngredientCosts(slot, activeQ);
      const allowRelics = boxSpec.allowRelics;
      const useQrl = allowRelics && this.useQuantumRelicForCrate[slot];
      const relicCost = useQrl ? costs.relicCost : 0;

      const baseOk = costs.baseCosts.every(
        (ing) => getCombinedResourceTotalAtLeastQuality(planet, player, ing.id, activeQ) >= ing.amount,
      );
      const alloyOk = alloysAvail >= costs.alloyCost;
      const relicOk = relicCost === 0 || relicsAvail >= relicCost;
      const canCraft = hasCargoSlot && baseOk && alloyOk && relicOk;

      const ingChips = costs.baseCosts
        .map((ing) => {
          const have = getCombinedResourceTotalAtLeastQuality(planet, player, ing.id, activeQ);
          const ok = have >= ing.amount;
          return `<span class="sd-badge" style="gap:4px;color:${ok ? '#9bc4aa' : '#f0957f'};">${getResourceIconSvg(ing.id, 12)}<span>${have}/${ing.amount} ${esc(RESOURCES[ing.id].short)}</span></span>`;
        })
        .join('');

      const relicControl = allowRelics
        ? `<label style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:#88b7c4;cursor:pointer;">
            <input type="checkbox" data-toggle-qrl="${esc(slot)}" ${useQrl ? 'checked' : ''} />
            +${costs.relicCost} ${getResourceIconSvg('relics', 12)} Relic Chance
          </label>`
        : `<span class="sd-sub" style="font-size:10px;">Relic infusion: High-Grade (Lv 3) only</span>`;

      return `
        <div class="sd-card" style="padding:10px 11px;border-color:${esc(qMeta.color)}55;">
          <div class="sd-between">
            <div>
              <div class="sd-title" style="color:${esc(qMeta.color)};">${esc(slotSpec.label)} · ${esc(qMeta.label)}</div>
              <div class="sd-sub" style="font-size:10px;">
                Odds: ${esc(useQrl ? boxSpec.relicOddsLabel : boxSpec.baseOddsLabel)}
              </div>
            </div>
            <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.short)}+</span>
          </div>
          <div class="sd-row" style="margin-top:7px;gap:5px;">
            ${ingChips}
            <span class="sd-badge" style="gap:4px;color:${alloyOk ? '#9bc4aa' : '#f0957f'};">${getResourceIconSvg('alloys', 12)}<span>${alloysAvail}/${costs.alloyCost} ALY</span></span>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            ${relicControl}
            <button type="button" class="sd-btn sm primary" data-craft-box="${esc(slot)}" ${canCraft ? '' : 'disabled'}>
              ${hasCargoSlot ? `Build ${esc(slotSpec.shortLabel)}` : 'Hold Full'}
            </button>
          </div>
        </div>
      `;
    }).join('');

    const vaultEntries = getColonyExtractOrderedEntries(planet);
    const depositCandidates = getColonyDepositOrderedEntries(state, planet, player.cargo);
    const shipFull = !hasCargoSlot;

    return `
      <div class="sd-card" style="padding:10px 11px;border-color:rgba(184,140,216,0.55);">
        <div class="sd-between">
          <span class="sd-title" style="color:#d6b8ec;">Manufacturing Foundry · Lv ${planet.colonyTier}/3</span>
          <span class="sd-mono" style="font-size:11px;color:#e8a863;">Vault ${vaultUsed}/${vaultCap}</span>
        </div>
        <div class="sd-sub" style="font-size:11px;margin-top:4px;">
          Colony level gates crate grade (Lv1 Low, Lv2 Normal, Lv3 High). Quantum Relics can only be infused on <strong>High-Grade crates</strong> for a chance at Relic-tier gear. Repairs hulls on-site.
        </div>
        ${
          vaultEntries.length > 0
            ? `<div class="sd-row" style="margin-top:7px;gap:5px;">
                ${vaultEntries
                  .map((e) => {
                    const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                    return `<button type="button" class="sd-btn sm" data-extract-res="${esc(e.id)}" data-extract-q="${esc(e.quality ?? '')}" data-extract-amt="${e.amount}" ${shipFull ? 'disabled' : ''}>↓ Ship ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}</button>`;
                  })
                  .join('')}
              </div>`
            : `<div class="sd-sub" style="margin-top:5px;font-size:11px;">Vault empty — route resources here or deposit below.</div>`
        }
        ${
          depositCandidates.length > 0
            ? `<div class="sd-row" style="margin-top:7px;">
                ${depositCandidates
                  .slice(0, 6)
                  .map((e) => {
                    const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                    return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'amber' : ''}" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}" ${vaultUsed >= vaultCap ? 'disabled' : ''}>
                      ↑ Vault ${getResourceIconSvg(e.id, 12)} ${e.amount} ${esc(qStr)}
                    </button>`;
                  })
                  .join('')}
              </div>`
            : ''
        }
      </div>

      <div class="sd-tabs">${qualityBtns}</div>
      <div class="sd-stack">${crateCards}</div>
    `;
  }

  private renderColonyTab(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
  ): string {
    const probeCost = getProbeCost();
    const probeFlying = state.probes.some((pr) => pr.targetPlanetId === planet.id);

    if (!planet.probed) {
      const canLaunch = !probeFlying && player.credits >= probeCost;
      return `
        <div class="sd-card amber">
          <div class="sd-title">Unprobed Frontier World</div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            Launch a survey probe to reveal per-resource harvest rates (/sec), starting quality, and purity % upgrade chances.
          </p>
          <button type="button" class="sd-btn primary block" id="dock-launch-probe" ${canLaunch ? '' : 'disabled'}>
            ${probeFlying ? 'Survey Probe En Route...' : `Launch Survey Probe (${probeCost} CR)`}
          </button>
        </div>
      `;
    }

    const depositsHtml = `
      <div class="sd-card" style="padding:10px 11px;">
        <div class="sd-between">
          <div class="sd-section-hdr" style="margin:0;">Planetary Deposits (Rate/s &amp; Purity %)</div>
          <span class="sd-sub" style="font-size:10px;">Purity % rolls +1 quality on Lv-Up</span>
        </div>
        <div class="sd-grid-2" style="margin-top:6px;">
          ${RAW_RESOURCES.map((r) => {
            const dep = planet.deposits[r];
            const purityPct = Math.round(dep.purityRating * 100);
            const meta = RESOURCES[r];
            const qMeta = QUALITY_META[dep.quality];
            const barPct = Math.min(100, Math.round((dep.ratePerSec / 0.45) * 100));
            return `
              <div>
                <div class="sd-between" style="font-size:11px;">
                  <span class="sd-row" style="gap:4px;color:${esc(meta.color)};">${getResourceIconSvg(r, 13)}<span>${esc(meta.name)}</span></span>
                  <span class="sd-mono" style="color:${esc(qMeta.color)};">${esc(qMeta.short)} · ${dep.ratePerSec.toFixed(2)}/s</span>
                </div>
                <div class="sd-bar-track" style="margin-top:3px;">
                  <div class="sd-bar-fill" style="width:${barPct}%;background:${esc(meta.color)};"></div>
                </div>
                <div class="sd-sub" style="font-size:9.5px;margin-top:2px;">Purity Upgrade Chance: ${purityPct}%</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    // Case 1: Owned Player Colony
    if (planet.owner === 'player') {
      const upCost = getUpgradeColonyCost(planet);
      const canUpgrade =
        planet.colonyTier < 3 &&
        player.credits >= upCost.credits &&
        getCombinedResourceTotal(planet, player, 'alloys') >= upCost.alloys &&
        getCombinedResourceTotal(planet, player, 'relics') >= upCost.relics;

      const relayTech = hasTech(state, 'rel_network');
      const canBuildRelay =
        !planet.hasRelay && relayTech && player.credits >= RELAY_BUILD_COST;

      const storageCap = getColonyStorageCap(state, planet);
      const stockTotal = getCargoUsed(planet.stockpile);
      const stockPct = Math.min(100, Math.round((stockTotal / Math.max(1, storageCap)) * 100));
      const isFull = stockTotal >= storageCap;
      const stockEntries = getColonyExtractOrderedEntries(planet);
      const shipStats = computeShipStats(player, state.unlockedTechs);
      const shipFull = getPlayerCargoUsed(player) >= shipStats.cargoCapacity;
      const switchCost = getFocusSwitchCost(planet);

      const defLevel = planet.defenseLevel ?? 0;
      const defSpec = PLANET_DEFENSE_LEVELS[defLevel] ?? PLANET_DEFENSE_LEVELS[0];
      const defCost = getPlanetDefenseUpgradeCost(planet);
      const canUpgradeDefense =
        defLevel < 4 &&
        player.credits >= defCost.credits &&
        getCombinedResourceTotal(planet, player, 'alloys') >= defCost.alloys &&
        getCombinedResourceTotal(planet, player, 'relics') >= defCost.relics;

      const liveDefShips = state.enemies.filter(
        (e) => e.kind === 'defense_ship' && e.homePlanetId === planet.id && e.hp > 0,
      ).length;
      const defDesc =
        defLevel === 0
          ? 'Unarmed outpost — invest in turrets & defense spaceships to protect routes without hiring mercenaries.'
          : defLevel < 3
            ? 'Auto-turrets attack nearby hostile ships (Lv 3 unlocks Defense Spaceships).'
            : `Orbital turrets + 4 mines + ${liveDefShips}/${defSpec.defenseShips} Defense Ship${defSpec.defenseShips > 1 ? 's' : ''} patrolling routes.`;

      const focusBtns = FOCUS_OPTIONS.map((f) => {
        const meta = COLONY_FOCUSES[f];
        const active = planet.focus === f;
        const confirming = this.pendingFocusSwitch === f;
        if (active) {
          return `
            <button type="button" class="sd-btn sm sage" disabled style="border-color:${esc(meta.color)};">
              ${getColonyFocusIconSvg(f, 13)}<span>${esc(meta.short)}</span><span style="opacity:0.9;">ACTIVE</span>
            </button>
          `;
        }
        if (confirming) {
          const canAfford = player.credits >= switchCost;
          return `
            <button type="button" class="sd-btn sm danger" data-confirm-focus="${esc(f)}" ${canAfford ? '' : 'disabled'}>
              Confirm ${esc(meta.short)} (-${switchCost}CR · Lv1)
            </button>
          `;
        }
        return `
          <button type="button" class="sd-btn sm" data-stage-focus="${esc(f)}">
            ${getColonyFocusIconSvg(f, 13)}<span>${esc(meta.short)} (-${switchCost}CR)</span>
          </button>
        `;
      }).join('');

      const maxHarvestSlots = getMaxHarvestSlots(planet);
      const activeHarvests = planet.harvestResources ?? [];
      const harvestPicker =
        planet.focus === 'harvesting'
          ? `
            <div class="sd-section-hdr" style="margin-top:10px;">
              Active Harvest (${activeHarvests.length}/${maxHarvestSlots} · Upgrade rolls Purity % for higher quality)
            </div>
            ${
              activeHarvests.length === 0
                ? `<div class="sd-sub" style="font-size:11px;margin-bottom:6px;color:#e8a863;">Select an ore below to begin continuous mining.</div>`
                : ''
            }
            <div class="sd-grid-2">
              ${RAW_RESOURCES.map((res) => {
                const dep = planet.deposits[res];
                const meta = RESOURCES[res];
                const effectiveQ = getEffectiveHarvestQuality(planet, res);
                const effMeta = QUALITY_META[effectiveQ];
                const rate = getEffectiveHarvestRatePerSec(state, planet, res);
                const purityPct = Math.round(dep.purityRating * 100);
                const sel = activeHarvests.includes(res);
                return `
                  <button type="button" class="sd-card" data-toggle-harvest="${esc(res)}" style="text-align:left;padding:8px 10px;cursor:pointer;border-color:${sel ? meta.color : 'rgba(242,231,211,0.14)'};background:${sel ? 'rgba(42,52,68,0.95)' : 'rgba(20,24,36,0.85)'};">
                    <div class="sd-between">
                      <span class="sd-row" style="gap:5px;">
                        ${getResourceIconSvg(res, 14)}
                        <span class="sd-title" style="font-size:12px;color:${esc(meta.color)};">${esc(meta.name)}</span>
                      </span>
                      <span class="sd-badge ${esc(effMeta.badgeClass)}">${esc(effMeta.short)}</span>
                    </div>
                    <div class="sd-between" style="margin-top:4px;font-size:10px;color:#a9b0c2;">
                      <span>${rate.toFixed(2)}/s · ${purityPct}% Purity</span>
                      ${sel ? `<span style="color:#7ea88e;font-weight:700;">ACTIVE ✓</span>` : `<span>Tap to select</span>`}
                    </div>
                  </button>
                `;
              }).join('')}
            </div>
          `
          : '';

      const depositCandidates = getColonyDepositOrderedEntries(state, planet, player.cargo);
      const depositRowsHtml =
        depositCandidates.length > 0
          ? `<div class="sd-stack" style="gap:5px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(242,231,211,0.08);">
              <div class="sd-sub" style="font-size:10px;">Deposit from Ship Hold (Planet needs listed first):</div>
              ${depositCandidates
                .map((e) => {
                  const meta = RESOURCES[e.id];
                  const qMeta = e.quality ? QUALITY_META[e.quality] : null;
                  const qTag = qMeta
                    ? `<span class="sd-badge ${esc(qMeta.badgeClass)}" style="padding:1px 5px;font-size:9px;">${esc(qMeta.short)}</span>`
                    : '';
                  const needBadge = e.isPrimary
                    ? `<span class="sd-badge amber" style="padding:1px 5px;font-size:8.5px;">NEED</span>`
                    : '';
                  return `
                    <div class="sd-between" style="padding:4px 6px;border-radius:8px;background:rgba(24,29,44,0.8);">
                      <span class="sd-row" style="gap:5px;font-size:11px;">
                        ${getResourceIconSvg(e.id, 13)}
                        <span style="color:${esc(meta.color)};font-weight:600;">${esc(meta.name)}</span>
                        ${qTag}
                        ${needBadge}
                        <span class="sd-mono" style="color:#a9b0c2;">×${e.amount}</span>
                      </span>
                      <div class="sd-row" style="gap:4px;">
                        <button type="button" class="sd-btn sm" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="1" ${isFull ? 'disabled' : ''}>+1</button>
                        ${
                          e.amount > 1
                            ? `<button type="button" class="sd-btn sm amber" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}" ${isFull ? 'disabled' : ''}>All (${e.amount})</button>`
                            : ''
                        }
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>`
          : '';

      return `
        ${depositsHtml}
        <div class="sd-card sage">
          <div class="sd-between">
            <span class="sd-title">Colony Level ${planet.colonyTier}/3</span>
            <span class="sd-badge ${planet.hasRelay ? 'ice' : ''}">${planet.hasRelay ? 'Relay Active' : 'No Relay'}</span>
          </div>

          <div style="margin-top:8px;">
            <div class="sd-between" style="font-size:11px;">
              <span>Colony Storage ${isFull ? '(FULL — Production Halted)' : ''}</span>
              <span class="sd-mono" style="color:${isFull ? '#f0957f' : '#f2e7d3'};">${stockTotal}/${storageCap}</span>
            </div>
            <div class="sd-bar-track" style="margin-top:3px;">
              <div class="sd-bar-fill" style="width:${stockPct}%;background:${isFull ? '#d46b54' : '#7ea88e'};"></div>
            </div>
          </div>

          <div class="sd-section-hdr" style="margin-top:10px;">Specialization (Switching costs ${switchCost} CR &amp; resets to Lv 1)</div>
          <div class="sd-grid-2">${focusBtns}</div>

          ${harvestPicker}

          <div class="sd-stack" style="margin-top:10px;">
            ${
              planet.colonyTier < 3
                ? `<button type="button" class="sd-btn primary block" id="dock-upgrade-colony" ${canUpgrade ? '' : 'disabled'}>
                    Upgrade to Lv ${planet.colonyTier + 1} (${upCost.credits} CR + ${upCost.alloys} ALY + ${upCost.relics} QRL)
                  </button>
                  ${
                    !canUpgrade
                      ? `<div class="sd-sub" style="font-size:10px;color:#a9b0c2;">
                          ${
                            getCombinedResourceTotal(planet, player, 'relics') < upCost.relics
                              ? 'Need Quantum Relics: synthesize at a Science colony or clear High-difficulty Events.'
                              : getCombinedResourceTotal(planet, player, 'alloys') < upCost.alloys
                                ? 'Need Refined Alloys: smelt ores at a Refining colony or buy at a Trade Station.'
                                : `Need ${upCost.credits} CR: sell cargo at Trade Stations or clear Frontier Events.`
                          }
                        </div>`
                      : ''
                  }`
                : `<div class="sd-badge sage" style="justify-content:center;padding:6px;">Maximum Colony Level 3 Reached</div>`
            }

            <div class="sd-card" style="padding:9px 10px;background:rgba(16,19,29,0.7);">
              <div class="sd-between">
                <span class="sd-title" style="font-size:13px;">Orbital Defenses · Lv ${defLevel}/4</span>
                <span class="sd-badge ${defLevel >= 3 ? 'ice' : defLevel > 0 ? 'amber' : ''}">${esc(defSpec.label)}</span>
              </div>
              <div class="sd-sub" style="font-size:11px;margin:4px 0 8px;">
                ${esc(defDesc)}
              </div>
              ${
                defLevel < 4
                  ? `<button type="button" class="sd-btn amber block" id="dock-upgrade-defense" ${canUpgradeDefense ? '' : 'disabled'}>
                      Upgrade Defenses Lv ${defCost.nextLevel}: ${esc(defCost.label)} (${defCost.credits} CR${defCost.alloys > 0 ? ` + ${defCost.alloys} ALY` : ''}${defCost.relics > 0 ? ` + ${defCost.relics} QRL` : ''})
                    </button>`
                  : `<div class="sd-badge ice" style="justify-content:center;padding:6px;">Heavy Defense Escort Squadron Active</div>`
              }
            </div>

            <div class="sd-card" style="padding:9px 10px;background:rgba(16,19,29,0.7);">
              <div class="sd-between">
                <span class="sd-title" style="font-size:13px;">Planetary Storage (${stockTotal}/${storageCap})</span>
                <span class="sd-sub" style="font-size:10px;">Tap item to extract (Outputs first)</span>
              </div>
              ${
                stockEntries.length > 0
                  ? `<div class="sd-row" style="margin-top:7px;gap:6px;">
                      ${stockEntries
                        .map((e) => {
                          const qMeta = e.quality ? QUALITY_META[e.quality] : null;
                          const qStr = qMeta ? ` [${qMeta.short}]` : '';
                          return `<button type="button" class="sd-btn sm ${e.isPrimary ? 'sage' : ''}" data-extract-res="${esc(e.id)}" data-extract-q="${esc(e.quality ?? '')}" data-extract-amt="${e.amount}" ${shipFull ? 'disabled' : ''}>↓ ${getResourceIconSvg(e.id, 13)}<span>${esc(RESOURCES[e.id].short)}${esc(qStr)} ×${e.amount}</span></button>`;
                        })
                        .join('')}
                    </div>`
                  : `<div class="sd-sub" style="margin-top:5px;font-size:11px;">Storage empty — colony produces automatically until full.</div>`
              }
              ${depositRowsHtml}
            </div>

            ${
              !planet.hasRelay
                ? `<button type="button" class="sd-btn block" id="dock-build-relay" ${canBuildRelay ? '' : 'disabled'}>
                    ${
                      relayTech
                        ? `Build Subspace Relay (${RELAY_BUILD_COST} CR)`
                        : 'Build Subspace Relay (Requires Relay Network Tech)'
                    }
                  </button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    // Case 2: Neutral OR Defeated Raider Holdout -> Colonize
    if (planet.owner === 'neutral' || planet.defenseHp <= 0) {
      const colCost = getColonizeCost(planet);
      const alloysHeld = getResourceCount(player.cargo, 'alloys');
      const canColonize =
        player.credits >= colCost.credits &&
        alloysHeld >= colCost.alloys;

      const focusCards = FOCUS_OPTIONS.map((f) => {
        const meta = COLONY_FOCUSES[f];
        const selected = this.selectedFocus === f;
        return `
          <button type="button" class="sd-card" data-pick-focus="${esc(f)}" style="text-align:left;cursor:pointer;border-color:${selected ? meta.color : 'rgba(242,231,211,0.14)'};background:${selected ? 'rgba(42,48,70,0.95)' : 'rgba(22,26,40,0.85)'};">
            <div class="sd-between">
              <span class="sd-row" style="gap:5px;">
                ${getColonyFocusIconSvg(f, 14)}
                <span class="sd-title" style="color:${esc(meta.color)};font-size:13px;">${esc(meta.name)}</span>
              </span>
              ${selected ? `<span class="sd-badge amber">SELECTED</span>` : ''}
            </div>
            <div class="sd-sub" style="font-size:11px;margin-top:4px;">${esc(meta.desc)}</div>
          </button>
        `;
      }).join('');

      const focusNote =
        this.selectedFocus === 'harvesting'
          ? `<div class="sd-sub" style="font-size:11px;margin-top:8px;color:#e8a863;">After colonizing, select your active harvest ore in the Colony tab to start continuous extraction.</div>`
          : this.selectedFocus === 'science'
            ? `<div class="sd-sub" style="font-size:11px;margin-top:8px;color:#88b7c4;">After colonizing, schedule &amp; fund technologies one at a time in the Research tab.</div>`
            : this.selectedFocus === 'manufacturing'
              ? `<div class="sd-sub" style="font-size:11px;margin-top:8px;color:#d6b8ec;">Manufacturing colonies craft ship gear crates and also provide on-site hull repair.</div>`
              : '';

      const missingHint = !canColonize
        ? `<div class="sd-sub" style="font-size:10px;margin-top:6px;color:#f0957f;">
            ${
              colCost.alloys > 0 && alloysHeld < colCost.alloys
                ? `Need ${colCost.alloys} Refined Alloys in ship hold (${alloysHeld}/${colCost.alloys}) — smelt ores at a Refining colony or buy Alloys at a Trade Station.`
                : `Need ${colCost.credits} CR — sell cargo at a Trade Station or clear a Frontier Event.`
            }
          </div>`
        : '';

      return `
        ${depositsHtml}
        <div class="sd-card amber">
          <div class="sd-title">Colonize ${esc(planet.name)}</div>
          <div class="sd-sub" style="margin:4px 0 8px;">
            Choose a Colony Type (switching later incurs a credit fee &amp; resets to Lv 1).
          </div>
          <div class="sd-grid-2">${focusCards}</div>
          ${focusNote}
          <button type="button" class="sd-btn primary block" id="dock-colonize" style="margin-top:10px;" ${canColonize ? '' : 'disabled'}>
            Colonize Planet (${colCost.credits} CR${colCost.alloys > 0 ? ` + ${colCost.alloys} Alloys` : ''})
          </button>
          ${missingHint}
        </div>
      `;
    }

    // Case 3: Active Raider Holdout
    return `
      ${depositsHtml}
      <div class="sd-card alert">
        <div class="sd-title">Raider Holdout — Orbital Siege Required</div>
        <p class="sd-sub" style="margin:6px 0 0;">
          Destroy the Raider orbital defense turrets (${Math.round(planet.defenseHp)}/${Math.round(planet.maxDefenseHp)} HP remaining) while flying in orbit to clear this world for colonization.
        </p>
      </div>
    `;
  }

  private renderStationTradeTab(
    state: GameState,
    player: PlayerShip,
    station: Station,
    cargoCap: number,
    cargoUsed: number,
    maxHp: number,
  ): string {
    const needsRepair = player.hp < maxHp - 0.5;
    const freeSpace = cargoCap - cargoUsed;
    const preview = getStationCargoPreview(state, station, player);
    const relicsHeld = player.cargo.relics ?? 0;
    const q = this.selectedStationQuality;
    const qMeta = QUALITY_META[q];

    const qualityTabs = QUALITY_ORDER.map((qual) => `
      <button type="button" class="sd-tab ${q === qual ? 'active' : ''}" data-station-quality="${esc(qual)}">
        ${esc(QUALITY_META[qual].label)} Grade
      </button>
    `).join('');

    // Always allow buying & selling ALL 4 Base Resources AND Refined Alloys at Trade Stations!
    const marketRows = RATED_RESOURCES.map((resId) => {
      const meta = RESOURCES[resId];
      const buyPrice = getResourcePrice(state, station.id, resId, 'buy', player, q);
      const sellPrice = getResourcePrice(state, station.id, resId, 'sell', player, q);
      const signal = getStationMarketSignal(state, station, resId, player, q);
      const heldAtQ = getResourceCount(player.cargo, resId, q);
      const totalHeld = getResourceCount(player.cargo, resId);
      const canBuy1 = freeSpace >= 1 && player.credits >= buyPrice;
      const canBuy5 = freeSpace >= 5 && player.credits >= buyPrice * 5;
      const buySigBadge =
        signal.stationBuys === 'high'
          ? `<span class="sd-badge sage" style="font-size:9px;padding:1px 5px;">Buying High</span>`
          : signal.stationBuys === 'low'
            ? `<span class="sd-badge terra" style="font-size:9px;padding:1px 5px;">Buying Low</span>`
            : '';
      const sellSigBadge =
        signal.stationSells === 'low'
          ? `<span class="sd-badge ice" style="font-size:9px;padding:1px 5px;">Selling Low</span>`
          : signal.stationSells === 'high'
            ? `<span class="sd-badge amber" style="font-size:9px;padding:1px 5px;">Selling High</span>`
            : '';
      return `
        <div class="sd-card" style="padding:10px 11px;">
          <div class="sd-between">
            <div class="sd-row" style="gap:5px;">
              ${getResourceIconSvg(resId, 16)}
              <span class="sd-title" style="color:${esc(meta.color)};">${esc(meta.name)}</span>
              <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.short)}</span>
              ${buySigBadge}
              ${sellSigBadge}
            </div>
            <span class="sd-mono" style="font-size:11px;">Hold: <strong>${heldAtQ}</strong>${totalHeld > heldAtQ ? ` (${totalHeld} all)` : ''}</span>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            <div class="sd-mono" style="font-size:11px;">
              <span style="color:#e8a863;">Buy ${buyPrice}</span> · <span style="color:#7ea88e;">Sell ${sellPrice} CR</span>
            </div>
            <div class="sd-row" style="gap:5px;">
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-quality="${esc(q)}" data-amt="1" ${canBuy1 ? '' : 'disabled'}>+1</button>
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-quality="${esc(q)}" data-amt="5" ${canBuy5 ? '' : 'disabled'}>+5</button>
              <button type="button" class="sd-btn sm sage" data-trade-sell="${esc(resId)}" data-quality="${esc(q)}" data-amt="1" ${heldAtQ >= 1 ? '' : 'disabled'}>-1</button>
              <button type="button" class="sd-btn sm sage" data-trade-sell="${esc(resId)}" data-quality="${esc(q)}" data-amt="${Math.max(1, heldAtQ)}" ${heldAtQ >= 1 ? '' : 'disabled'}>All</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Contraband row (buyable at Black Market, sellable anywhere)
    const blkHeld = player.cargo.contraband ?? 0;
    const blkBuy = getResourcePrice(state, station.id, 'contraband', 'buy', player);
    const blkSell = getResourcePrice(state, station.id, 'contraband', 'sell', player);
    const contrabandCard =
      station.isBlackMarket || blkHeld > 0
        ? `
          <div class="sd-card alert" style="padding:10px 11px;">
            <div class="sd-between">
              <div class="sd-row" style="gap:6px;">
                ${getResourceIconSvg('contraband', 16)}
                <span class="sd-title" style="color:#d46b54;">Drift Contraband</span>
              </div>
              <span class="sd-mono" style="font-size:11px;">Hold: <strong>${blkHeld}</strong></span>
            </div>
            <div class="sd-between" style="margin-top:8px;">
              <div class="sd-mono" style="font-size:11px;">
                ${station.isBlackMarket ? `<span style="color:#e8a863;">Buy ${blkBuy}</span> · ` : ''}<span style="color:#7ea88e;">Sell ${blkSell} CR</span>
              </div>
              <div class="sd-row" style="gap:5px;">
                ${
                  station.isBlackMarket
                    ? `<button type="button" class="sd-btn sm" data-trade-buy="contraband" data-amt="1" ${freeSpace >= 1 && player.credits >= blkBuy ? '' : 'disabled'}>+1</button>`
                    : ''
                }
                <button type="button" class="sd-btn sm sage" data-trade-sell="contraband" data-amt="${Math.max(1, blkHeld)}" ${blkHeld >= 1 ? '' : 'disabled'}>Sell All</button>
              </div>
            </div>
          </div>
        `
        : '';

    const relicExchangeCard = `
      <div class="sd-card" style="border-color:rgba(136,183,196,0.5);">
        <div class="sd-between">
          <div class="sd-row" style="gap:7px;">
            ${getResourceIconSvg('relics', 17)}
            <div>
              <div class="sd-title">Quantum Relic Credit Exchange</div>
              <div class="sd-sub" style="font-size:11px;">
                Convert Quantum Relics into Credits (+${preview.relicUnitPrice} CR each). Kept safe by Sell All Cargo.
              </div>
            </div>
          </div>
          <span class="sd-badge ice sd-mono">${relicsHeld} QRL</span>
        </div>
        <div class="sd-row" style="margin-top:8px;justify-content:flex-end;">
          <button type="button" class="sd-btn sm sage" data-trade-sell="relics" data-amt="1" ${relicsHeld >= 1 ? '' : 'disabled'}>
            Sell 1 (+${preview.relicUnitPrice} CR)
          </button>
          <button type="button" class="sd-btn sm primary" data-trade-sell="relics" data-amt="${Math.max(1, relicsHeld)}" ${relicsHeld >= 1 ? '' : 'disabled'}>
            Sell All (+${preview.relicCreditValue} CR)
          </button>
        </div>
      </div>
    `;

    return `
      <div class="sd-row">
        <button type="button" class="sd-btn primary" style="flex:1;" id="dock-sell-all" ${preview.totalSellValue > 0 ? '' : 'disabled'}>
          Sell All Cargo (+${preview.totalSellValue} CR)
        </button>
        <button type="button" class="sd-btn sage" id="dock-repair" ${needsRepair ? '' : 'disabled'}>
          Repair (${Math.round(player.hp)}/${Math.round(maxHp)})
        </button>
      </div>

      ${relicExchangeCard}

      <div class="sd-section-hdr">Station Commodity Exchange (Base Ores &amp; Refined Alloys)</div>
      <div class="sd-tabs">${qualityTabs}</div>
      <div class="sd-stack">
        ${marketRows}
        ${contrabandCard}
      </div>
    `;
  }

  private renderStationSalvageTab(
    player: PlayerShip,
    station: Station,
    cargoCap: number,
    cargoUsed: number,
  ): string {
    const hasCargoSpace = cargoUsed < cargoCap;

    const sellCards =
      player.inventory.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No unequipped ship equipment in cargo hold to sell.</div></div>`
        : player.inventory
            .map((part) => {
              const rarity = RARITY_META[part.rarity];
              const sellPrice = Math.max(15, Math.round(part.value * 0.65));
              return `
                <div class="sd-card" style="padding:10px 11px;border-color:${esc(rarity.color)}55;">
                  <div class="sd-between">
                    <div>
                      <div class="sd-title" style="color:${esc(rarity.color)};">${esc(part.name)}</div>
                      <div class="sd-sub" style="font-size:11px;text-transform:uppercase;">${esc(part.slot)} · Tier ${part.tier}</div>
                    </div>
                    <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
                  </div>
                  <div class="sd-between" style="margin-top:7px;">
                    <span class="sd-mono" style="font-size:11px;color:#d6d0c4;">${esc(formatPartSummary(part))}</span>
                    <button type="button" class="sd-btn sm sage" data-sell-part="${esc(part.id)}">
                      Sell (+${sellPrice} CR)
                    </button>
                  </div>
                </div>
              `;
            })
            .join('');

    const buyCards =
      station.shopParts.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No station parts currently in stock.</div></div>`
        : station.shopParts
            .map((part) => {
              const rarity = RARITY_META[part.rarity];
              const canBuy = hasCargoSpace && player.credits >= part.value;
              return `
                <div class="sd-card" style="padding:10px 11px;border-color:${esc(rarity.color)}55;">
                  <div class="sd-between">
                    <div>
                      <div class="sd-title" style="color:${esc(rarity.color)};">${esc(part.name)}</div>
                      <div class="sd-sub" style="font-size:11px;text-transform:uppercase;">${esc(part.slot)} · Tier ${part.tier} · 1 Cargo Slot</div>
                    </div>
                    <div class="sd-row" style="gap:5px;">
                      <span class="sd-badge amber sd-mono">⚡${part.energyCost}</span>
                      <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
                    </div>
                  </div>
                  <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:5px;">
                    ${esc(formatPartSummary(part))}
                  </div>
                  <div class="sd-between" style="margin-top:8px;">
                    <span class="sd-mono" style="font-size:12px;color:#e8a863;">${part.value} CR</span>
                    <button type="button" class="sd-btn sm primary" data-buy-part="${esc(part.id)}" ${canBuy ? '' : 'disabled'}>
                      ${hasCargoSpace ? 'Buy Part' : 'Hold Full'}
                    </button>
                  </div>
                </div>
              `;
            })
            .join('');

    return `
      <div class="sd-section-hdr">Sell Ship Equipment (Station Exclusive · ${player.inventory.length} in Hold)</div>
      <div class="sd-stack">${sellCards}</div>

      <div class="sd-section-hdr" style="margin-top:8px;">Buy Station Equipment (${station.shopParts.length})</div>
      <div class="sd-stack">${buyCards}</div>
    `;
  }

  private dispatchAndRefresh(
    state: GameState,
    cmd: Parameters<IGameTransport['sendCommand']>[0],
  ): void {
    this.transport.sendCommand(cmd);
    this.lastSig = '';
    this.lastRenderMs = 0;
    if (this.container && this.locationId) {
      this.render(this.container, this.transport.getState() ?? state, this.locationId);
    }
  }

  private bindEvents(
    container: HTMLElement,
    state: GameState,
    locationId: string,
  ): void {
    const pid = state.localPlayerId;

    container.querySelectorAll<HTMLElement>('[data-dock-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.dockTab as DockTab | undefined;
        if (!tab) return;
        this.activeTab = tab;
        this.pendingFocusSwitch = null;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-mfg-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.mfgQuality as ResourceQuality | undefined;
        if (!q) return;
        this.selectedMfgQuality = q;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-station-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.stationQuality as ResourceQuality | undefined;
        if (!q) return;
        this.selectedStationQuality = q;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelector('#dock-sell-all')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'sell_all_cargo',
        playerId: pid,
        locationId,
      });
    });

    container.querySelector('#dock-repair')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'repair_ship',
        playerId: pid,
        locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-trade-buy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.tradeBuy as ResourceId | undefined;
        const quality = (btn.dataset.quality || undefined) as ResourceQuality | undefined;
        const amount = Number(btn.dataset.amt ?? '1');
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'trade_resource',
          playerId: pid,
          locationId,
          resourceId,
          quality,
          amount,
          action: 'buy',
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-trade-sell]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.tradeSell as ResourceId | undefined;
        const quality = (btn.dataset.quality || undefined) as ResourceQuality | undefined;
        const amount = Number(btn.dataset.amt ?? '1');
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'trade_resource',
          playerId: pid,
          locationId,
          resourceId,
          quality,
          amount,
          action: 'sell',
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-sci-branch-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const branch = btn.dataset.sciBranchTab as TechBranch | undefined;
        if (!branch) return;
        this.selectedScienceBranch = branch;
        this.pendingTechSwitchId = null;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-stage-sci-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const techId = btn.dataset.stageSciTarget;
        if (!techId) return;
        this.pendingTechSwitchId = techId;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-set-sci-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const techId = btn.dataset.setSciTarget;
        if (!techId) return;
        this.pendingTechSwitchId = null;
        this.dispatchAndRefresh(state, {
          type: 'set_science_target',
          playerId: pid,
          planetId: locationId,
          techId,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-fund-sci]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const amount = Number(btn.dataset.fundSci ?? '1');
        this.dispatchAndRefresh(state, {
          type: 'fund_science_research',
          playerId: pid,
          planetId: locationId,
          amount,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-deposit-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.depositRes as ResourceId | undefined;
        const quality = (btn.dataset.depositQ || undefined) as ResourceQuality | undefined;
        const amount = Number(btn.dataset.depositAmt ?? '1');
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'deposit_colony_cargo',
          playerId: pid,
          planetId: locationId,
          resourceId,
          quality,
          amount,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-extract-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.extractRes as ResourceId | undefined;
        const quality = (btn.dataset.extractQ || undefined) as ResourceQuality | undefined;
        const amount = Number(btn.dataset.extractAmt ?? '1');
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'extract_colony_cargo',
          playerId: pid,
          planetId: locationId,
          resourceId,
          quality,
          amount,
        });
      });
    });

    container.querySelectorAll<HTMLInputElement>('[data-toggle-qrl]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const slot = chk.dataset.toggleQrl as PartSlotType | undefined;
        if (!slot) return;
        this.useQuantumRelicForCrate[slot] = chk.checked;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-craft-box]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.craftBox as PartSlotType | undefined;
        if (!slot) return;
        const allowRelics = MANUFACTURING_BOX_SPECS[this.selectedMfgQuality].allowRelics;
        this.dispatchAndRefresh(state, {
          type: 'craft_equipment_box',
          playerId: pid,
          planetId: locationId,
          slot,
          quality: this.selectedMfgQuality,
          useQuantumRelic: allowRelics ? this.useQuantumRelicForCrate[slot] : false,
        });
      });
    });

    container.querySelector('#dock-launch-probe')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'launch_probe',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-pick-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const focus = btn.dataset.pickFocus as ColonyFocus | undefined;
        if (!focus) return;
        this.selectedFocus = focus;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelector('#dock-colonize')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'colonize_planet',
        playerId: pid,
        planetId: locationId,
        focus: this.selectedFocus,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-stage-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const focus = btn.dataset.stageFocus as ColonyFocus | undefined;
        if (!focus) return;
        this.pendingFocusSwitch = focus;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-confirm-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const focus = btn.dataset.confirmFocus as ColonyFocus | undefined;
        if (!focus) return;
        this.pendingFocusSwitch = null;
        this.pendingTechSwitchId = null;
        this.dispatchAndRefresh(state, {
          type: 'set_colony_focus',
          playerId: pid,
          planetId: locationId,
          focus,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-toggle-harvest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.toggleHarvest as RawResourceId | undefined;
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'toggle_harvest_resource',
          playerId: pid,
          planetId: locationId,
          resourceId,
        });
      });
    });

    container.querySelector('#dock-upgrade-colony')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'upgrade_colony',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelector('#dock-upgrade-defense')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'upgrade_planet_defense',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelector('#dock-build-relay')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'build_relay',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-buy-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.dataset.buyPart;
        if (!partId) return;
        this.dispatchAndRefresh(state, {
          type: 'buy_shop_part',
          playerId: pid,
          locationId,
          partId,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-sell-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.dataset.sellPart;
        if (!partId) return;
        this.dispatchAndRefresh(state, {
          type: 'sell_part',
          playerId: pid,
          locationId,
          partId,
        });
      });
    });
  }

  destroy(): void {
    this.container = null;
    this.locationId = null;
    this.pendingFocusSwitch = null;
    this.pendingTechSwitchId = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
