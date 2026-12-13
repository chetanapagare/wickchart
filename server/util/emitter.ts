/** A tiny typed event emitter. A throwing listener is reported to onListenerError and never breaks the emitter. */
export class Emitter<Events extends object> {
  private readonly handlers: { [K in keyof Events]?: Array<(payload: Events[K]) => void> } = {};

  on<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): void {
    (this.handlers[event] ??= []).push(handler);
  }

  protected onListenerError(_error: unknown): void {}

  protected emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    for (const handler of this.handlers[event] ?? []) {
      try {
        handler(payload);
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
