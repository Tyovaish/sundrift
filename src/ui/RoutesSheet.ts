import {
  ESCORT_CLEAR_COST,
  RESOURCE_LIST,
  RESOURCES,
} from '../core/constants';
import type { GameState, PlayerShip, ResourceId, RouteKind } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getLocationById } from '../sim/economy';
import { getMaxRoutes } from '../sim/routes';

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

export class RoutesSheet {
  private container: HTMLElement | null = null;
  private draftKind: RouteKind = 'trade';
  private draftFromId = '';
  private draftToId = '';
  private draftResourceId: ResourceId = 'silica';
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(private readonly transport: IGameTransport) {}

  render(container: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    // Avoid destroying an open native <select> dropdown while user is choosing
    const activeEl = document.activeElement;
    if (
      this.container === container &&
      activeEl &&
      container.contains(activeEl) &&
      activeEl.tagName === 'SELECT'
    ) {
      return;
    }

    const now = performance.now();
    if (this.container === container && now - this.lastRenderMs < 400 && this.lastSig !== '') {
      return;
    }

    const myRoutes = state.routes.filter((r) => r.ownerId === player.id);
    const maxRoutes = getMaxRoutes(state);
    const { fromOptions, toOptions } = this.getValidOptions(state, player);

    if (!fromOptions.some((o) => o.id === this.draftFromId)) {
      this.draftFromId = fromOptions[0]?.id ?? '';
    }
    const filteredTo = toOptions.filter((o) => o.id !== this.draftFromId);
    if (!filteredTo.some((o) => o.id === this.draftToId)) {
      this.draftToId = filteredTo[0]?.id ?? '';
    }

    const sig = this.computeSignature(state, player, myRoutes.length, maxRoutes, fromOptions, filteredTo);
    if (this.container === container && sig === this.lastSig) {
      return;
    }

    this.container = container;
    this.lastSig = sig;
    this.lastRenderMs = now;
    const prevScroll = container.scrollTop;

    const routesHtml =
      myRoutes.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No active automated routes. Establish a Trade or Manufacturing convoy below to generate passive credits, alloys, or RP.</div></div>`
        : myRoutes
            .map((r) => {
              const fromName = getLocationById(state, r.fromPlanetId)?.name ?? r.fromPlanetId;
              const toName = getLocationById(state, r.toPlanetId)?.name ?? r.toPlanetId;
              const resMeta = RESOURCES[r.resourceId];
              const pct = Math.max(0, Math.min(100, Math.round(r.courierProgress * 100)));
              const dirArrow = r.courierDirection >= 0 ? '→' : '←';
              const canEscort = player.credits >= ESCORT_CLEAR_COST;

              return `
                <div class="sd-card ${r.disrupted ? 'alert' : ''}">
                  <div class="sd-between">
                    <div class="sd-row" style="gap:6px;">
                      <span class="sd-badge ${r.kind === 'manufacturing' ? 'amber' : 'sage'}">${esc(r.kind.toUpperCase())}</span>
                      <span class="sd-badge" style="color:${esc(resMeta.color)};">${esc(resMeta.name)}</span>
                    </div>
                    <span class="sd-mono" style="font-size:12px;color:#e8a863;">+${Math.round(r.totalGenerated)} CR</span>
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
                            Hire an escort gunship or fly out to intercept the raiders along this lane.
                          </div>
                        </div>`
                      : ''
                  }

                  <div class="sd-row" style="margin-top:9px;justify-content:flex-end;">
                    ${
                      r.disrupted
                        ? `<button type="button" class="sd-btn sm primary" data-escort-route="${esc(r.id)}" ${canEscort ? '' : 'disabled'}>
                            Pay Escort (${ESCORT_CLEAR_COST} CR)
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

    const formNote =
      this.draftKind === 'manufacturing' && (fromOptions.length === 0 || filteredTo.length === 0)
        ? `<div class="sd-sub" style="color:#e8a863;">Manufacturing routes require at least 2 probed colonies owned by your faction.</div>`
        : fromOptions.length === 0 || filteredTo.length === 0
          ? `<div class="sd-sub" style="color:#e8a863;">Discover another station or colonize/probe a world to link a Trade Route.</div>`
          : '';

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-between">
          <div class="sd-section-hdr" style="margin:0;">Active Routes (${myRoutes.length} / ${maxRoutes})</div>
          <span class="sd-mono" style="font-size:11px;color:#a9b0c2;">${Math.floor(player.credits)} CR</span>
        </div>

        <div class="sd-stack">${routesHtml}</div>

        <div class="sd-section-hdr">Establish New Route</div>
        <div class="sd-card">
          <div class="sd-tabs" style="margin-bottom:10px;">
            <button type="button" class="sd-tab ${this.draftKind === 'trade' ? 'active' : ''}" data-route-kind="trade">Trade Route</button>
            <button type="button" class="sd-tab ${this.draftKind === 'manufacturing' ? 'active' : ''}" data-route-kind="manufacturing">Manufacturing Route</button>
          </div>

          <div class="sd-sub" style="font-size:11px;margin-bottom:8px;">
            ${
              this.draftKind === 'trade'
                ? 'Hauls goods between colonies and stations for recurring Credits.'
                : 'Transfers stockpiles between your colonies to boost Alloy output or Science RP.'
            }
          </div>

          <div class="sd-stack" style="gap:8px;">
            <div>
              <label class="sd-stat-k" for="route-from-sel">Source</label>
              <select id="route-from-sel" class="sd-select" style="margin-top:4px;">
                ${
                  fromOptions.length > 0
                    ? fromOptions
                        .map(
                          (o) =>
                            `<option value="${esc(o.id)}" ${o.id === this.draftFromId ? 'selected' : ''}>${esc(o.label)}</option>`,
                        )
                        .join('')
                    : `<option value="">No valid sources</option>`
                }
              </select>
            </div>

            <div>
              <label class="sd-stat-k" for="route-to-sel">Destination</label>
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
              <label class="sd-stat-k" for="route-res-sel">Resource</label>
              <select id="route-res-sel" class="sd-select" style="margin-top:4px;">
                ${RESOURCE_LIST.map((r) => {
                  const meta = RESOURCES[r];
                  return `<option value="${esc(r)}" ${r === this.draftResourceId ? 'selected' : ''}>${esc(meta.name)} (${meta.basePrice} CR base)</option>`;
                }).join('')}
              </select>
            </div>

            ${formNote}

            <button type="button" id="btn-launch-route" class="sd-btn primary block" ${canLaunch ? '' : 'disabled'}>
              ${myRoutes.length >= maxRoutes ? 'Max Route Capacity Reached' : 'Launch Route'}
            </button>
          </div>
        </div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private getValidOptions(
    state: GameState,
    player: PlayerShip,
  ): { fromOptions: LocationOption[]; toOptions: LocationOption[] } {
    const ownedPlanets: LocationOption[] = state.planets
      .filter((p) => p.probed && p.owner === player.faction)
      .map((p) => ({ id: p.id, label: `★ ${p.name} (Your Colony)` }));

    if (this.draftKind === 'manufacturing') {
      return { fromOptions: ownedPlanets, toOptions: ownedPlanets };
    }

    const discoveredStations: LocationOption[] = state.stations
      .filter((s) => s.discovered)
      .map((s) => ({
        id: s.id,
        label: `◈ ${s.name} (${s.isBlackMarket ? 'Black Market' : 'Station'})`,
      }));

    const tradeToPlanets: LocationOption[] = state.planets
      .filter((p) => p.probed && (p.owner === player.faction || p.owner === 'neutral'))
      .map((p) => ({
        id: p.id,
        label: p.owner === player.faction ? `★ ${p.name} (Your Colony)` : `${p.name} (Neutral)`,
      }));

    return {
      fromOptions: [...ownedPlanets, ...discoveredStations],
      toOptions: [...tradeToPlanets, ...discoveredStations],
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
          `${r.id}:${r.disrupted ? 1 : 0}:${Math.round(r.courierProgress * 20)}:${r.courierDirection}:${Math.round(r.totalGenerated)}`,
      )
      .join('|');
    return `${this.draftKind}:${this.draftFromId}:${this.draftToId}:${this.draftResourceId}:${count}/${maxRoutes}:${Math.floor(player.credits)}:${fromOptions.map((o) => o.id).join(',')}:${toOptions.map((o) => o.id).join(',')}:${rSig}`;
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

    container.querySelectorAll<HTMLElement>('[data-route-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.routeKind as RouteKind | undefined;
        if (!k) return;
        this.draftKind = k;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState());
      });
    });

    container.querySelector<HTMLSelectElement>('#route-from-sel')?.addEventListener('change', (ev) => {
      this.draftFromId = (ev.target as HTMLSelectElement).value;
      this.lastSig = '';
      this.lastRenderMs = 0;
      this.render(container, this.transport.getState());
    });

    container.querySelector<HTMLSelectElement>('#route-to-sel')?.addEventListener('change', (ev) => {
      this.draftToId = (ev.target as HTMLSelectElement).value;
    });

    container.querySelector<HTMLSelectElement>('#route-res-sel')?.addEventListener('change', (ev) => {
      this.draftResourceId = (ev.target as HTMLSelectElement).value as ResourceId;
    });

    container.querySelector('#btn-launch-route')?.addEventListener('click', () => {
      if (!this.draftFromId || !this.draftToId || this.draftFromId === this.draftToId) return;
      this.dispatchAndRefresh(state, {
        type: 'create_route',
        playerId: pid,
        kind: this.draftKind,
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
