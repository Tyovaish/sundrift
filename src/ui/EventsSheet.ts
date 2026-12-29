import { EVENT_DIFFICULTY_META, QUALITY_META, RARITY_META } from '../core/constants';
import type { GameState, PlayerShip, WorldEvent, WorldEventKind } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getResourceIconSvg } from '../render/resourceIcons';
import { getLocationById } from '../sim/economy';

export interface EventsSheetCallbacks {
  onTrackEvent?: (eventId: string) => void;
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem.toString().padStart(2, '0')}s` : `${rem}s`;
}

function eventKindMeta(kind: WorldEventKind): { icon: string; label: string; badgeClass: string } {
  switch (kind) {
    case 'named_raider':
      return { icon: '☠', label: 'NAMED RAIDER', badgeClass: 'terra' };
    case 'debris_field':
      return { icon: '◈', label: 'SALVAGE FIELD', badgeClass: 'amber' };
    case 'escort_convoy':
      return { icon: '⛨', label: 'ESCORT CONVOY', badgeClass: 'sage' };
  }
}

/**
 * Frontier Signals & Dynamic Random Events sheet inside the Command Hub.
 */
export class EventsSheet {
  private container: HTMLElement | null = null;
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: EventsSheetCallbacks = {},
  ) {}

  render(container: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const now = performance.now();
    if (this.container === container && now - this.lastRenderMs < 350 && this.lastSig !== '') {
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

    const liveEvents = (state.worldEvents ?? [])
      .filter((ev) => ev.phase === 'uninvestigated' || ev.phase === 'active')
      .sort((a, b) => {
        if (a.tracked !== b.tracked) return a.tracked ? -1 : 1;
        if (a.phase !== b.phase) return a.phase === 'active' ? -1 : 1;
        const da = Math.hypot(a.x - player.x, a.y - player.y);
        const db = Math.hypot(b.x - player.x, b.y - player.y);
        return da - db;
      });

    const cardsHtml =
      liveEvents.length === 0
        ? `<div class="sd-card">
            <div class="sd-title">Scanning Frontier Frequencies...</div>
            <div class="sd-sub" style="margin-top:4px;">
              No active signals right now. Long-range sensors periodically detect <strong>? Frontier Signals</strong> scaled by difficulty — Low signals yield credits &amp; ore, while High difficulty contracts drop Gear &amp; Quantum Relics.
            </div>
          </div>`
        : liveEvents.map((ev) => this.renderEventCard(state, player, ev)).join('');

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Frontier Events (${liveEvents.length})</div>
              <div class="sd-sub">Fly within 420m of any <strong>?</strong> signal to reveal difficulty &amp; rewards.</div>
            </div>
            <span class="sd-badge amber" style="white-space:nowrap;flex-shrink:0;">${player.stats.bountiesClaimed} Cleared</span>
          </div>
        </div>

        <div class="sd-stack">${cardsHtml}</div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private renderEventCard(state: GameState, player: PlayerShip, ev: WorldEvent): string {
    const dist = Math.round(Math.hypot(ev.x - player.x, ev.y - player.y));
    const diffMeta = EVENT_DIFFICULTY_META[ev.difficulty ?? 'low'];
    const diffBadge = `<span class="sd-badge" style="color:${esc(diffMeta.color)};border-color:${esc(diffMeta.color)};">${esc(diffMeta.label)}</span>`;

    if (ev.phase === 'uninvestigated') {
      return `
        <div class="sd-card ${ev.tracked ? 'amber' : ''}">
          <div class="sd-between">
            <div class="sd-row" style="gap:6px;">
              <span class="sd-badge amber">? SIGNAL</span>
              <span class="sd-badge">Ring ${ev.ring}</span>
              ${diffBadge}
            </div>
            <span class="sd-mono" style="font-size:10px;color:#a9b0c2;">${dist}m · ${esc(formatTimer(ev.expiresIn))}</span>
          </div>

          <div class="sd-title" style="margin-top:6px;">Unidentified Frontier Signal</div>
          <div class="sd-sub" style="margin-top:3px;">
            Fly within 420m to reveal — could be a <strong>Named Raider</strong>, <strong>Debris Salvage Field</strong>, or <strong>Stranded Convoy</strong>.
          </div>

          <div class="sd-between" style="margin-top:9px;">
            <span class="sd-badge">${ev.difficulty === 'high' ? 'Gear + QRL Tier' : ev.difficulty === 'medium' ? 'Ore + QRL Tier' : 'Credits + Ore Tier'}</span>
            <div class="sd-row" style="gap:6px;">
              <button type="button" class="sd-btn sm" data-dismiss-event="${esc(ev.id)}">Dismiss</button>
              <button type="button" class="sd-btn sm ${ev.tracked ? 'primary' : 'amber'}" data-track-event="${esc(ev.id)}">
                ${ev.tracked ? 'Tracking' : 'Track ?'}
              </button>
            </div>
          </div>
        </div>
      `;
    }

    const meta = eventKindMeta(ev.kind);
    const relicBadge =
      ev.rewardRelics > 0 ? `<span class="sd-badge ice">+${ev.rewardRelics} QRL</span>` : '';
    const partBadge = ev.rewardPartRarity
      ? `<span class="sd-badge" style="color:${esc(RARITY_META[ev.rewardPartRarity].color)};border-color:${esc(RARITY_META[ev.rewardPartRarity].color)};">+${esc(RARITY_META[ev.rewardPartRarity].name)} Gear</span>`
      : '';
    const resBadges = (ev.rewardResources ?? [])
      .map((entry) => {
        const qMeta = entry.quality ? QUALITY_META[entry.quality] : null;
        return `<span class="sd-badge" style="gap:3px;">${getResourceIconSvg(entry.id, 11)}+${entry.amount}${qMeta ? ` <span style="color:${esc(qMeta.color)};">${esc(qMeta.short)}</span>` : ''}</span>`;
      })
      .join('');

    let statusHtml = '';
    if (ev.kind === 'named_raider') {
      const boss = ev.raiderShipId
        ? state.enemies.find((e) => e.id === ev.raiderShipId && e.hp > 0)
        : undefined;
      const hpPct = boss ? Math.max(0, Math.round((boss.hp / Math.max(1, boss.maxHp)) * 100)) : 100;
      statusHtml = `
        <div class="sd-sub" style="margin-top:6px;color:#f0957f;">
          Target Hull: <strong>${hpPct}%</strong> · Instant payout on defeat
        </div>
        <div class="sd-bar" style="margin-top:4px;"><div class="sd-bar-fill terra" style="width:${hpPct}%;"></div></div>
      `;
    } else if (ev.kind === 'debris_field') {
      const pct = Math.max(0, Math.min(100, Math.round((ev.salvageProgress ?? 0) * 100)));
      if (!ev.salvageStarted) {
        statusHtml = `
          <div class="sd-sub" style="margin-top:6px;color:#e8a863;">
            Fly within 140m &amp; tap <strong>EXTRACT</strong> to begin salvage (scavenger ambush risk).
          </div>
        `;
      } else {
        const trapNote = ev.trapTriggered
          ? ` · <span style="color:#f0957f;">Scavenger Ambush!</span>`
          : '';
        statusHtml = `
          <div class="sd-sub" style="margin-top:6px;color:#e8a863;">
            Salvage Beam: <strong>${pct}%</strong> (hold orbit inside 140m ring)${trapNote}
          </div>
          <div class="sd-bar" style="margin-top:4px;"><div class="sd-bar-fill amber" style="width:${pct}%;"></div></div>
        `;
      }
    } else if (ev.kind === 'escort_convoy') {
      const destName = ev.destLocationId
        ? (getLocationById(state, ev.destLocationId)?.name ?? 'Destination')
        : 'Destination';
      const ship = ev.escortShipId
        ? state.enemies.find((e) => e.id === ev.escortShipId && e.hp > 0)
        : undefined;
      const hpPct = ship ? Math.max(0, Math.round((ship.hp / Math.max(1, ship.maxHp)) * 100)) : 100;
      if (!ev.escortStarted) {
        statusHtml = `
          <div class="sd-sub" style="margin-top:6px;color:#7ea88e;">
            Holding in interaction circle · Fly close &amp; tap <strong>ESCORT</strong> to guide to <strong>${esc(destName)}</strong>
          </div>
        `;
      } else {
        const dest = ev.destLocationId ? getLocationById(state, ev.destLocationId) : undefined;
        const startDist = Math.max(1, ev.escortStartDist ?? 1);
        const remDist = dest && ship ? Math.hypot(dest.x - ship.x, dest.y - ship.y) : startDist;
        const transitPct = Math.max(0, Math.min(100, Math.round((1 - remDist / startDist) * 100)));
        statusHtml = `
          <div class="sd-sub" style="margin-top:6px;color:#7ea88e;">
            Escorting to <strong>${esc(destName)}</strong> · Transit ${transitPct}% · Convoy Hull ${hpPct}%
          </div>
          <div class="sd-bar" style="margin-top:4px;"><div class="sd-bar-fill sage" style="width:${transitPct}%;"></div></div>
        `;
      }
    }

    const canDismiss = !(ev.kind === 'escort_convoy' && ev.escortStarted);

    return `
      <div class="sd-card ${ev.kind === 'escort_convoy' && ev.escortStarted ? 'sage' : ev.tracked ? 'amber' : ''}">
        <div class="sd-between">
          <div class="sd-row" style="gap:6px;">
            <span class="sd-badge ${esc(meta.badgeClass)}">${esc(meta.icon)} ${esc(meta.label)}</span>
            ${diffBadge}
            <span class="sd-badge">R${ev.ring}</span>
          </div>
          <span class="sd-mono" style="font-size:10px;color:#a9b0c2;">${dist}m</span>
        </div>

        <div class="sd-title" style="margin-top:6px;">${esc(ev.title)}</div>
        <div class="sd-sub" style="margin-top:3px;">${esc(ev.description)}</div>
        ${statusHtml}

        <div class="sd-between" style="margin-top:9px;gap:6px;flex-wrap:wrap;">
          <div class="sd-row" style="gap:5px;">
            <span class="sd-badge amber">+${ev.rewardCredits} CR</span>
            ${resBadges}
            ${relicBadge}
            ${partBadge}
          </div>
          <div class="sd-row" style="gap:6px;">
            ${canDismiss ? `<button type="button" class="sd-btn sm" data-dismiss-event="${esc(ev.id)}">Dismiss</button>` : ''}
            <button type="button" class="sd-btn sm ${ev.tracked ? 'primary' : ''}" data-track-event="${esc(ev.id)}">
              ${ev.tracked ? 'Tracking' : 'Track'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const eSig = (state.worldEvents ?? [])
      .filter((ev) => ev.phase === 'uninvestigated' || ev.phase === 'active')
      .map((ev) => {
        const distBucket = Math.round(Math.hypot(ev.x - player.x, ev.y - player.y) / 40);
        const ship =
          ev.escortShipId || ev.raiderShipId
            ? state.enemies.find((e) => e.id === (ev.escortShipId ?? ev.raiderShipId))
            : undefined;
        const hpBucket = ship ? Math.round(ship.hp / 10) : 0;
        const progBucket = Math.round((ev.salvageProgress ?? 0) * 20);
        return `${ev.id}:${ev.phase}:${ev.difficulty}:${ev.tracked ? 1 : 0}:${ev.escortStarted ? 1 : 0}:${ev.salvageStarted ? 1 : 0}:${ev.trapTriggered ? 1 : 0}:${Math.floor(ev.expiresIn / 5)}:${distBucket}:${hpBucket}:${progBucket}`;
      })
      .join('|');
    return `${player.stats.bountiesClaimed}|${eSig}`;
  }

  private bindEvents(container: HTMLElement, state: GameState): void {
    const playerId = state.localPlayerId;

    container.querySelectorAll<HTMLButtonElement>('[data-track-event]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eventId = btn.dataset.trackEvent;
        if (!eventId) return;
        const current = (state.worldEvents ?? []).find((ev) => ev.id === eventId);
        const nextId = current?.tracked ? null : eventId;
        this.transport.sendCommand({
          type: 'track_event',
          playerId,
          eventId: nextId,
        });
        if (nextId) {
          this.callbacks.onTrackEvent?.(nextId);
        }
        this.lastSig = '';
        this.render(container, this.transport.getState());
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-dismiss-event]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eventId = btn.dataset.dismissEvent;
        if (!eventId) return;
        this.transport.sendCommand({
          type: 'dismiss_event',
          playerId,
          eventId,
        });
        this.lastSig = '';
        this.render(container, this.transport.getState());
      });
    });
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
