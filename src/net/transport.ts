import type { GameCommand, GameEvent, GameState, PlayerId } from '../core/types';

export type StateListener = (state: GameState, events: GameEvent[]) => void;

/**
 * Transport boundary separating the browser UI/Renderer from the simulation authority.
 *
 * - Single-player runs `LocalTransport` directly in-browser with zero network latency.
 * - Future multiplayer plugs in `WebSocketTransport` targeting an authoritative server
 *   running the exact same headless `src/sim/*` modules — no UI or renderer rewrites needed.
 */
export interface IGameTransport {
  readonly mode: 'local' | 'remote';
  readonly localPlayerId: PlayerId;
  getState(): GameState;
  sendCommand(cmd: GameCommand): GameEvent[];
  step(dt: number): GameEvent[];
  subscribe(listener: StateListener): () => void;
  disconnect(): void;
}

/**
 * Placeholder WebSocket transport scaffold demonstrating how the command/snapshot
 * protocol expands to a real-time authoritative multiplayer server.
 */
export class WebSocketTransport implements IGameTransport {
  readonly mode = 'remote' as const;
  readonly localPlayerId: PlayerId;
  private ws: WebSocket | null = null;
  private latestState: GameState;
  private listeners = new Set<StateListener>();

  constructor(url: string, localPlayerId: PlayerId, initialState: GameState) {
    this.localPlayerId = localPlayerId;
    this.latestState = initialState;
    this.connect(url);
  }

  private connect(url: string): void {
    if (typeof WebSocket === 'undefined') return;
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (ev) => {
      try {
        const packet = JSON.parse(String(ev.data)) as {
          type: 'snapshot';
          state: GameState;
          events?: GameEvent[];
        };
        if (packet.type === 'snapshot' && packet.state) {
          this.latestState = packet.state;
          const events = packet.events ?? [];
          for (const listener of this.listeners) {
            listener(this.latestState, events);
          }
        }
      } catch {
        // ignore malformed packets
      }
    });
  }

  getState(): GameState {
    return this.latestState;
  }

  sendCommand(cmd: GameCommand): GameEvent[] {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'command', command: cmd }));
    }
    return [];
  }

  step(_dt: number): GameEvent[] {
    // Server drives authoritative simulation ticks; client interpolates snapshots.
    return [];
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  disconnect(): void {
    this.ws?.close();
    this.ws = null;
    this.listeners.clear();
  }
}
