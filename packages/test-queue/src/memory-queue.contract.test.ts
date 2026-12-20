import { MemoryQueue } from '@hexok/queue';
import { describeQueueContract } from './contract.js';

describeQueueContract('MemoryQueue', () => {
  const queue = new MemoryQueue({ visibilityMs: 200 });
  return {
    queue,
    start: () => queue.start(),
    visibilityMs: 200,
    patienceMs: 0,
    settle: () => queue.drain(),
    advance: (ms) => queue.advance(ms),
    stop: () => queue.stop(),
  };
});
