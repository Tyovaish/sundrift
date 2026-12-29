import {
  getCargoUsed,
  getPlayerCargoUsed,
  QUALITY_META,
  RARITY_META,
} from '../core/constants';
import type {
  ComputedShipStats,
  GameState,
  PartSlotType,
  PlayerShip,
  Rarity,
  ShipPart,
} from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getResourceIconSvg } from '../render/resourceIcons';
import {
  canEquipPart,
  compareParts,
  computeShipStats,
  formatPartSummary,
  getPartSalvageYield,
} from '../sim/lootGen';

const RARITY_ORDER: Record<Rarity, number> = {
  relic: 4,
  rare: 3,
  uncommon: 2,
  common: 1,
};

const SLOT_TITLES: Record<PartSlotType, string> = {
  weapon: 'Weapon Hardpoint',
  storage: 'Cargo Bay',
  thruster: 'Thruster Drive',
  hull: 'Hull Plating',
  utility: 'Utility Module',
};

function getUnlockTechName(slot: PartSlotType, idx: number): string {
  if (slot === 'weapon') {
    return idx === 1 ? 'Twin Weapon Hardpoint' : 'Tri-Weapon Hardpoint';
  }
  if (slot === 'storage') {
    return 'Secondary Cargo Bay';
  }
  if (slot === 'utility') {
    return 'Secondary Utility Mount';
  }
  return '';
}

function getUnlockedCount(stats: ComputedShipStats, slot: PartSlotType): number {
  if (slot === 'weapon') return stats.weaponSlots;
  if (slot === 'storage') return stats.storageSlots;
  if (slot === 'utility') return stats.utilitySlots;
  return 1;
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class ShipLoadoutSheet {
  private container: HTMLElement | null = null;
  private lastSig = '';
  private lastRenderMs = 0;
  private selectedSlot: { slot: PartSlotType; idx: number } = { slot: 'weapon', idx: 0 };
  private inventoryView: 'slot' | 'all' = 'slot';

  constructor(private readonly transport: IGameTransport) {}

  render(container: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const now = performance.now();
    if (this.container === container && now - this.lastRenderMs < 400 && this.lastSig !== '') {
      return;
    }

    const sig = this.computeSignature(state, player);
    if (this.container === container && sig === this.lastSig) {
      return;
    }

    this.container = container;
    this.lastSig = sig;
    this.lastRenderMs = now;
    const prevScroll = container.scrollTop;

    const stats = computeShipStats(player, state.unlockedTechs);
    const resCargoUsed = getCargoUsed(player.cargo);
    const totalCargoUsed = getPlayerCargoUsed(player);
    const firepowerDps = stats.weapons.reduce(
      (sum, w) => sum + (w.stats.damage ?? 0) * (w.stats.fireRate ?? 1),
      0,
    );

    const energyPct = Math.max(
      0,
      Math.min(100, Math.round((stats.usedEnergy / Math.max(1, stats.maxEnergy)) * 100)),
    );
    const energyColor =
      stats.usedEnergy > stats.maxEnergy
        ? '#d46b54'
        : energyPct >= 85
          ? '#e8a863'
          : '#7ea88e';

    const inspectorHtml = this.renderSelectedSlotInspector(state, player, stats, totalCargoUsed);
    const allInvHtml =
      this.inventoryView === 'all'
        ? this.renderAllInventoryList(state, player)
        : '';

    const compatCount = player.inventory.filter(
      (p) => p.slot === this.selectedSlot.slot,
    ).length;

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card amber">
          <div class="sd-between">
            <span class="sd-title">Ship Reactor Energy</span>
            <span class="sd-mono" style="font-size:13px;font-weight:700;color:${esc(energyColor)};">
              ⚡ ${stats.usedEnergy} / ${stats.maxEnergy} Energy
            </span>
          </div>
          <div class="sd-bar-track" style="margin-top:7px;height:9px;">
            <div class="sd-bar-fill" style="width:${energyPct}%;background:${esc(energyColor)};"></div>
          </div>
          <div class="sd-sub" style="font-size:11px;margin-top:6px;">
            Tap any hardpoint on the ship schematic below to inspect equipped gear &amp; compare upgrades.
          </div>
        </div>

        ${this.renderShipSchematic(player, stats)}

        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.inventoryView === 'slot' ? 'active' : ''}" data-inv-view="slot">
            Selected Slot (${compatCount})
          </button>
          <button type="button" class="sd-tab ${this.inventoryView === 'all' ? 'active' : ''}" data-inv-view="all">
            All Inventory (${player.inventory.length})
          </button>
        </div>

        ${this.inventoryView === 'slot' ? inspectorHtml : allInvHtml}

        <div class="sd-section-hdr">Computed Ship Telemetry</div>
        <div class="sd-grid-4">
          <div class="sd-stat-box">
            <div class="sd-stat-k">Hull</div>
            <div class="sd-stat-v">${Math.round(player.hp)} / ${stats.maxHp}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Shield</div>
            <div class="sd-stat-v">${Math.round(player.shield)} / ${stats.maxShield}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Speed / Boost</div>
            <div class="sd-stat-v">${stats.speed} / ${stats.boostSpeed}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Hyper-Fuel</div>
            <div class="sd-stat-v">${Math.round(player.fuel)} / ${stats.fuelMax}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Cargo Hold</div>
            <div class="sd-stat-v">${totalCargoUsed} / ${stats.cargoCapacity}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Resources / Gear</div>
            <div class="sd-stat-v">${resCargoUsed} + ${player.inventory.length}</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Firepower</div>
            <div class="sd-stat-v">${Math.round(firepowerDps)} DPS</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Mining Rate</div>
            <div class="sd-stat-v">${stats.miningRate.toFixed(1)}/s</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Scan Radius</div>
            <div class="sd-stat-v">${stats.scanRadius}m</div>
          </div>
          <div class="sd-stat-box">
            <div class="sd-stat-k">Stealth Detect</div>
            <div class="sd-stat-v" style="${stats.stealthFactor < 1 ? 'color:#7ea88e;' : ''}">${
              stats.stealthFactor < 1
                ? `${Math.round(stats.stealthFactor * 100)}% (-${Math.round((1 - stats.stealthFactor) * 100)}%)`
                : `${Math.round(stats.stealthFactor * 100)}%`
            }</div>
          </div>
        </div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private slotHasUpgrade(player: PlayerShip, slot: PartSlotType, idx: number): boolean {
    const equipped = player.loadout[slot]?.[idx] ?? null;
    return player.inventory.some(
      (candidate) =>
        candidate.slot === slot &&
        compareParts(candidate, equipped).verdict === 'better',
    );
  }

  private renderSelectedSlotInspector(
    state: GameState,
    player: PlayerShip,
    stats: ComputedShipStats,
    totalCargoUsed: number,
  ): string {
    const { slot, idx } = this.selectedSlot;
    const unlockedCount = getUnlockedCount(stats, slot);
    const locked = idx >= unlockedCount;
    const slotLabel =
      slot === 'hull' || slot === 'thruster'
        ? SLOT_TITLES[slot]
        : `${SLOT_TITLES[slot]} #${idx + 1}`;

    if (locked) {
      const reqTech = getUnlockTechName(slot, idx);
      return `
        <div class="sd-card" style="border-style:dashed;border-color:rgba(242,231,211,0.22);">
          <div class="sd-between">
            <span class="sd-title">${esc(slotLabel)} · LOCKED</span>
            <span class="sd-badge terra">TECH REQUIRED</span>
          </div>
          <div class="sd-sub" style="margin-top:6px;">
            Unlock <strong>${esc(reqTech)}</strong> in the Ship Slots tech section at a Science colony to mount gear here.
          </div>
        </div>
      `;
    }

    const equipped = player.loadout[slot]?.[idx] ?? null;
    let equippedHtml = '';
    if (!equipped) {
      equippedHtml = `
        <div style="padding:8px 10px;border-radius:10px;border:1px dashed rgba(232,168,99,0.45);background:rgba(16,19,29,0.6);">
          <div class="sd-between">
            <span class="sd-sub">Empty Hardpoint — tap any compatible part below to mount</span>
            <span class="sd-badge amber">OPEN</span>
          </div>
        </div>
      `;
    } else {
      const rarity = RARITY_META[equipped.rarity];
      const canUnequip =
        totalCargoUsed + 1 <= stats.cargoCapacity - (equipped.stats.cargoCapacity ?? 0);
      equippedHtml = `
        <div style="padding:9px 10px;border-radius:10px;border:1px solid ${esc(rarity.color)}88;background:rgba(16,19,29,0.72);">
          <div class="sd-between">
            <div style="min-width:0;">
              <div class="sd-row" style="gap:6px;">
                <span class="sd-title" style="font-size:13px;color:${esc(rarity.color)};">${esc(equipped.name)}</span>
                <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
                <span class="sd-badge amber sd-mono">⚡${equipped.energyCost}</span>
              </div>
              <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:4px;">${esc(formatPartSummary(equipped))}</div>
            </div>
            <button type="button" class="sd-btn sm" data-unequip-slot="${esc(slot)}" data-unequip-idx="${idx}" ${canUnequip ? '' : 'disabled'}>
              ${canUnequip ? 'Unequip' : 'Hold Full'}
            </button>
          </div>
        </div>
      `;
    }

    const compatible = player.inventory
      .filter((p) => p.slot === slot)
      .map((part) => ({ part, cmp: compareParts(part, equipped) }))
      .sort((a, b) => {
        if (b.cmp.scoreDiff !== a.cmp.scoreDiff) {
          return b.cmp.scoreDiff - a.cmp.scoreDiff;
        }
        return RARITY_ORDER[b.part.rarity] - RARITY_ORDER[a.part.rarity];
      });

    const compatHtml =
      compatible.length === 0
        ? `<div class="sd-sub" style="padding:6px 2px;">No ${esc(slot)} gear in cargo hold. Craft ${esc(slot)} crates at Manufacturing colonies or buy at Trade Stations.</div>`
        : compatible
            .map(({ part, cmp }) => {
              const rarity = RARITY_META[part.rarity];
              const check = canEquipPart(player, state.unlockedTechs, part, idx);
              const salvage = getPartSalvageYield(part);
              const qMeta = QUALITY_META[salvage.quality];

              const verdictBadge =
                cmp.verdict === 'better'
                  ? `<span class="sd-badge sage">BETTER ▲</span>`
                  : cmp.verdict === 'sidegrade'
                    ? `<span class="sd-badge amber">SIDEGRADE</span>`
                    : `<span class="sd-badge" style="opacity:0.75;">LOWER</span>`;

              const deltaChips = cmp.deltas
                .map((d) => {
                  const color = d.isBetter ? '#7ea88e' : '#f0957f';
                  return `<span class="sd-mono" style="font-size:10px;padding:1px 6px;border-radius:6px;background:rgba(16,19,29,0.8);border:1px solid ${color}66;color:${color};">${esc(d.formatted)}</span>`;
                })
                .join('');

              const equipLabel = !check.ok
                ? `Need ${check.resultingEnergy}/${check.maxEnergy}⚡`
                : equipped
                  ? 'Swap'
                  : 'Equip';

              return `
                <div class="sd-card" style="padding:9px 10px;border-color:${cmp.verdict === 'better' ? 'rgba(126,168,142,0.65)' : `${rarity.color}55`};">
                  <div class="sd-between">
                    <div style="min-width:0;">
                      <div class="sd-row" style="gap:5px;">
                        <span class="sd-title" style="font-size:13px;color:${esc(rarity.color)};">${esc(part.name)}</span>
                        ${verdictBadge}
                      </div>
                      <div class="sd-sub" style="font-size:10.5px;">Tier ${part.tier} · ${esc(rarity.name)} · ⚡${part.energyCost}</div>
                    </div>
                  </div>
                  <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:4px;">${esc(formatPartSummary(part))}</div>
                  ${deltaChips ? `<div class="sd-row" style="gap:4px;margin-top:6px;">${deltaChips}</div>` : ''}
                  <div class="sd-between" style="margin-top:8px;">
                    <button type="button" class="sd-btn sm danger" data-scrap-part="${esc(part.id)}" title="Break down into resources">
                      Salvage → ${getResourceIconSvg(salvage.baseRes, 12)}${salvage.baseQty} ${getResourceIconSvg('alloys', 12)}${salvage.alloyQty} [${esc(qMeta.short)}]
                    </button>
                    <button type="button" class="sd-btn sm ${cmp.verdict === 'better' ? 'sage' : 'primary'}" data-equip-part="${esc(part.id)}" data-equip-slot-idx="${idx}" ${check.ok ? '' : 'disabled'}>
                      ${esc(equipLabel)}
                    </button>
                  </div>
                </div>
              `;
            })
            .join('');

    return `
      <div class="sd-card">
        <div class="sd-between" style="margin-bottom:7px;">
          <span class="sd-title">${esc(slotLabel)}</span>
          <span class="sd-badge ice">${esc(slot.toUpperCase())}</span>
        </div>
        ${equippedHtml}
        <div class="sd-section-hdr" style="margin-top:10px;">Compatible Cargo Gear (${compatible.length})</div>
        <div class="sd-stack" style="gap:7px;">${compatHtml}</div>
      </div>
    `;
  }

  private renderAllInventoryList(state: GameState, player: PlayerShip): string {
    const sortedInventory = [...player.inventory].sort((a, b) => {
      const rDiff = RARITY_ORDER[b.rarity] - RARITY_ORDER[a.rarity];
      if (rDiff !== 0) return rDiff;
      return b.tier - a.tier;
    });

    if (sortedInventory.length === 0) {
      return `<div class="sd-card"><div class="sd-sub">No unequipped gear in cargo hold. Fabricate crates at Manufacturing colonies or visit Trade Space Stations.</div></div>`;
    }

    const cards = sortedInventory
      .map((part: ShipPart) => {
        const rarity = RARITY_META[part.rarity];
        const slots = player.loadout[part.slot] ?? [];
        const baseline = slots[0] ?? null;
        const cmp = compareParts(part, baseline);
        const check = canEquipPart(player, state.unlockedTechs, part);
        const salvage = getPartSalvageYield(part);
        const qMeta = QUALITY_META[salvage.quality];
        const verdictBadge =
          cmp.verdict === 'better'
            ? `<span class="sd-badge sage">BETTER ▲</span>`
            : cmp.verdict === 'sidegrade'
              ? `<span class="sd-badge amber">SIDEGRADE</span>`
              : `<span class="sd-badge" style="opacity:0.75;">LOWER</span>`;

        const equipText = check.ok
          ? 'Equip'
          : `Need ${check.resultingEnergy}/${check.maxEnergy}⚡`;
        return `
          <div class="sd-card" style="padding:10px 11px;border-color:${esc(rarity.color)}55;">
            <div class="sd-between">
              <div>
                <div class="sd-row" style="gap:5px;">
                  <span class="sd-title" style="color:${esc(rarity.color)};">${esc(part.name)}</span>
                  ${verdictBadge}
                </div>
                <div class="sd-sub" style="font-size:11px;text-transform:uppercase;">${esc(part.slot)} · Tier ${part.tier} · ⚡${part.energyCost}</div>
              </div>
              <span class="sd-badge" style="color:${esc(rarity.color)};border-color:${esc(rarity.color)};">${esc(rarity.name)}</span>
            </div>
            <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:5px;">
              ${esc(formatPartSummary(part))}
            </div>
            <div class="sd-between" style="margin-top:8px;">
              <button type="button" class="sd-btn sm danger" data-scrap-part="${esc(part.id)}" title="Break down into resources">
                Salvage → ${getResourceIconSvg(salvage.baseRes, 13)}${salvage.baseQty} ${getResourceIconSvg('alloys', 13)}${salvage.alloyQty} [${esc(qMeta.short)}]
              </button>
              <button type="button" class="sd-btn sm ${cmp.verdict === 'better' ? 'sage' : 'primary'}" data-equip-part="${esc(part.id)}" ${check.ok ? '' : 'disabled'}>
                ${esc(equipText)}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    return `<div class="sd-stack">${cards}</div>`;
  }

  private renderShipSchematic(player: PlayerShip, stats: ComputedShipStats): string {
    const node = (
      label: string,
      cx: number,
      cy: number,
      w: number,
      h: number,
      slot: PartSlotType,
      idx: number,
      unlockedCount: number,
    ): string => {
      const locked = idx >= unlockedCount;
      const part = !locked ? player.loadout[slot]?.[idx] ?? null : null;
      const rarityColor = part ? RARITY_META[part.rarity].color : '';
      const isSelected = this.selectedSlot.slot === slot && this.selectedSlot.idx === idx;
      const hasUpgrade = !locked && this.slotHasUpgrade(player, slot, idx);

      const fill = locked
        ? '#121521'
        : part
          ? `${rarityColor}38`
          : '#161a29';
      const stroke = isSelected
        ? '#f4bd6a'
        : locked
          ? 'rgba(169,176,194,0.28)'
          : part
            ? rarityColor
            : 'rgba(232,168,99,0.55)';
      const strokeW = isSelected ? '2.2' : '1.4';
      const dash = !isSelected && (locked || !part) ? 'stroke-dasharray="3 2"' : '';
      const textFill = locked
        ? '#6f778c'
        : part
          ? '#f2e7d3'
          : '#a9b0c2';

      const selectedRing = isSelected
        ? `<rect x="${cx - w / 2 - 3}" y="${cy - h / 2 - 3}" width="${w + 6}" height="${h + 6}" rx="7" fill="none" stroke="#f4bd6a" stroke-width="1" opacity="0.7" />`
        : '';

      const upgradeDot = hasUpgrade
        ? `<g>
             <circle cx="${cx + w / 2 - 1}" cy="${cy - h / 2 + 1}" r="6" fill="#7ea88e" stroke="#141722" stroke-width="1.2" />
             <text x="${cx + w / 2 - 1}" y="${cy - h / 2 + 4}" text-anchor="middle" font-size="8" font-weight="700" fill="#141722">▲</text>
           </g>`
        : '';

      return `
        <g data-select-slot="${esc(slot)}" data-select-idx="${idx}" opacity="${locked ? '0.68' : '1'}" style="cursor:pointer;" role="button" tabindex="0">
          ${selectedRing}
          <rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="5"
            fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${strokeW}" ${dash} />
          <text x="${cx}" y="${cy + 3.5}" text-anchor="middle"
            font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600"
            fill="${esc(textFill)}">${esc(label)}</text>
          ${upgradeDot}
        </g>
      `;
    };

    return `
      <div class="sd-card" style="padding:10px 12px;">
        <div class="sd-between" style="margin-bottom:6px;">
          <span class="sd-section-hdr" style="margin:0;">Tap Hardpoint to Inspect</span>
          <div class="sd-row" style="gap:8px;font-size:10px;color:#a9b0c2;">
            <span style="color:#7ea88e;">▲ Upgrade</span>
            <span>● Filled</span>
            <span style="opacity:0.6;">✕ Locked</span>
          </div>
        </div>
        <svg viewBox="0 0 260 156" width="100%" style="display:block;max-height:156px;" aria-label="Interactive top-down ship hardpoint schematic">
          <!-- Hull silhouette -->
          <polygon points="130,8 158,42 232,88 222,114 162,102 152,136 108,136 98,102 38,114 28,88 102,42"
            fill="#191e2e" stroke="rgba(242,231,211,0.22)" stroke-width="1.3" stroke-linejoin="round" />
          <line x1="130" y1="14" x2="130" y2="130" stroke="rgba(242,231,211,0.08)" stroke-width="1" />

          ${node('W1', 130, 26, 32, 19, 'weapon', 0, stats.weaponSlots)}
          ${node('W2', 74, 54, 32, 19, 'weapon', 1, stats.weaponSlots)}
          ${node('W3', 186, 54, 32, 19, 'weapon', 2, stats.weaponSlots)}

          ${node('U1', 46, 92, 32, 19, 'utility', 0, stats.utilitySlots)}
          ${node('S1', 90, 84, 32, 19, 'storage', 0, stats.storageSlots)}
          ${node('HULL', 130, 84, 40, 21, 'hull', 0, 1)}
          ${node('S2', 170, 84, 32, 19, 'storage', 1, stats.storageSlots)}
          ${node('U2', 214, 92, 32, 19, 'utility', 1, stats.utilitySlots)}

          ${node('THR', 130, 128, 40, 19, 'thruster', 0, 1)}
        </svg>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const loadoutSig = (['weapon', 'storage', 'thruster', 'hull', 'utility'] as PartSlotType[])
      .map((slot) => (player.loadout[slot] ?? []).map((p) => p?.id ?? '-').join(','))
      .join('|');
    const invSig = player.inventory.map((p) => p.id).join(',');
    const cargoUsed = getPlayerCargoUsed(player);
    return `${this.selectedSlot.slot}:${this.selectedSlot.idx}:${this.inventoryView}:${Math.round(player.hp)}:${Math.round(player.shield)}:${Math.round(player.fuel)}:${cargoUsed}:${state.unlockedTechs.join(',')}:${loadoutSig}:${invSig}`;
  }

  private dispatchAndRefresh(state: GameState, cmd: Parameters<IGameTransport['sendCommand']>[0]): void {
    this.transport.sendCommand(cmd);
    this.lastSig = '';
    this.lastRenderMs = 0;
    if (this.container) {
      this.render(this.container, this.transport.getState() ?? state);
    }
  }

  private bindEvents(container: HTMLElement, state: GameState): void {
    const pid = state.localPlayerId;

    container.querySelectorAll<HTMLElement>('[data-select-slot]').forEach((el) => {
      el.addEventListener('click', () => {
        const slot = el.dataset.selectSlot as PartSlotType | undefined;
        const idx = Number(el.dataset.selectIdx ?? '0');
        if (!slot) return;
        this.selectedSlot = { slot, idx };
        this.inventoryView = 'slot';
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState() ?? state);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-inv-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.invView as 'slot' | 'all' | undefined;
        if (!view || view === this.inventoryView) return;
        this.inventoryView = view;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState() ?? state);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-unequip-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.unequipSlot as PartSlotType | undefined;
        const slotIndex = Number(btn.dataset.unequipIdx ?? '0');
        if (!slot) return;
        this.dispatchAndRefresh(state, {
          type: 'unequip_part',
          playerId: pid,
          slot,
          slotIndex,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-equip-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.dataset.equipPart;
        if (!partId) return;
        const slotIndexStr = btn.dataset.equipSlotIdx;
        const slotIndex = slotIndexStr !== undefined ? Number(slotIndexStr) : undefined;
        this.dispatchAndRefresh(state, {
          type: 'equip_part',
          playerId: pid,
          partId,
          slotIndex,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-scrap-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.dataset.scrapPart;
        if (!partId) return;
        this.dispatchAndRefresh(state, {
          type: 'scrap_part',
          playerId: pid,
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
