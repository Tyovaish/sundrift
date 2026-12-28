import type {
  GameCommand,
  GameEvent,
  GameState,
  PlayerId,
} from '../core/types';
import { GameEngine } from '../sim/engine';
import type { IGameTransport, StateListener } from './transport';

export class LocalTransport implements IGameTransport {
  readonly mode = 'local' as const;
  readonly localPlayerId: PlayerId;
  private engine: GameEngine;
  private listeners = new Set<StateListener>();

  constructor(initialState: GameState) {
    this.engine = new GameEngine(initialState);
    this.localPlayerId = initialState.localPlayerId;
  }

  getEngine(): GameEngine {
    return this.engine;
  }

  setPaused(paused: boolean): void {
    this.engine.setPaused(paused);
    this.notify([]);
  }

  getState(): GameState {
    return this.engine.getState();
  }

  sendCommand(cmd: GameCommand): GameEvent[] {
    const events = this.engine.dispatch(cmd);
    this.notify(events);
    return events;
  }

  step(dt: number): GameEvent[] {
    const events = this.engine.step(dt);
    this.notify(events);
    return events;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  disconnect(): void {
    this.listeners.clear();
  }

  private notify(events: GameEvent[]): void {
    const state = this.engine.getState();
    for (const listener of this.listeners) {
      listener(state, events);
    }
  }
}
