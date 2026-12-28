import {
  BIOME_PALETTES,
  COLONY_FOCUSES,
  FACTIONS,
  PLANET_DEFENSE_LEVELS,
  RARITY_META,
  RAW_RESOURCES,
  RELAY_BUILD_COST,
  RESOURCE_LIST,
  RESOURCES,
} from '../core/constants';
import type {
  ColonyFocus,
  FactionId,
  GameState,
  OwnerFactionId,
  Planet,
  PlayerShip,
  ResourceId,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import {
  getColonizeCost,
  getPlanetDefenseUpgradeCost,
  getProbeCost,
  getUpgradeColonyCost,
} from '../sim/colonies';
import { getLocationById, getResourcePrice } from '../sim/economy';
import { computeShipStats, formatPartSummary, getCargoUsed } from '../sim/lootGen';
import { hasTech } from '../sim/techTree';

type DockTab = 'market' | 'colony' | 'salvage';

const FOCUS_OPTIONS: ColonyFocus[] = [
  'extraction',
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

function ownerLabel(owner: OwnerFactionId, playerFaction: FactionId): string {
  if (owner === playerFaction && owner in FACTIONS) {
    return `${FACTIONS[owner as FactionId].name} (Yours)`;
  }
  if (owner in FACTIONS) return FACTIONS[owner as FactionId].name;
  if (owner === 'bandit') return 'Raider Holdout';
  return 'Neutral World';
}

export class PlanetDockSheet {
  private container: HTMLElement | null = null;
  private locationId: string | null = null;
  private activeTab: DockTab = 'market';
  private selectedFocus: ColonyFocus = 'extraction';
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(private readonly transport: IGameTransport) {}

  render(container: HTMLElement, state: GameState, locationId?: string): void {
    const resolvedId = locationId ?? this.locationId;
    if (!resolvedId) return;

    if (locationId && locationId !== this.locationId) {
      this.locationId = locationId;
      this.lastSig = '';
      this.lastRenderMs = 0;
    } else {
      this.locationId = resolvedId;
    }

    const loc = getLocationById(state, resolvedId);
    const player = state.players[state.localPlayerId];
    if (!loc || !player) {
      container.innerHTML = `<div class="sd-card"><div class="sd-sub">Location out of sensor range.</div></div>`;
      return;
    }

    const isPlanet = 'biome' in loc;
    if (!isPlanet && this.activeTab === 'colony') {
      this.activeTab = 'market';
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
      isPlanet &&
      loc.owner !== 'neutral' &&
      loc.owner !== player.faction &&
      loc.defenseHp > 0;
    const isManufacturing = isPlanet && loc.focus === 'manufacturing';
    const shopTabLabel = isManufacturing
      ? `Equipment (${loc.shopParts.length})`
      : `Salvage (${loc.shopParts.length})`;

    const subtitle = isPlanet
      ? `${ownerLabel(loc.owner, player.faction)} · Ring ${loc.ring}`
      : `${loc.isBlackMarket ? 'Black Market Contraband Hub' : 'Trade Station'} · Ring ${loc.ring}`;

    const accentColor = isPlanet
      ? BIOME_PALETTES[loc.biome].accent
      : loc.isBlackMarket
        ? '#d46b54'
        : '#e8a863';

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title" style="font-size:16px;">${esc(loc.name)}</div>
              <div class="sd-sub" style="color:${esc(accentColor)};">${esc(subtitle)}</div>
            </div>
            <div style="text-align:right;">
              <div class="sd-mono" style="font-size:12px;color:#e8a863;">${Math.floor(player.credits)} CR</div>
              <div class="sd-mono" style="font-size:11px;color:#a9b0c2;">Cargo ${cargoUsed}/${stats.cargoCapacity}</div>
            </div>
          </div>
        </div>

        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeTab === 'market' ? 'active' : ''}" data-dock-tab="market">Market</button>
          ${
            isPlanet
              ? `<button type="button" class="sd-tab ${this.activeTab === 'colony' ? 'active' : ''}" data-dock-tab="colony">Colony</button>`
              : ''
          }
          <button type="button" class="sd-tab ${this.activeTab === 'salvage' ? 'active' : ''}" data-dock-tab="salvage">
            ${esc(shopTabLabel)}
          </button>
        </div>

        <div id="dock-tab-content" class="sd-stack">
          ${
            this.activeTab === 'market'
              ? this.renderMarketTab(state, player, resolvedId, stats.cargoCapacity, cargoUsed, stats.maxHp, isHostileShielded)
              : this.activeTab === 'colony' && isPlanet
                ? this.renderColonyTab(state, player, loc)
                : this.renderSalvageTab(player, loc.shopParts, isManufacturing)
          }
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
    const cargoSig = RESOURCE_LIST.map((r) => player.cargo[r] ?? 0).join(',');
    const techSig = state.unlockedTechs.join(',');
    if (!loc) return 'missing';
    if (isPlanet) {
      const p = loc as Planet;
      const stockSig = RESOURCE_LIST.map((r) => p.stockpile[r] ?? 0).join(',');
      return `${this.activeTab}:${this.selectedFocus}:${Math.floor(player.credits)}:${Math.round(player.hp)}:${cargoSig}:${techSig}:${p.probed}:${p.owner}:${p.focus}:${p.colonyTier}:${p.defenseLevel ?? 0}:${p.supplyBonus}:${Math.round(p.defenseHp)}:${Math.round(p.assimilationProgress)}:${p.hasRelay}:${p.stripMined}:${stockSig}:${p.shopParts.map((sp) => sp.id).join(',')}`;
    }
    return `${this.activeTab}:${Math.floor(player.credits)}:${Math.round(player.hp)}:${cargoSig}:${techSig}:${loc.shopParts.map((sp) => sp.id).join(',')}`;
  }

  private renderMarketTab(
    state: GameState,
    player: PlayerShip,
    locationId: string,
    cargoCap: number,
    cargoUsed: number,
    maxHp: number,
    isHostileShielded: boolean,
  ): string {
    const needsRepair = player.hp < maxHp - 0.5;
    const rows = RESOURCE_LIST.map((resId) => {
      const meta = RESOURCES[resId];
      const buyPrice = getResourcePrice(state, locationId, resId, 'buy', player);
      const sellPrice = getResourcePrice(state, locationId, resId, 'sell', player);
      const held = player.cargo[resId] ?? 0;

      const goodBuy = buyPrice <= meta.basePrice * 0.88;
      const goodSell = sellPrice >= meta.basePrice * 1.15;
      const freeSpace = cargoCap - cargoUsed;
      const canBuy1 = !isHostileShielded && freeSpace >= 1 && player.credits >= buyPrice;
      const canBuy5 = !isHostileShielded && freeSpace >= 5 && player.credits >= buyPrice * 5;
      const canSell = !isHostileShielded && held > 0;

      return `
        <div class="sd-card ${meta.contraband ? 'alert' : ''}" style="padding:10px 11px;">
          <div class="sd-between">
            <div class="sd-row" style="gap:6px;">
              <span class="sd-title" style="color:${esc(meta.color)};">${esc(meta.name)}</span>
              ${meta.contraband ? `<span class="sd-badge terra">BLACK MARKET</span>` : ''}
              ${goodBuy ? `<span class="sd-badge sage">LOW BUY</span>` : ''}
              ${goodSell ? `<span class="sd-badge amber">HIGH SELL</span>` : ''}
            </div>
            <span class="sd-mono" style="font-size:12px;">Held: <strong>${held}</strong></span>
          </div>

          <div class="sd-between" style="margin-top:8px;">
            <div class="sd-mono" style="font-size:11px;color:#a9b0c2;">
              Buy <span style="color:#f2e7d3;">${buyPrice}</span> · Sell <span style="color:#e8a863;">${sellPrice}</span> CR
            </div>
            <div class="sd-row" style="gap:5px;">
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-amt="1" ${canBuy1 ? '' : 'disabled'}>+1</button>
              <button type="button" class="sd-btn sm" data-trade-buy="${esc(resId)}" data-amt="5" ${canBuy5 ? '' : 'disabled'}>+5</button>
              <button type="button" class="sd-btn sm sage" data-trade-sell="${esc(resId)}" data-amt="1" ${canSell ? '' : 'disabled'}>-1</button>
              <button type="button" class="sd-btn sm amber" data-trade-sell="${esc(resId)}" data-amt="${held}" ${canSell ? '' : 'disabled'}>Sell</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    return `
      ${
        isHostileShielded
          ? `<div class="sd-card alert"><div class="sd-sub" style="color:#ffd1c7;">Orbital defense shields are active. Breach planet defenses or use Diplomatic Assimilation in the Colony tab before trading.</div></div>`
          : ''
      }
      <div class="sd-grid-2">
        <button type="button" class="sd-btn primary" id="dock-sell-all" ${!isHostileShielded && cargoUsed > 0 ? '' : 'disabled'}>
          Sell All Cargo
        </button>
        <button type="button" class="sd-btn sage" id="dock-repair" ${!isHostileShielded && needsRepair ? '' : 'disabled'}>
          Repair Hull (${Math.round(player.hp)}/${Math.round(maxHp)})
        </button>
      </div>
      <div class="sd-stack">${rows}</div>
    `;
  }

  private renderColonyTab(state: GameState, player: PlayerShip, planet: Planet): string {
    const factionMeta = FACTIONS[player.faction];

    if (!planet.probed) {
      const probeCost = getProbeCost(player.faction);
      const canProbe = player.credits >= probeCost;
      return `
        <div class="sd-card">
          <div class="sd-title">Unprobed Frontier World</div>
          <p class="sd-sub" style="margin:6px 0 10px;">
            Launch a surface survey probe to map mineral deposits, check for ancient ruins, and unlock colonization.
          </p>
          <button type="button" class="sd-btn primary block" id="dock-launch-probe" ${canProbe ? '' : 'disabled'}>
            Launch Survey Probe (${probeCost} CR)
          </button>
        </div>
      `;
    }

    const richnessHtml = `
      <div class="sd-card">
        <div class="sd-between" style="margin-bottom:8px;">
          <span class="sd-title">Survey Telemetry</span>
          <span class="sd-mono" style="font-size:11px;color:#a9b0c2;">
            Defense ${Math.round(planet.defenseHp)} / ${Math.round(planet.maxDefenseHp)} HP
          </span>
        </div>
        <div class="sd-grid-2">
          ${RAW_RESOURCES.map((res) => {
            const pct = Math.round((planet.richness[res] ?? 0) * 100);
            const meta = RESOURCES[res];
            return `
              <div>
                <div class="sd-between" style="font-size:11px;">
                  <span style="color:${esc(meta.color)};">${esc(meta.name)}</span>
                  <span class="sd-mono">${pct}%</span>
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
                ✦ ${planet.ruinsClaimed ? 'Ancient ruins cataloged' : 'Unclaimed ancient ruins detected on surface'}
              </div>`
            : ''
        }
      </div>
    `;

    // Case 1: Owned by player's faction
    if (planet.owner === player.faction) {
      const upCost = getUpgradeColonyCost(planet);
      const canUpgrade =
        planet.colonyTier < 3 &&
        player.credits >= upCost.credits &&
        (player.cargo.alloys ?? 0) >= upCost.alloys;

      const stockItems = RESOURCE_LIST.filter((r) => (planet.stockpile[r] ?? 0) > 0);
      const stockTotal = stockItems.reduce((sum, r) => sum + (planet.stockpile[r] ?? 0), 0);

      const relayTech = hasTech(state, 'rel_network');
      const canBuildRelay =
        !planet.hasRelay && relayTech && player.credits >= RELAY_BUILD_COST;

      const showSupplyCard =
        planet.focus === 'refining' || planet.focus === 'manufacturing';
      const supplyActive = planet.supplyBonus > 0;
      const supplyCard = showSupplyCard
        ? `
          <div class="sd-card ${supplyActive ? 'amber' : ''}" style="padding:9px 10px;">
            <div class="sd-between">
              <span class="sd-title" style="font-size:12px;">Supply Chain Boost</span>
              <span class="sd-badge ${supplyActive ? 'amber' : ''}">
                ${supplyActive ? `ACTIVE +${Math.round(planet.supplyBonus * 100)}%` : 'UNLINKED'}
              </span>
            </div>
            <div class="sd-sub" style="font-size:11px;margin-top:4px;">
              Best chain: Extraction → Refining → Manufacturing
            </div>
          </div>
        `
        : '';

      const defLevel = planet.defenseLevel ?? 0;
      const defSpec = PLANET_DEFENSE_LEVELS[defLevel] ?? PLANET_DEFENSE_LEVELS[0];
      const defCost = getPlanetDefenseUpgradeCost(planet);
      const canUpgradeDefense =
        defLevel < 3 &&
        player.credits >= defCost.credits &&
        (player.cargo.alloys ?? 0) >= defCost.alloys;
      const defDesc =
        defLevel === 0
          ? 'No active turrets — invest to defend against enemy ships'
          : defLevel < 3
            ? 'Auto-turrets attack nearby hostile ships'
            : 'Citadel batteries + friendly anti-enemy mines active';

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

      return `
        ${richnessHtml}
        <div class="sd-card sage">
          <div class="sd-between">
            <span class="sd-title">Colony Management · Tier ${planet.colonyTier}/3</span>
            <span class="sd-badge ${planet.hasRelay ? 'ice' : ''}">${planet.hasRelay ? 'Relay Online' : 'No Relay'}</span>
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:5px;">
            Best chain: Extraction → Refining → Manufacturing
          </div>
          <div class="sd-section-hdr" style="margin-top:10px;">Colony Focus</div>
          <div class="sd-grid-2">${focusBtns}</div>

          <div class="sd-stack" style="margin-top:10px;">
            ${supplyCard}
            ${
              planet.colonyTier < 3
                ? `<button type="button" class="sd-btn primary block" id="dock-upgrade-colony" ${canUpgrade ? '' : 'disabled'}>
                    Upgrade to Tier ${planet.colonyTier + 1} (${upCost.credits} CR${upCost.alloys > 0 ? ` + ${upCost.alloys} Alloys` : ''})
                  </button>`
                : `<div class="sd-badge sage" style="justify-content:center;padding:6px;">Maximum Colony Tier 3 Reached</div>`
            }

            <div class="sd-card" style="padding:9px 10px;background:rgba(16,19,29,0.7);">
              <div class="sd-between">
                <span class="sd-title" style="font-size:13px;">Orbital Defenses · Defense Lv ${defLevel}/3</span>
                <span class="sd-badge ${defLevel >= 3 ? 'sage' : defLevel > 0 ? 'amber' : ''}">${esc(defSpec.label)}</span>
              </div>
              <div class="sd-sub" style="font-size:11px;margin:4px 0 8px;">
                ${esc(defDesc)}
              </div>
              ${
                defLevel < 3
                  ? `<button type="button" class="sd-btn amber block" id="dock-upgrade-defense" ${canUpgradeDefense ? '' : 'disabled'}>
                      Upgrade Defenses to Lv ${defCost.nextLevel}: ${esc(defCost.label)} (${defCost.credits} CR${defCost.alloys > 0 ? ` + ${defCost.alloys} Alloys` : ''})
                    </button>`
                  : `<div class="sd-badge sage" style="justify-content:center;padding:6px;">Maximum Orbital Defense Grid Active</div>`
              }
            </div>

            <div class="sd-card" style="padding:9px 10px;background:rgba(16,19,29,0.7);">
              <div class="sd-between">
                <span class="sd-sub">Planetary Stockpile (${stockTotal} units)</span>
                <button type="button" class="sd-btn sm sage" id="dock-collect-stock" ${stockTotal > 0 ? '' : 'disabled'}>
                  Collect Stockpile
                </button>
              </div>
              ${
                stockItems.length > 0
                  ? `<div class="sd-row" style="margin-top:6px;">
                      ${stockItems
                        .map(
                          (r) =>
                            `<span class="sd-badge" style="color:${esc(RESOURCES[r].color)};">${esc(RESOURCES[r].short)} ${planet.stockpile[r]}</span>`,
                        )
                        .join('')}
                    </div>`
                  : `<div class="sd-sub" style="margin-top:4px;font-size:11px;">Stockpile empty — production ticks automatically.</div>`
              }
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

            ${
              factionMeta.canStripMine
                ? `<button type="button" class="sd-btn danger block" id="dock-strip-mine" ${planet.stripMined ? 'disabled' : ''}>
                    ${planet.stripMined ? 'World Already Strip-Mined' : 'Strip-Mine World (Instant Ore & Credits)'}
                  </button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    // Case 2: Neutral OR rival/bandit with defenseHp <= 0 -> Colonize
    if (planet.owner === 'neutral' || planet.defenseHp <= 0) {
      const colCost = getColonizeCost(planet, player.faction);
      const canColonize =
        player.credits >= colCost.credits &&
        (player.cargo.alloys ?? 0) >= colCost.alloys;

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

      return `
        ${richnessHtml}
        <div class="sd-card amber">
          <div class="sd-title">Ready for Colonization</div>
          <div class="sd-sub" style="margin:4px 0 8px;">
            Select an initial Colony Focus and claim ${esc(planet.name)}. Best chain: Extraction → Refining → Manufacturing.
          </div>
          <div class="sd-grid-2">${focusCards}</div>
          <button type="button" class="sd-btn primary block" id="dock-colonize" style="margin-top:10px;" ${canColonize ? '' : 'disabled'}>
            Colonize Planet (${colCost.credits} CR${colCost.alloys > 0 ? ` + ${colCost.alloys} Alloys` : ''})
          </button>
        </div>
      `;
    }

    // Case 3: Rival or Bandit with defenseHp > 0 -> Siege or Assimilate
    const assimPct = Math.min(100, Math.round(planet.assimilationProgress));
    const assimCost = player.faction === 'solstice' ? 75 : 125;
    const canAssimilate = player.credits >= assimCost;

    return `
      ${richnessHtml}
      <div class="sd-card alert">
        <div class="sd-title">Contested World — Siege or Assimilate</div>
        <p class="sd-sub" style="margin:6px 0 10px;">
          <strong>Orbital Siege:</strong> Fire weapons at planetary defense turrets in orbit until Defense HP hits 0, then colonize by force.<br/>
          <strong>Diplomatic Assimilation:</strong> Fund diplomatic outreach below to convert peacefully at 100%.
        </p>

        <div style="margin-bottom:10px;">
          <div class="sd-between" style="font-size:12px;">
            <span>Diplomatic Assimilation</span>
            <span class="sd-mono">${assimPct}%</span>
          </div>
          <div class="sd-bar-track" style="margin-top:4px;">
            <div class="sd-bar-fill" style="width:${assimPct}%;background:#7ea88e;"></div>
          </div>
        </div>

        <button type="button" class="sd-btn sage block" id="dock-assimilate" ${canAssimilate ? '' : 'disabled'}>
          Boost Influence (${assimCost} CR)
        </button>
      </div>
    `;
  }

  private renderSalvageTab(
    player: PlayerShip,
    parts: Planet['shopParts'],
    isManufacturing: boolean,
  ): string {
    const headerNote = isManufacturing
      ? `<div class="sd-card amber" style="padding:9px 11px;">
          <div class="sd-sub" style="color:#f6dfc0;">
            Manufacturing produces higher-tier weapons & ship equipment to buy. Best chain: Extraction → Refining → Manufacturing.
          </div>
        </div>`
      : '';

    if (parts.length === 0) {
      return `
        ${headerNote}
        <div class="sd-card">
          <div class="sd-sub">
            ${
              isManufacturing
                ? 'Manufacturing plant is fabricating new weapons & ship equipment...'
                : 'No salvage parts currently stocked at this port.'
            }
          </div>
        </div>
      `;
    }

    const partCards = parts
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

    return `${headerNote}${partCards}`;
  }

  private dispatchAndRefresh(state: GameState, cmd: Parameters<IGameTransport['sendCommand']>[0]): void {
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
        const amount = Number(btn.dataset.amt ?? '1');
        if (!resourceId) return;
        this.dispatchAndRefresh(state, {
          type: 'trade_resource',
          playerId: pid,
          locationId,
          resourceId,
          amount,
          action: 'buy',
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-trade-sell]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const resourceId = btn.dataset.tradeSell as ResourceId | undefined;
        const amount = Number(btn.dataset.amt ?? '1');
        if (!resourceId || amount <= 0) return;
        this.dispatchAndRefresh(state, {
          type: 'trade_resource',
          playerId: pid,
          locationId,
          resourceId,
          amount,
          action: 'sell',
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

    container.querySelector('#dock-colonize')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'colonize_planet',
        playerId: pid,
        planetId: locationId,
        focus: this.selectedFocus,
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

    container.querySelector('#dock-collect-stock')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'collect_stockpile',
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

    container.querySelector('#dock-strip-mine')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'strip_mine',
        playerId: pid,
        planetId: locationId,
      });
    });

    container.querySelector('#dock-assimilate')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'assimilate_planet',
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
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
