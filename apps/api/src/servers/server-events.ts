import { Injectable, Logger } from '@nestjs/common';
import type { TaskEvent } from '@enderite/shared';

/** Something that happened on a server. `player` is set for events about one player. */
export interface ServerEvent { type: TaskEvent; serverId: string; player?: string }
type Listener = (e: ServerEvent) => Promise<void> | void;

/** Tells whoever listens (the schedules) what happens on the servers. Inside this process only; nothing is stored. */
@Injectable()
export class ServerEventsService {
  private readonly log = new Logger(ServerEventsService.name);
  private readonly listeners: Listener[] = [];

  listen(f: Listener) { this.listeners.push(f); }

  /** Never throws and never waits: whoever reports an event must not fail or slow down because of what follows from it. */
  emit(e: ServerEvent) {
    for (const f of this.listeners) {
      void (async () => f(e))().catch((err: Error) => this.log.error(`handling ${e.type} of ${e.serverId} failed: ${err.stack ?? err.message}`));
    }
  }
}
