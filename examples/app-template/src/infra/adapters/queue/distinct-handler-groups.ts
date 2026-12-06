import { groupOf } from './handler-group.js';
import type { QueueEventHandler } from './subscribe-handler.js';

/**
 * Throw when two different handler classes would compete on one topic.
 * Same class twice is left to the queue. Different topics do not interact.
 */
export function assertDistinctHandlerGroups(
  handlers: readonly QueueEventHandler[],
): void {
  const seen = new Map<string, QueueEventHandler>();
  for (const handler of handlers) {
    const topic = handler.event.token;
    const group = groupOf(handler);
    const key = `${topic}\0${group}`;
    const previous = seen.get(key);
    if (
      previous !== undefined &&
      previous.constructor !== handler.constructor
    ) {
      throw new Error(
        `${label(previous)} and ${label(handler)} both consume topic "${topic}" group "${group}"`,
      );
    }
    seen.set(key, handler);
  }
}

function label(handler: QueueEventHandler): string {
  const name = handler.constructor.name;
  return `${name === '' ? 'handler' : name} (${handler.token})`;
}
