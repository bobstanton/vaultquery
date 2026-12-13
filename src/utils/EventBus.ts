import { Events } from 'obsidian';
import type { EventRef } from 'obsidian';

export type { EventRef };

type EventCallback<Payload> = (event: Payload) => void;

export class EventBus<EventMap extends object> {
  private events = new Events();

  public constructor(private onListenerError: (event: string, error: unknown) => void) {}

  public on<EventName extends keyof EventMap & string>(event: EventName, callback: EventCallback<EventMap[EventName]>): EventRef {
    return this.events.on(event, (...data: unknown[]) => {
      try {
        callback(data[0] as EventMap[EventName]);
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
    this.events.trigger(event, data);
  }
}
