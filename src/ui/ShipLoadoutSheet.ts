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

interface SlotSpec {
  slot: PartSlotType;
  label: string;
  maxSlots: number;
  unlockedCount: number;
  unlockTechForIndex: (idx: number) => string;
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

    const slotSpecs: SlotSpec[] = [
      {
        slot: 'weapon',
        label: 'Weapon Hardpoints',
        maxSlots: 3,
        unlockedCount: stats.weaponSlots,
        unlockTechForIndex: (idx) =>
          idx === 1 ? 'Twin Weapon Hardpoint' : 'Tri-Weapon Reactor Core',
      },
      {
        slot: 'storage',
        label: 'Cargo Bays',
        maxSlots: 2,
        unlockedCount: stats.storageSlots,
        unlockTechForIndex: () => 'Expanded Reactor Frame',
      },
      {
        slot: 'thruster',
        label: 'Thruster Drive',
        maxSlots: 1,
        unlockedCount: 1,
        unlockTechForIndex: () => '',
      },
      {
        slot: 'hull',
        label: 'Hull Plating',
        maxSlots: 1,
        unlockedCount: 1,
        unlockTechForIndex: () => '',
      },
      {
        slot: 'utility',
        label: 'Utility Modules',
        maxSlots: 2,
        unlockedCount: stats.utilitySlots,
        unlockTechForIndex: () => 'Expanded Reactor Frame',
      },
    ];

    const slotsHtml = slotSpecs
      .map((spec) => {
        const items: string[] = [];
        for (let i = 0; i < spec.maxSlots; i++) {
          const locked = i >= spec.unlockedCount;
          if (locked) {
            items.push(`
              <div class="sd-card" style="padding:9px 10px;opacity:0.55;border-style:dashed;">
                <div class="sd-between">
                  <span class="sd-title" style="font-size:12px;">${esc(spec.slot.toUpperCase())} #${i + 1} · LOCKED</span>
                  <span class="sd-badge">TECH</span>
                </div>
                <div class="sd-sub" style="font-size:11px;margin-top:3px;">
                  Unlock via Ship Tech: <strong>${esc(spec.unlockTechForIndex(i))}</strong>
                </div>
              </div>
            `);
            continue;
          }

          const equipped = player.loadout[spec.slot]?.[i] ?? null;
          if (!equipped) {
            items.push(`
              <div class="sd-card" style="padding:9px 10px;border-style:dashed;">
                <div class="sd-between">
                  <span class="sd-sub">${esc(spec.slot.toUpperCase())} #${i + 1} — Empty Hardpoint</span>
                  <span class="sd-badge">OPEN</span>
                </div>
              </div>
            `);
            continue;
          }

          const rarity = RARITY_META[equipped.rarity];
          const canUnequip =
            totalCargoUsed + 1 <= stats.cargoCapacity - (equipped.stats.cargoCapacity ?? 0);
          items.push(`
            <div class="sd-card" style="padding:9px 10px;border-color:${esc(rarity.color)}66;">
              <div class="sd-between">
                <div style="min-width:0;">
                  <div class="sd-row" style="gap:6px;">
                    <span class="sd-title" style="font-size:13px;color:${esc(rarity.color)};">${esc(equipped.name)}</span>
                    <span class="sd-badge amber sd-mono">⚡${equipped.energyCost}</span>
                  </div>
                  <div class="sd-mono" style="font-size:11px;color:#d6d0c4;margin-top:3px;">${esc(formatPartSummary(equipped))}</div>
                </div>
                <button type="button" class="sd-btn sm" data-unequip-slot="${esc(spec.slot)}" data-unequip-idx="${i}" ${canUnequip ? '' : 'disabled'}>
                  ${canUnequip ? 'Unequip' : 'Hold Full'}
                </button>
              </div>
            </div>
          `);
        }

        return `
          <div class="sd-section-hdr">${esc(spec.label)} (${spec.unlockedCount}/${spec.maxSlots})</div>
          <div class="sd-stack" style="gap:6px;">${items.join('')}</div>
        `;
      })
      .join('');

    const sortedInventory = [...player.inventory].sort((a, b) => {
      const rDiff = RARITY_ORDER[b.rarity] - RARITY_ORDER[a.rarity];
      if (rDiff !== 0) return rDiff;
      return b.tier - a.tier;
    });

    const invHtml =
      sortedInventory.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No unequipped gear in cargo hold. Fabricate slot-specific Loot Crates at Manufacturing colonies or visit Trade Space Stations.</div></div>`
        : sortedInventory
            .map((part: ShipPart) => {
              const rarity = RARITY_META[part.rarity];
              const check = canEquipPart(player, state.unlockedTechs, part);
              const salvage = getPartSalvageYield(part);
              const qMeta = QUALITY_META[salvage.quality];
              const equipText = check.ok
                ? 'Equip'
                : `Need ${check.resultingEnergy}/${check.maxEnergy}⚡`;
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
                    <span class="sd-sub" style="font-size:10px;">Sell for CR at Trade Stations only</span>
                    <div class="sd-row" style="gap:6px;">
                      <button type="button" class="sd-btn sm danger" data-scrap-part="${esc(part.id)}" title="Break down into resources">
                        Salvage → ${getResourceIconSvg(salvage.baseRes, 13)}${salvage.baseQty} ${getResourceIconSvg('alloys', 13)}${salvage.alloyQty} <span style="opacity:0.85;">[${esc(qMeta.short)}]</span>
                      </button>
                      <button type="button" class="sd-btn sm primary" data-equip-part="${esc(part.id)}" ${check.ok ? '' : 'disabled'}>
                        ${esc(equipText)}
                      </button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('');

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
            Balance weapons, cargo bays, and thrusters within your reactor limit. Unequipped gear uses 1 cargo slot each.
          </div>
        </div>

        ${this.renderShipSchematic(player, stats)}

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

        ${slotsHtml}

        <div class="sd-section-hdr">Loot Inventory (${player.inventory.length})</div>
        <div class="sd-stack">${invHtml}</div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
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

      const fill = locked
        ? '#121521'
        : part
          ? `${rarityColor}33`
          : '#161a29';
      const stroke = locked
        ? 'rgba(169,176,194,0.28)'
        : part
          ? rarityColor
          : 'rgba(232,168,99,0.55)';
      const dash = locked || !part ? 'stroke-dasharray="3 2"' : '';
      const textFill = locked
        ? '#6f778c'
        : part
          ? '#f2e7d3'
          : '#a9b0c2';

      return `
        <g opacity="${locked ? '0.6' : '1'}">
          <rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="5"
            fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="1.4" ${dash} />
          <text x="${cx}" y="${cy + 3.5}" text-anchor="middle"
            font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="600"
            fill="${esc(textFill)}">${esc(label)}</text>
        </g>
      `;
    };

    return `
      <div class="sd-card" style="padding:10px 12px;">
        <div class="sd-between" style="margin-bottom:6px;">
          <span class="sd-section-hdr" style="margin:0;">Hardpoint Schematic</span>
          <div class="sd-row" style="gap:8px;font-size:10px;color:#a9b0c2;">
            <span>● Filled</span>
            <span>◌ Open</span>
            <span style="opacity:0.6;">✕ Locked</span>
          </div>
        </div>
        <svg viewBox="0 0 260 152" width="100%" style="display:block;max-height:148px;" aria-label="Top-down ship hardpoint schematic">
          <!-- Hull silhouette -->
          <polygon points="130,8 158,42 232,88 222,114 162,102 152,134 108,134 98,102 38,114 28,88 102,42"
            fill="#191e2e" stroke="rgba(242,231,211,0.2)" stroke-width="1.3" stroke-linejoin="round" />
          <line x1="130" y1="14" x2="130" y2="128" stroke="rgba(242,231,211,0.08)" stroke-width="1" />

          ${node('W1', 130, 26, 30, 18, 'weapon', 0, stats.weaponSlots)}
          ${node('W2', 74, 54, 30, 18, 'weapon', 1, stats.weaponSlots)}
          ${node('W3', 186, 54, 30, 18, 'weapon', 2, stats.weaponSlots)}

          ${node('U1', 46, 92, 30, 18, 'utility', 0, stats.utilitySlots)}
          ${node('S1', 90, 84, 30, 18, 'storage', 0, stats.storageSlots)}
          ${node('HULL', 130, 84, 38, 20, 'hull', 0, 1)}
          ${node('S2', 170, 84, 30, 18, 'storage', 1, stats.storageSlots)}
          ${node('U2', 214, 92, 30, 18, 'utility', 1, stats.utilitySlots)}

          ${node('THR', 130, 126, 38, 18, 'thruster', 0, 1)}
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
    return `${Math.round(player.hp)}:${Math.round(player.shield)}:${Math.round(player.fuel)}:${cargoUsed}:${state.unlockedTechs.join(',')}:${loadoutSig}:${invSig}`;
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
        this.dispatchAndRefresh(state, {
          type: 'equip_part',
          playerId: pid,
          partId,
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
