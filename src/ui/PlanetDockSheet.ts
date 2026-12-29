import {
  BIOME_PALETTES,
  COLONY_FOCUSES,
  COLONY_UPKEEP_INTERVAL,
  getCargoUsed,
  getResourceCount,
  getResourceCountAtLeastQuality,
  listCargoEntries,
  MANUFACTURING_BOX_SPECS,
  PLANET_DEFENSE_LEVELS,
  QUALITY_META,
  QUALITY_ORDER,
  QUALITY_RANK,
  QUANTUM_RELIC_RP_VALUE,
  RARITY_META,
  RAW_RESOURCES,
  RELAY_BUILD_COST,
  RESOURCES,
} from '../core/constants';
import type {
  ColonyFocus,
  GameState,
  Planet,
  PlayerShip,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  ShipPart,
  Station,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getFactionIconSvg } from '../render/factionIcons';
import {
  getBestDepositResource,
  getColonizeCost,
  getColonyStorageCap,
  getColonyUpkeepCost,
  getCombinedRawTotalByQuality,
  getCombinedResourceTotal,
  getPlanetDefenseUpgradeCost,
  getProbeCost,
  getRefiningMaxQuality,
  getUpgradeColonyCost,
} from '../sim/colonies';
import {
  getLocationById,
  getResourcePrice,
  getStationCargoPreview,
} from '../sim/economy';
import {
  computeShipStats,
  formatPartSummary,
  getEquipmentUpgradeSpec,
} from '../sim/lootGen';
import { getCurrentPlanetQuest, getPlanetQuestChain } from '../sim/quests';
import { hasTech } from '../sim/techTree';

type DockTab = 'trade' | 'colony' | 'quest' | 'salvage';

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
  if (planet.debt > 0) return `Defaulted Colony (${planet.debt} CR Debt)`;
  return 'Neutral Frontier World';
}

export class PlanetDockSheet {
  private container: HTMLElement | null = null;
  private locationId: string | null = null;
  private activeTab: DockTab = 'trade';
  private selectedFocus: ColonyFocus = 'harvesting';
  private selectedHarvestRes: RawResourceId = 'silica';
  private useQuantumRelicForBox: Record<ResourceQuality, boolean> = {
    low: false,
    normal: false,
    high: false,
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
      this.activeTab = 'trade';
      if (isPlanet) {
        this.selectedHarvestRes = loc.harvestResource ?? getBestDepositResource(loc);
      }
      this.lastSig = '';
      this.lastRenderMs = 0;
    } else {
      this.locationId = resolvedId;
    }

    if (isPlanet && this.activeTab === 'salvage') {
      this.activeTab = 'trade';
    }
    if (!isPlanet && (this.activeTab === 'colony' || this.activeTab === 'quest')) {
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
    const cargoUsed = getCargoUsed(player.cargo);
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
        ? `<div class="sd-row" style="gap:7px;">${getFactionIconSvg(state.playerFaction.iconId, state.playerFaction.color, 20)}<span class="sd-title" style="font-size:16px;">${esc(loc.name)}</span></div>`
        : `<div class="sd-title" style="font-size:16px;">${esc(loc.name)}</div>`;

    const curQuest = isPlanet ? getCurrentPlanetQuest(state, loc.id) : null;
    const questBadge =
      curQuest?.status === 'ready_to_turn_in'
        ? ' ★'
        : curQuest?.status === 'available'
          ? ' !'
          : '';

    const tabsHtml = isPlanet
      ? `
        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeTab === 'trade' ? 'active' : ''}" data-dock-tab="trade">Trade</button>
          <button type="button" class="sd-tab ${this.activeTab === 'colony' ? 'active' : ''}" data-dock-tab="colony">Colony</button>
          <button type="button" class="sd-tab ${this.activeTab === 'quest' ? 'active' : ''}" data-dock-tab="quest">Quest${questBadge}</button>
        </div>
      `
      : `
        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeTab === 'trade' ? 'active' : ''}" data-dock-tab="trade">Trade</button>
          <button type="button" class="sd-tab ${this.activeTab === 'salvage' ? 'active' : ''}" data-dock-tab="salvage">Salvage (${loc.shopParts.length})</button>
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
      } else if (this.activeTab === 'colony') {
        bodyHtml = this.renderColonyTab(state, player, loc);
      } else {
        bodyHtml = this.renderPlanetQuestTab(state, player, loc);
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
        bodyHtml = this.renderStationSalvageTab(player, loc.shopParts);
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
              <div class="sd-mono" style="font-size:11px;color:#7ea88e;">${Math.floor(player.researchPoints)} RP · Cargo ${cargoUsed}/${stats.cargoCapacity}</div>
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
    const techSig = state.unlockedTechs.join(',');
    const qrlToggleSig = `${this.useQuantumRelicForBox.low ? 1 : 0}${this.useQuantumRelicForBox.normal ? 1 : 0}${this.useQuantumRelicForBox.high ? 1 : 0}`;
    if (!loc) return 'missing';
    if (isPlanet) {
      const p = loc as Planet;
      const stockSig = JSON.stringify(p.stockpile);
      const qSig = getPlanetQuestChain(state, p.id)
        .map((q) => `${q.id}:${q.status}:${q.tracked ? 1 : 0}:${q.objectiveDone ? 1 : 0}`)
        .join('|');
      const eqSig = [
        ...Object.values(player.loadout).flat(),
        ...player.inventory,
      ]
        .filter((x): x is ShipPart => x !== null)
        .map((x) => `${x.id}:${x.tier}:${x.rarity}`)
        .join(',');
      return `${this.activeTab}:${this.selectedFocus}:${this.selectedHarvestRes}:${qrlToggleSig}:${Math.floor(player.credits)}:${Math.floor(player.researchPoints)}:${Math.round(player.hp)}:${cargoSig}:${techSig}:${p.probed}:${p.owner}:${p.debt}:${p.focus}:${p.harvestResource}:${p.colonyTier}:${p.defenseLevel ?? 0}:${Math.round(p.defenseHp)}:${p.hasRelay}:${stockSig}:${qSig}:${eqSig}`;
    }
    return `${this.activeTab}:${Math.floor(player.credits)}:${Math.floor(player.researchPoints)}:${Math.round(player.hp)}:${cargoSig}:${techSig}:${loc.shopParts.map((sp) => sp.id).join(',')}`;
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
    const freeSpace = cargoCap - cargoUsed;
    const repairBtn = `
      <button type="button" class="sd-btn sage block" id="dock-repair" ${!isHostileShielded && needsRepair ? '' : 'disabled'}>
        Repair Hull (${Math.round(player.hp)}/${Math.round(maxHp)})
      </button>
    `;

    if (isHostileShielded) {
      return `
        <div class="sd-card alert">
          <div class="sd-sub" style="color:#ffd1c7;">
            Raider orbital defense shields are active. Neutralize defenses in orbit before docking to trade.
          </div>
        </div>
      `;
    }

    const buyOnlyBanner = `
      <div class="sd-card" style="padding:9px 11px;">
        <div class="sd-sub" style="font-size:11px;">
          Planets are <strong>buy-only</strong> (stock varies by colony focus). Fly to a <strong>Trade Space Station</strong> to sell cargo or trade Quantum Relics for RP.
        </div>
      </div>
    `;

    // Case A: Manufacturing Colony -> Equipment Loot Boxes + Equipment Upgrades + Vault
    if (planet.owner === 'player' && planet.focus === 'manufacturing') {
      return `
        ${repairBtn}
        ${this.renderManufacturingTrade(state, player, planet)}
      `;
    }

    // Case B: Refining Colony -> Buy Refined Alloys up to Colony Level's Max Quality
    if (planet.owner === 'player' && planet.focus === 'refining') {
      const maxQ = getRefiningMaxQuality(planet);
      const maxRank = QUALITY_RANK[maxQ];
      const rows = QUALITY_ORDER.map((q) => {
        const unlocked = QUALITY_RANK[q] <= maxRank;
        const qMeta = QUALITY_META[q];
        const buyPrice = getResourcePrice(state, planet.id, 'alloys', 'buy', player, q);
        const held = getResourceCount(player.cargo, 'alloys', q);
        const canBuy1 = unlocked && freeSpace >= 1 && player.credits >= buyPrice;
        const canBuy5 = unlocked && freeSpace >= 5 && player.credits >= buyPrice * 5;
        return `
          <div class="sd-card" style="padding:10px 11px;opacity:${unlocked ? '1' : '0.5'};">
            <div class="sd-between">
              <div class="sd-row" style="gap:6px;">
                <span class="sd-title" style="color:${esc(RESOURCES.alloys.color)};">Refined Alloys</span>
                <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.label)}</span>
                ${!unlocked ? `<span class="sd-badge terra">Requires Lv ${QUALITY_RANK[q] + 1}</span>` : ''}
              </div>
              <span class="sd-mono" style="font-size:12px;">Hold: <strong>${held}</strong></span>
            </div>
            <div class="sd-between" style="margin-top:8px;">
              <span class="sd-mono" style="font-size:11px;color:#e8a863;">Buy ${buyPrice} CR</span>
              <div class="sd-row" style="gap:5px;">
                <button type="button" class="sd-btn sm" data-trade-buy="alloys" data-quality="${esc(q)}" data-amt="1" ${canBuy1 ? '' : 'disabled'}>+1</button>
                <button type="button" class="sd-btn sm" data-trade-buy="alloys" data-quality="${esc(q)}" data-amt="5" ${canBuy5 ? '' : 'disabled'}>+5</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      return `
        ${buyOnlyBanner}
        ${repairBtn}
        <div class="sd-card amber" style="padding:9px 11px;">
          <div class="sd-sub" style="color:#f6dfc0;">
            Refining Colony Lv ${planet.colonyTier} — Max Quality: <strong>${esc(QUALITY_META[maxQ].label)}</strong>. Buy refined alloys or extract stockpiled alloys from the Colony tab.
          </div>
        </div>
        <div class="sd-stack">${rows}</div>
      `;
    }

    // Case C: Science Colony -> Buy Quantum Relics
    if (planet.owner === 'player' && planet.focus === 'science') {
      const buyPrice = getResourcePrice(state, planet.id, 'relics', 'buy', player);
      const held = player.cargo.relics ?? 0;
      const stored = planet.stockpile.relics ?? 0;
      const canBuy1 = freeSpace >= 1 && player.credits >= buyPrice;
      return `
        ${buyOnlyBanner}
        ${repairBtn}
        <div class="sd-card" style="border-color:rgba(136,183,196,0.5);">
          <div class="sd-between">
            <div>
              <div class="sd-title" style="color:#f2e7d3;">Quantum Relics (QRL)</div>
              <div class="sd-sub" style="font-size:11px;">Trade at Space Stations for +${QUANTUM_RELIC_RP_VALUE} RP, upgrade colonies, or enhance equipment.</div>
            </div>
            <span class="sd-mono" style="font-size:12px;">Hold: <strong>${held}</strong></span>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            <span class="sd-mono" style="font-size:11px;color:#88b7c4;">Colony Vault: ${stored} QRL · Buy ${buyPrice} CR</span>
            <button type="button" class="sd-btn sm primary" data-trade-buy="relics" data-amt="1" ${canBuy1 ? '' : 'disabled'}>Buy +1</button>
          </div>
        </div>
      `;
    }

    // Case D: Harvesting Colony or Neutral World -> Buy Base Resources at planet purity
    const rows = RAW_RESOURCES.map((resId) => {
      const meta = RESOURCES[resId];
      const deposit = planet.deposits[resId];
      const purity = deposit.purity;
      const qMeta = QUALITY_META[purity];
      const buyPrice = getResourcePrice(state, planet.id, resId, 'buy', player, purity);
      const held = getResourceCount(player.cargo, resId, purity);
      const isActiveHarvest = planet.owner === 'player' && planet.harvestResource === resId;
      const canBuy1 = freeSpace >= 1 && player.credits >= buyPrice;
      const canBuy5 = freeSpace >= 5 && player.credits >= buyPrice * 5;

      return `
        <div class="sd-card ${isActiveHarvest ? 'sage' : ''}" style="padding:10px 11px;">
          <div class="sd-between">
            <div class="sd-row" style="gap:6px;">
              <span class="sd-title" style="color:${esc(meta.color)};">${esc(meta.name)}</span>
              <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.label)}</span>
              ${isActiveHarvest ? `<span class="sd-badge sage">HARVESTING</span>` : ''}
            </div>
            <span class="sd-mono" style="font-size:12px;">Hold: <strong>${held}</strong></span>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            <div class="sd-mono" style="font-size:11px;color:#a9b0c2;">
              Buy <span style="color:#e8a863;">${buyPrice} CR</span> · Yield ${Math.round(deposit.probability * 100)}%
            </div>
            <div class="sd-row" style="gap:5px;">
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-quality="${esc(purity)}" data-amt="1" ${canBuy1 ? '' : 'disabled'}>+1</button>
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-quality="${esc(purity)}" data-amt="5" ${canBuy5 ? '' : 'disabled'}>+5</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    return `
      ${buyOnlyBanner}
      ${repairBtn}
      <div class="sd-stack">${rows}</div>
    `;
  }

  private renderManufacturingTrade(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
  ): string {
    const vaultUsed = getCargoUsed(planet.stockpile);
    const vaultCap = getColonyStorageCap(state, planet);
    const vaultEntries = listCargoEntries(planet.stockpile);
    const playerEntries = listCargoEntries(player.cargo).filter(
      (e) => e.id !== 'contraband',
    );

    const vaultBadges =
      vaultEntries.length > 0
        ? `<div class="sd-row" style="margin-top:6px;">${vaultEntries
            .map((e) => {
              const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
              return `<span class="sd-badge" style="color:${esc(RESOURCES[e.id].color)};">${esc(RESOURCES[e.id].short)}${qStr} ${e.amount}</span>`;
            })
            .join('')}</div>`
        : `<div class="sd-sub" style="margin-top:4px;font-size:11px;">Vault empty. Send routes here or deposit Base Ores, Refined Alloys &amp; Quantum Relics below.</div>`;

    const depositChips =
      playerEntries.length > 0
        ? `<div class="sd-row" style="margin-top:8px;">
            ${playerEntries
              .map((e) => {
                const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                return `<button type="button" class="sd-btn sm" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}">
                  + Deposit ${esc(RESOURCES[e.id].short)}${qStr} (${e.amount})
                </button>`;
              })
              .join('')}
          </div>`
        : '';

    const boxCards = QUALITY_ORDER.map((q) => {
      const spec = MANUFACTURING_BOX_SPECS[q];
      const qMeta = QUALITY_META[q];
      const useQrl = this.useQuantumRelicForBox[q];
      const rawAvail = getCombinedRawTotalByQuality(planet, player, q);
      const alloyAvail = getCombinedResourceTotal(planet, player, 'alloys', q);
      const relicAvail = getCombinedResourceTotal(planet, player, 'relics');
      const needRelics = useQrl ? spec.relicCost : 0;
      const canCraft =
        rawAvail >= spec.baseCost &&
        alloyAvail >= spec.alloyCost &&
        relicAvail >= needRelics;

      return `
        <div class="sd-card" style="border-color:${esc(qMeta.color)}55;">
          <div class="sd-between">
            <div class="sd-row" style="gap:6px;">
              <span class="sd-title" style="color:${esc(qMeta.color)};">${esc(spec.label)}</span>
              <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.label)}</span>
            </div>
            <button type="button" class="sd-btn sm ${useQrl ? 'amber' : ''}" data-toggle-qrl="${esc(q)}">
              ${useQrl ? `★ +${spec.relicCost} QRL ON` : `+${spec.relicCost} QRL Relic Boost`}
            </button>
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:5px;">
            Odds: <strong style="color:#f2e7d3;">${esc(useQrl ? spec.relicOddsLabel : spec.baseOddsLabel)}</strong>
          </div>
          <div class="sd-between" style="margin-top:8px;">
            <div class="sd-mono" style="font-size:11px;">
              <span style="color:${rawAvail >= spec.baseCost ? '#7ea88e' : '#f0957f'};">${rawAvail}/${spec.baseCost} ${esc(qMeta.short)} Ore</span>
              ·
              <span style="color:${alloyAvail >= spec.alloyCost ? '#7ea88e' : '#f0957f'};">${alloyAvail}/${spec.alloyCost} ${esc(qMeta.short)} ALY</span>
              ${
                useQrl
                  ? ` · <span style="color:${relicAvail >= spec.relicCost ? '#88b7c4' : '#f0957f'};">${relicAvail}/${spec.relicCost} QRL</span>`
                  : ''
              }
            </div>
            <button type="button" class="sd-btn sm primary" data-craft-box="${esc(q)}" ${canCraft ? '' : 'disabled'}>
              Fabricate
            </button>
          </div>
        </div>
      `;
    }).join('');

    // Equipment Upgrade Bench (equipped + inventory parts)
    const allParts: Array<{ part: ShipPart; equipped: boolean }> = [];
    for (const arr of Object.values(player.loadout)) {
      for (const p of arr) {
        if (p) allParts.push({ part: p, equipped: true });
      }
    }
    for (const p of player.inventory) {
      allParts.push({ part: p, equipped: false });
    }

    const totalAlloys = getCombinedResourceTotal(planet, player, 'alloys');
    const totalRelics = getCombinedResourceTotal(planet, player, 'relics');

    const upgradeCards = allParts
      .map(({ part, equipped }) => {
        const spec = getEquipmentUpgradeSpec(part);
        const rarity = RARITY_META[part.rarity];
        const canAfford =
          spec.canUpgrade &&
          player.credits >= spec.credits &&
          totalAlloys >= spec.alloys &&
          totalRelics >= spec.relics;
        return `
          <div class="sd-card" style="padding:9px 10px;border-color:${esc(rarity.color)}55;">
            <div class="sd-between">
              <div>
                <div class="sd-row" style="gap:5px;">
                  <span class="sd-title" style="font-size:13px;color:${esc(rarity.color)};">${esc(part.name)}</span>
                  ${equipped ? `<span class="sd-badge sage">EQUIPPED</span>` : ''}
                </div>
                <div class="sd-mono" style="font-size:10.5px;color:#d6d0c4;margin-top:2px;">${esc(formatPartSummary(part))}</div>
              </div>
              <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
            </div>
            <div class="sd-between" style="margin-top:8px;">
              <span class="sd-mono" style="font-size:11px;color:#a9b0c2;">
                ${
                  spec.canUpgrade
                    ? `${spec.relics} QRL · ${spec.alloys} ALY · ${spec.credits} CR`
                    : 'MAXED'
                }
              </span>
              <button type="button" class="sd-btn sm amber" data-upgrade-part="${esc(part.id)}" ${canAfford ? '' : 'disabled'}>
                ${spec.canUpgrade ? esc(spec.mode === 'tier' ? `Upgrade Mk.${part.tier + 1}` : 'Ascend Rarity') : 'Maxed'}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="sd-card amber">
        <div class="sd-between">
          <span class="sd-title">Manufacturing Vault (${vaultUsed}/${vaultCap})</span>
          <button type="button" class="sd-btn sm sage" id="dock-extract-stock" ${vaultUsed > 0 ? '' : 'disabled'}>
            Extract to Ship
          </button>
        </div>
        <div class="sd-sub" style="font-size:11px;margin-top:3px;">
          Resources sent here are held in this vault for crafting or extraction. Fabrication draws from vault first, then your ship hold.
        </div>
        ${vaultBadges}
        ${depositChips}
      </div>

      <div class="sd-section-hdr">Fabricate Random Equipment Crates</div>
      <div class="sd-stack">${boxCards}</div>

      <div class="sd-section-hdr">Upgrade Equipment (Uses Quantum Relics)</div>
      <div class="sd-stack">${upgradeCards}</div>
    `;
  }

  private renderColonyTab(state: GameState, player: PlayerShip, planet: Planet): string {
    if (!planet.probed) {
      const probeCost = getProbeCost();
      const canProbe = player.credits >= probeCost;
      return `
        <div class="sd-card">
          <div class="sd-title">Unprobed Frontier World</div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            Launch a survey probe to scan resource probabilities, purity ratings (Low/Normal/High), and unlock colonization.
          </p>
          <button type="button" class="sd-btn primary block" id="dock-launch-probe" ${canProbe ? '' : 'disabled'}>
            Launch Survey Probe (${probeCost} CR)
          </button>
        </div>
      `;
    }

    const depositsHtml = `
      <div class="sd-card">
        <div class="sd-between" style="margin-bottom:8px;">
          <span class="sd-title">Planetary Deposits &amp; Purity</span>
          <span class="sd-mono" style="font-size:11px;color:#a9b0c2;">
            Defense ${Math.round(planet.defenseHp)}/${Math.round(planet.maxDefenseHp)} HP
          </span>
        </div>
        <div class="sd-grid-2">
          ${RAW_RESOURCES.map((res) => {
            const dep = planet.deposits[res];
            const pct = Math.round(dep.probability * 100);
            const meta = RESOURCES[res];
            const qMeta = QUALITY_META[dep.purity];
            return `
              <div>
                <div class="sd-between" style="font-size:11px;">
                  <span style="color:${esc(meta.color)};">${esc(meta.name)}</span>
                  <span class="sd-badge ${esc(qMeta.badgeClass)}" style="font-size:9px;padding:1px 5px;">${esc(qMeta.short)} · ${pct}%</span>
                </div>
                <div class="sd-bar-track" style="margin-top:3px;">
                  <div class="sd-bar-fill" style="width:${pct}%;background:${esc(meta.color)};"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        ${
          planet.hasRuins
            ? `<div class="sd-sub" style="margin-top:8px;color:#e8a863;">
                ✦ ${planet.ruinsClaimed ? 'Ancient ruins cataloged' : 'Unclaimed ancient ruins detected'}
              </div>`
            : ''
        }
      </div>
    `;

    // Case 1: Owned by Player
    if (planet.owner === 'player') {
      const upCost = getUpgradeColonyCost(planet);
      const availAlloys = getCombinedResourceTotal(planet, player, 'alloys');
      const availRelics = getCombinedResourceTotal(planet, player, 'relics');
      const canUpgrade =
        planet.colonyTier < 3 &&
        player.credits >= upCost.credits &&
        availAlloys >= upCost.alloys &&
        availRelics >= upCost.relics;

      const stockTotal = getCargoUsed(planet.stockpile);
      const storageCap = getColonyStorageCap(state, planet);
      const isFull = stockTotal >= storageCap;
      const stockPct = Math.min(100, Math.round((stockTotal / Math.max(1, storageCap)) * 100));
      const stockEntries = listCargoEntries(planet.stockpile);
      const upkeep = getColonyUpkeepCost(planet);

      const relayTech = hasTech(state, 'rel_network');
      const canBuildRelay =
        !planet.hasRelay && relayTech && player.credits >= RELAY_BUILD_COST;

      const defLevel = planet.defenseLevel ?? 0;
      const defSpec = PLANET_DEFENSE_LEVELS[defLevel] ?? PLANET_DEFENSE_LEVELS[0];
      const defCost = getPlanetDefenseUpgradeCost(planet);
      const canUpgradeDefense =
        defLevel < 4 &&
        player.credits >= defCost.credits &&
        availAlloys >= defCost.alloys &&
        availRelics >= defCost.relics;
      const liveDefShips = state.enemies.filter(
        (e) => e.kind === 'defense_ship' && e.homePlanetId === planet.id && e.hp > 0,
      ).length;
      const defDesc =
        defLevel === 0
          ? 'No active defenses — upgrade for orbital turrets and defense spaceships'
          : defLevel < 3
            ? 'Auto-turrets attack nearby hostile ships (Lv 3 unlocks Defense Spaceships)'
            : `Citadel grid + mines + ${liveDefShips}/${defSpec.defenseShips} Defense Ship${defSpec.defenseShips > 1 ? 's' : ''} protecting you & routes`;

      const focusBtns = FOCUS_OPTIONS.map((f) => {
        const meta = COLONY_FOCUSES[f];
        const active = planet.focus === f;
        return `
          <button type="button" class="sd-card" data-set-focus="${esc(f)}" style="text-align:left;cursor:pointer;border-color:${active ? meta.color : 'rgba(242,231,211,0.14)'};background:${active ? 'rgba(42,48,70,0.95)' : 'rgba(22,26,40,0.85)'};">
            <div class="sd-between">
              <span class="sd-title" style="color:${esc(meta.color)};font-size:13px;">${esc(meta.short)}</span>
              ${active ? `<span class="sd-badge sage">ACTIVE</span>` : ''}
            </div>
            <div class="sd-sub" style="font-size:11px;margin-top:4px;">${esc(meta.desc)}</div>
          </button>
        `;
      }).join('');

      const harvestPicker =
        planet.focus === 'harvesting'
          ? `
            <div class="sd-section-hdr" style="margin-top:10px;">Select 1 Resource to Harvest</div>
            <div class="sd-grid-2">
              ${RAW_RESOURCES.map((res) => {
                const dep = planet.deposits[res];
                const meta = RESOURCES[res];
                const qMeta = QUALITY_META[dep.purity];
                const selected = planet.harvestResource === res;
                return `
                  <button type="button" class="sd-card" data-set-harvest="${esc(res)}" style="text-align:left;padding:9px 10px;cursor:pointer;border-color:${selected ? meta.color : 'rgba(242,231,211,0.14)'};background:${selected ? 'rgba(42,48,70,0.95)' : 'rgba(18,22,34,0.85)'};">
                    <div class="sd-between">
                      <span class="sd-title" style="font-size:12px;color:${esc(meta.color)};">${esc(meta.name)}</span>
                      <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.short)}</span>
                    </div>
                    <div class="sd-sub" style="font-size:10.5px;margin-top:3px;">
                      ${Math.round(dep.probability * 100)}% chance${selected ? ' · ACTIVE' : ''}
                    </div>
                  </button>
                `;
              }).join('')}
            </div>
          `
          : '';

      const refiningNote =
        planet.focus === 'refining'
          ? `
            <div class="sd-card amber" style="margin-top:8px;padding:9px 10px;">
              <div class="sd-between">
                <span class="sd-title" style="font-size:12px;">Refining Max Quality</span>
                <span class="sd-badge ${esc(QUALITY_META[getRefiningMaxQuality(planet)].badgeClass)}">
                  Lv ${planet.colonyTier} → ${esc(QUALITY_META[getRefiningMaxQuality(planet)].label)}
                </span>
              </div>
              <div class="sd-sub" style="font-size:11px;margin-top:4px;">
                Feed Base Ores via routes or deposit below to refine Refined Alloys up to ${esc(QUALITY_META[getRefiningMaxQuality(planet)].label)} quality.
              </div>
            </div>
          `
          : '';

      const depositCandidates = listCargoEntries(player.cargo).filter(
        (e) => e.id !== 'contraband',
      );
      const depositRow =
        (planet.focus === 'refining' || planet.focus === 'manufacturing') &&
        depositCandidates.length > 0
          ? `<div class="sd-row" style="margin-top:8px;">
              ${depositCandidates
                .map((e) => {
                  const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                  return `<button type="button" class="sd-btn sm" data-deposit-res="${esc(e.id)}" data-deposit-q="${esc(e.quality ?? '')}" data-deposit-amt="${e.amount}">
                    + Deposit ${esc(RESOURCES[e.id].short)}${qStr} (${e.amount})
                  </button>`;
                })
                .join('')}
            </div>`
          : '';

      return `
        ${depositsHtml}
        <div class="sd-card sage">
          <div class="sd-between">
            <span class="sd-title">Colony Level ${planet.colonyTier}/3</span>
            <div class="sd-row" style="gap:5px;">
              <span class="sd-badge terra">-${upkeep} CR/${COLONY_UPKEEP_INTERVAL}s</span>
              <span class="sd-badge ${planet.hasRelay ? 'ice' : ''}">${planet.hasRelay ? 'Relay' : 'No Relay'}</span>
            </div>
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

          <div class="sd-section-hdr" style="margin-top:10px;">Colony Type</div>
          <div class="sd-grid-2">${focusBtns}</div>

          ${harvestPicker}
          ${refiningNote}

          <div class="sd-stack" style="margin-top:10px;">
            ${
              planet.colonyTier < 3
                ? `<button type="button" class="sd-btn primary block" id="dock-upgrade-colony" ${canUpgrade ? '' : 'disabled'}>
                    Upgrade to Lv ${planet.colonyTier + 1} (${upCost.credits} CR + ${upCost.alloys} ALY + ${upCost.relics} QRL)
                  </button>`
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
                <span class="sd-sub">Planetary Storage (${stockTotal}/${storageCap})</span>
                <button type="button" class="sd-btn sm sage" id="dock-extract-stock" ${stockTotal > 0 ? '' : 'disabled'}>
                  Extract Resources
                </button>
              </div>
              ${
                stockEntries.length > 0
                  ? `<div class="sd-row" style="margin-top:6px;">
                      ${stockEntries
                        .map((e) => {
                          const qStr = e.quality ? `[${QUALITY_META[e.quality].short}]` : '';
                          return `<span class="sd-badge" style="color:${esc(RESOURCES[e.id].color)};">${esc(RESOURCES[e.id].short)}${qStr} ${e.amount}</span>`;
                        })
                        .join('')}
                    </div>`
                  : `<div class="sd-sub" style="margin-top:4px;font-size:11px;">Storage empty — production ticks automatically until cap is reached.</div>`
              }
              ${depositRow}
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

    // Case 2: Defaulted Colony (Neutral with Debt > 0) -> Pay Debt to Restart!
    if (planet.owner === 'neutral' && planet.debt > 0) {
      const canPayDebt = player.credits >= planet.debt;
      const stockTotal = getCargoUsed(planet.stockpile);
      return `
        ${depositsHtml}
        <div class="sd-card alert">
          <div class="sd-between">
            <span class="sd-title">Colony Defaulted — Neutral</span>
            <span class="sd-badge terra">DEBT: ${planet.debt} CR</span>
          </div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            Continuous upkeep went unpaid, halting resource collection. Your Colony Level ${planet.colonyTier} (${COLONY_FOCUSES[planet.focus].name}), defenses (Lv ${planet.defenseLevel}), and ${stockTotal} stored units are preserved until you pay off the debt.
          </p>
          <button type="button" class="sd-btn primary block" id="dock-pay-debt" ${canPayDebt ? '' : 'disabled'}>
            Pay Debt &amp; Restart Colony (${planet.debt} CR)
          </button>
        </div>
      `;
    }

    // Case 3: Neutral OR Defeated Raider Holdout -> Colonize
    if (planet.owner === 'neutral' || planet.defenseHp <= 0) {
      const colCost = getColonizeCost(planet);
      const canColonize =
        player.credits >= colCost.credits &&
        getResourceCount(player.cargo, 'alloys') >= colCost.alloys;

      const focusCards = FOCUS_OPTIONS.map((f) => {
        const meta = COLONY_FOCUSES[f];
        const selected = this.selectedFocus === f;
        return `
          <button type="button" class="sd-card" data-pick-focus="${esc(f)}" style="text-align:left;cursor:pointer;border-color:${selected ? meta.color : 'rgba(242,231,211,0.14)'};background:${selected ? 'rgba(42,48,70,0.95)' : 'rgba(22,26,40,0.85)'};">
            <div class="sd-between">
              <span class="sd-title" style="color:${esc(meta.color)};font-size:13px;">${esc(meta.name)}</span>
              ${selected ? `<span class="sd-badge amber">SELECTED</span>` : ''}
            </div>
            <div class="sd-sub" style="font-size:11px;margin-top:4px;">${esc(meta.desc)}</div>
          </button>
        `;
      }).join('');

      const initHarvestPicker =
        this.selectedFocus === 'harvesting'
          ? `
            <div class="sd-section-hdr" style="margin-top:8px;">Select Harvest Resource</div>
            <div class="sd-grid-2">
              ${RAW_RESOURCES.map((res) => {
                const dep = planet.deposits[res];
                const meta = RESOURCES[res];
                const qMeta = QUALITY_META[dep.purity];
                const sel = this.selectedHarvestRes === res;
                return `
                  <button type="button" class="sd-card" data-pick-harvest="${esc(res)}" style="text-align:left;padding:8px 10px;cursor:pointer;border-color:${sel ? meta.color : 'rgba(242,231,211,0.14)'};">
                    <div class="sd-between">
                      <span class="sd-title" style="font-size:12px;color:${esc(meta.color)};">${esc(meta.name)}</span>
                      <span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.short)}</span>
                    </div>
                    <div class="sd-sub" style="font-size:10px;">${Math.round(dep.probability * 100)}% chance</div>
                  </button>
                `;
              }).join('')}
            </div>
          `
          : '';

      return `
        ${depositsHtml}
        <div class="sd-card amber">
          <div class="sd-title">Colonize ${esc(planet.name)}</div>
          <div class="sd-sub" style="margin:4px 0 8px;">
            Choose a Colony Type. Continuous upkeep starts at 8 CR / ${COLONY_UPKEEP_INTERVAL}s.
          </div>
          <div class="sd-grid-2">${focusCards}</div>
          ${initHarvestPicker}
          <button type="button" class="sd-btn primary block" id="dock-colonize" style="margin-top:10px;" ${canColonize ? '' : 'disabled'}>
            Colonize Planet (${colCost.credits} CR${colCost.alloys > 0 ? ` + ${colCost.alloys} Alloys` : ''})
          </button>
        </div>
      `;
    }

    // Case 4: Active Raider Holdout (owner === 'bandit' && defenseHp > 0)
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

  private renderPlanetQuestTab(
    state: GameState,
    player: PlayerShip,
    planet: Planet,
  ): string {
    const chain = getPlanetQuestChain(state, planet.id);
    const current = getCurrentPlanetQuest(state, planet.id);
    const finale = chain[chain.length - 1];

    const stepPills = chain
      .map((q) => {
        const cls =
          q.status === 'completed'
            ? 'sage'
            : q.status === 'ready_to_turn_in' || q.status === 'active'
              ? 'amber'
              : '';
        return `<span class="sd-badge ${cls}">Step ${q.chainIndex + 1}${q.status === 'completed' ? ' ✓' : q.isFinale ? ' ★' : ''}</span>`;
      })
      .join('');

    if (!current) {
      return `
        <div class="sd-card sage">
          <div class="sd-between">
            <span class="sd-title">${esc(planet.name)} Quest Chain Complete!</span>
            <div class="sd-row" style="gap:4px;">${stepPills}</div>
          </div>
          <p class="sd-sub" style="margin:6px 0 0;">
            You have completed every mission on ${esc(planet.name)} and claimed its Grand Finale reward.
          </p>
        </div>
      `;
    }

    const targetName =
      getLocationById(state, current.targetPlanetId)?.name ?? current.targetPlanetId;
    const isDelivery = current.kind === 'deliver' || current.kind === 'smuggle';
    const heldForDelivery =
      isDelivery && current.resourceId
        ? getResourceCountAtLeastQuality(
            player.cargo,
            current.resourceId,
            current.requiredQuality,
          )
        : 0;
    const canClaim =
      (current.status === 'ready_to_turn_in' || current.status === 'active') &&
      (isDelivery
        ? heldForDelivery >= (current.amountRequired ?? 1)
        : current.objectiveDone);

    const partBadge = current.rewardPartRarity
      ? `<span class="sd-badge" style="color:${esc(RARITY_META[current.rewardPartRarity].color)};border-color:${esc(RARITY_META[current.rewardPartRarity].color)};">+${esc(RARITY_META[current.rewardPartRarity].name)} Part</span>`
      : '';
    const relicBadge =
      current.rewardRelics && current.rewardRelics > 0
        ? `<span class="sd-badge ice">+${current.rewardRelics} QRL</span>`
        : '';

    let statusDetail = '';
    if (isDelivery && current.resourceId && current.amountRequired) {
      const resMeta = RESOURCES[current.resourceId];
      const qLabel = current.requiredQuality
        ? ` (${QUALITY_META[current.requiredQuality].label}+)`
        : '';
      statusDetail = `<div class="sd-sub" style="margin-top:6px;">
        Required: <strong>${current.amountRequired} ${esc(resMeta.name)}${esc(qLabel)}</strong>
        <span class="sd-mono" style="color:${heldForDelivery >= current.amountRequired ? '#7ea88e' : '#e8a863'};"> (${heldForDelivery}/${current.amountRequired} in hold)</span>
      </div>`;
    } else if (current.kind === 'bounty') {
      statusDetail = `<div class="sd-sub" style="margin-top:6px;color:${current.objectiveDone ? '#7ea88e' : '#f0957f'};">
        ${
          current.objectiveDone
            ? `★ Target ${esc(current.bountyTargetName ?? 'Raider')} defeated — Ready to claim!`
            : `Target: ${esc(current.bountyTargetName ?? 'Raider')} near <strong>${esc(targetName)}</strong>`
        }
      </div>`;
    } else {
      statusDetail = `<div class="sd-sub" style="margin-top:6px;color:${current.objectiveDone ? '#7ea88e' : '#a9b0c2'};">
        ${
          current.objectiveDone
            ? `★ Objective complete at ${esc(targetName)} — Ready to claim!`
            : `Target World: <strong>${esc(targetName)}</strong>`
        }
      </div>`;
    }

    let actionBtn = '';
    if (current.status === 'available') {
      actionBtn = `<button type="button" class="sd-btn primary block" id="dock-accept-quest">Accept Quest (Step ${current.chainIndex + 1}/${current.chainLength})</button>`;
    } else if (canClaim) {
      actionBtn = `<button type="button" class="sd-btn primary block" id="dock-claim-quest">★ Claim Reward${current.isFinale ? ' (Grand Finale)' : ''}</button>`;
    } else {
      actionBtn = `<button type="button" class="sd-btn block ${current.tracked ? 'amber' : ''}" data-track-quest="${esc(current.id)}">
        ${current.tracked ? 'Tracking Objective (Return Here When Done)' : 'Track Objective'}
      </button>`;
    }

    const finaleTeaser =
      !current.isFinale && finale
        ? `<div class="sd-card" style="padding:9px 11px;opacity:0.86;">
            <div class="sd-between">
              <span class="sd-stat-k">Step 3 Chain Finale Reward</span>
              <span class="sd-badge amber">HIGH VALUE</span>
            </div>
            <div class="sd-row" style="margin-top:5px;gap:5px;">
              <span class="sd-badge amber">+${finale.rewardCredits} CR</span>
              <span class="sd-badge sage">+${finale.rewardRp} RP</span>
              ${finale.rewardRelics ? `<span class="sd-badge ice">+${finale.rewardRelics} QRL</span>` : ''}
              ${
                finale.rewardPartRarity
                  ? `<span class="sd-badge" style="color:${esc(RARITY_META[finale.rewardPartRarity].color)};border-color:${esc(RARITY_META[finale.rewardPartRarity].color)};">+${esc(RARITY_META[finale.rewardPartRarity].name)} Gear</span>`
                  : ''
              }
            </div>
          </div>`
        : '';

    return `
      <div class="sd-card">
        <div class="sd-between">
          <span class="sd-title">${esc(planet.name)} Quest Chain</span>
          <div class="sd-row" style="gap:4px;">${stepPills}</div>
        </div>
        <div class="sd-sub" style="font-size:11px;margin-top:4px;">
          Complete each step and fly back to ${esc(planet.name)} to claim your reward.
        </div>
      </div>

      <div class="sd-card ${canClaim ? 'sage' : current.isFinale ? 'amber' : ''}">
        <div class="sd-between">
          <div class="sd-title">${esc(current.title)}</div>
          <span class="sd-badge ${current.isFinale ? 'amber' : 'ice'}">
            Step ${current.chainIndex + 1}/${current.chainLength}${current.isFinale ? ' · FINALE' : ''}
          </span>
        </div>
        <div class="sd-sub" style="margin-top:5px;">${esc(current.description)}</div>
        ${statusDetail}

        <div class="sd-row" style="margin-top:9px;gap:5px;">
          <span class="sd-badge amber">+${current.rewardCredits} CR</span>
          <span class="sd-badge sage">+${current.rewardRp} RP</span>
          ${relicBadge}
          ${partBadge}
        </div>

        <div style="margin-top:10px;">
          ${actionBtn}
        </div>
      </div>

      ${finaleTeaser}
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
    const preview = getStationCargoPreview(state, station, player);
    const relicsHeld = player.cargo.relics ?? 0;
    const freeSpace = cargoCap - cargoUsed;

    // Quantum Relic -> RP Exchange Card
    const relicCard = `
      <div class="sd-card" style="border-color:rgba(136,183,196,0.55);">
        <div class="sd-between">
          <div>
            <div class="sd-title" style="color:#a7d2de;">Quantum Relic Research Exchange</div>
            <div class="sd-sub" style="font-size:11px;">Trade Quantum Relics from Science colonies for +${QUANTUM_RELIC_RP_VALUE} RP each.</div>
          </div>
          <span class="sd-mono" style="font-size:12px;">Held: <strong>${relicsHeld} QRL</strong></span>
        </div>
        <div class="sd-row" style="margin-top:8px;justify-content:flex-end;">
          <button type="button" class="sd-btn sm sage" data-exchange-relics="1" ${relicsHeld >= 1 ? '' : 'disabled'}>
            Trade 1 (+${QUANTUM_RELIC_RP_VALUE} RP)
          </button>
          <button type="button" class="sd-btn sm primary" data-exchange-relics="${relicsHeld}" ${relicsHeld >= 1 ? '' : 'disabled'}>
            Trade All (+${relicsHeld * QUANTUM_RELIC_RP_VALUE} RP)
          </button>
        </div>
      </div>
    `;

    // Sellable cargo entries in player's hold
    const heldEntries = listCargoEntries(player.cargo);
    const sellRows =
      heldEntries.length === 0
        ? `<div class="sd-card"><div class="sd-sub">Cargo hold empty. Extract resources from your colonies and fly back here to sell them.</div></div>`
        : heldEntries
            .map((entry) => {
              const meta = RESOURCES[entry.id];
              const q = entry.quality ?? 'normal';
              const qMeta = entry.quality ? QUALITY_META[entry.quality] : null;
              const sellPrice = getResourcePrice(
                state,
                station.id,
                entry.id,
                'sell',
                player,
                q,
              );
              return `
                <div class="sd-card ${meta.contraband ? 'alert' : ''}" style="padding:10px 11px;">
                  <div class="sd-between">
                    <div class="sd-row" style="gap:6px;">
                      <span class="sd-title" style="color:${esc(meta.color)};">${esc(meta.name)}</span>
                      ${qMeta ? `<span class="sd-badge ${esc(qMeta.badgeClass)}">${esc(qMeta.label)}</span>` : ''}
                      ${meta.contraband ? `<span class="sd-badge terra">CONTRABAND</span>` : ''}
                    </div>
                    <span class="sd-mono" style="font-size:12px;">Held: <strong>${entry.amount}</strong></span>
                  </div>
                  <div class="sd-between" style="margin-top:8px;">
                    <span class="sd-mono" style="font-size:11px;color:#e8a863;">
                      Sell ${sellPrice} CR/u (Total ${sellPrice * entry.amount} CR)
                    </span>
                    <div class="sd-row" style="gap:5px;">
                      <button type="button" class="sd-btn sm sage" data-trade-sell="${esc(entry.id)}" data-quality="${esc(q)}" data-amt="1">Sell 1</button>
                      <button type="button" class="sd-btn sm amber" data-trade-sell="${esc(entry.id)}" data-quality="${esc(q)}" data-amt="${entry.amount}">Sell All</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('');

    // Black Market Contraband purchase option
    const blackMarketBuy = station.isBlackMarket
      ? (() => {
          const price = getResourcePrice(state, station.id, 'contraband', 'buy', player);
          const canBuy1 = freeSpace >= 1 && player.credits >= price;
          const canBuy5 = freeSpace >= 5 && player.credits >= price * 5;
          return `
            <div class="sd-card alert" style="padding:10px 11px;">
              <div class="sd-between">
                <div class="sd-row" style="gap:6px;">
                  <span class="sd-title" style="color:#d46b54;">Drift Contraband</span>
                  <span class="sd-badge terra">BLACK MARKET BUY</span>
                </div>
                <span class="sd-mono" style="font-size:12px;">Buy ${price} CR</span>
              </div>
              <div class="sd-row" style="margin-top:8px;justify-content:flex-end;">
                <button type="button" class="sd-btn sm" data-trade-buy="contraband" data-amt="1" ${canBuy1 ? '' : 'disabled'}>+1</button>
                <button type="button" class="sd-btn sm" data-trade-buy="contraband" data-amt="5" ${canBuy5 ? '' : 'disabled'}>+5</button>
              </div>
            </div>
          `;
        })()
      : '';

    return `
      <div class="sd-grid-2">
        <button type="button" class="sd-btn primary" id="dock-sell-all" ${preview.totalSellValue > 0 ? '' : 'disabled'}>
          Sell Cargo (+${preview.totalSellValue} CR)
        </button>
        <button type="button" class="sd-btn sage" id="dock-repair" ${needsRepair ? '' : 'disabled'}>
          Repair Hull (${Math.round(player.hp)}/${Math.round(maxHp)})
        </button>
      </div>
      ${relicCard}
      ${blackMarketBuy}
      <div class="sd-section-hdr">Cargo Hold Sell Prices</div>
      <div class="sd-stack">${sellRows}</div>
    `;
  }

  private renderStationSalvageTab(player: PlayerShip, parts: ShipPart[]): string {
    if (parts.length === 0) {
      return `<div class="sd-card"><div class="sd-sub">No salvage parts currently stocked at this station.</div></div>`;
    }

    return parts
      .map((part) => {
        const rarity = RARITY_META[part.rarity];
        const canAfford = player.credits >= part.value;
        return `
          <div class="sd-card" style="border-color:${esc(rarity.color)}55;">
            <div class="sd-between">
              <div>
                <div class="sd-title" style="color:${esc(rarity.color)};">${esc(part.name)}</div>
                <div class="sd-sub" style="text-transform:uppercase;font-size:11px;">${esc(part.slot)} · Tier ${part.tier}</div>
              </div>
              <div class="sd-row" style="gap:5px;">
                <span class="sd-badge amber sd-mono">⚡${part.energyCost}</span>
                <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
              </div>
            </div>
            <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:6px;">
              ${esc(formatPartSummary(part))}
            </div>
            <div class="sd-between" style="margin-top:8px;">
              <span class="sd-mono" style="font-size:12px;color:#e8a863;">${part.value} CR</span>
              <button type="button" class="sd-btn sm primary" data-buy-part="${esc(part.id)}" ${canAfford ? '' : 'disabled'}>
                Buy Part
              </button>
            </div>
          </div>
        `;
      })
      .join('');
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

  private bindEvents(container: HTMLElement, state: GameState, locationId: string): void {
    const pid = state.localPlayerId;

    container.querySelectorAll<HTMLElement>('[data-dock-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.dockTab as DockTab | undefined;
        if (!tab) return;
        this.activeTab = tab;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-trade-buy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.tradeBuy as ResourceId | undefined;
        const quality = (btn.dataset.quality as ResourceQuality | undefined) || undefined;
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
        const quality = (btn.dataset.quality as ResourceQuality | undefined) || undefined;
        const amount = Number(btn.dataset.amt ?? '1');
        if (!resourceId || amount <= 0) return;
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

    container.querySelectorAll<HTMLElement>('[data-exchange-relics]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const amount = Number(btn.dataset.exchangeRelics ?? '1');
        if (amount <= 0) return;
        this.dispatchAndRefresh(state, {
          type: 'exchange_relics_for_rp',
          playerId: pid,
          locationId,
          amount,
        });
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

    container.querySelector('#dock-launch-probe')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'launch_probe',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-pick-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.pickFocus as ColonyFocus | undefined;
        if (!f) return;
        this.selectedFocus = f;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-pick-harvest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.pickHarvest as RawResourceId | undefined;
        if (!r) return;
        this.selectedHarvestRes = r;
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
        harvestResource: this.selectedHarvestRes,
      });
    });

    container.querySelector('#dock-pay-debt')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'pay_colony_debt',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-set-focus]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const focus = btn.dataset.setFocus as ColonyFocus | undefined;
        if (!focus) return;
        this.dispatchAndRefresh(state, {
          type: 'set_colony_focus',
          playerId: pid,
          planetId: locationId,
          focus,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-set-harvest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.setHarvest as RawResourceId | undefined;
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'set_harvest_resource',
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

    container.querySelector('#dock-extract-stock')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'extract_colony_cargo',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-deposit-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.depositRes as ResourceId | undefined;
        const quality = (btn.dataset.depositQ as ResourceQuality | undefined) || undefined;
        const amount = Number(btn.dataset.depositAmt ?? '1');
        if (!resourceId || amount <= 0) return;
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

    container.querySelectorAll<HTMLElement>('[data-toggle-qrl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.toggleQrl as ResourceQuality | undefined;
        if (!q) return;
        this.useQuantumRelicForBox[q] = !this.useQuantumRelicForBox[q];
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState(), locationId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-craft-box]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const quality = btn.dataset.craftBox as ResourceQuality | undefined;
        if (!quality) return;
        this.dispatchAndRefresh(state, {
          type: 'craft_equipment_box',
          playerId: pid,
          planetId: locationId,
          quality,
          useQuantumRelic: this.useQuantumRelicForBox[quality],
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-upgrade-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.dataset.upgradePart;
        if (!partId) return;
        this.dispatchAndRefresh(state, {
          type: 'upgrade_equipment',
          playerId: pid,
          planetId: locationId,
          partId,
        });
      });
    });

    container.querySelector('#dock-build-relay')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'build_relay',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelector('#dock-accept-quest')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'accept_planet_quest',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelector('#dock-claim-quest')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'claim_planet_quest',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelectorAll<HTMLElement>('[data-track-quest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const questId = btn.dataset.trackQuest;
        if (!questId) return;
        this.dispatchAndRefresh(state, {
          type: 'track_quest',
          playerId: pid,
          questId,
        });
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
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
