import { Events } from 'obsidian';
import type { EventRef } from 'obsidian';

export type { EventRef };

type EventCallback<Payload> = (event: Payload) => void;

export class EventBus<EventMap extends object> {
  private readonly events = new Events();
  private readonly active: { [K in keyof EventMap]?: { value: EventMap[K] } } = {};

  public constructor(private onListenerError: (event: string, error: unknown) => void) {}

  public on<EventName extends keyof EventMap & string>(event: EventName, callback: EventCallback<EventMap[EventName]>): EventRef {
    return this.events.on(event, () => {
      try {
        const payload = this.active[event];

        if (payload) callback(payload.value);
      }
      catch (error) {
        this.onListenerError(event, error);
      }
    });
  }

  public off(ref: EventRef): void {
    this.events.offref(ref);
  }

  public emit<EventName extends keyof EventMap & string>(event: EventName, data: EventMap[EventName]): void {
    const previous = this.active[event];

    this.active[event] = { value: data };

    try {
      this.events.trigger(event);
    } finally {
      if (previous) this.active[event] = previous;
      else delete this.active[event];
    }
  }
}
