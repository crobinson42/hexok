import type { ScheduleRegistration } from '@hexok/schedule-coordinator';
import type { InternalCtx } from './internal-use-case.js';
import { InternalUseCase } from './internal-use-case.js';

/** Cron fields a scheduled use case declares. `onTick` is filled in by the instance. */
export type ScheduleSpec = Omit<ScheduleRegistration, 'onTick'>;

/**
 * Internal use case that owns its cron registration.
 * Lives in `shared/` so another feature can schedule work without importing `posts`.
 * `execute` still accepts only `InternalUseCase.call()`. The coordinator never builds that context.
 * `registration()` passes the tick's abort signal on that context.
 *
 * ```ts
 * class SubscriberReminder extends ScheduledUseCase('subscribers.remind', {
 *   name: 'subscriber-reminder',
 *   cron: '0 0 * * *',
 *   timezone: 'UTC',
 * }) {
 *   async execute(ctx: UseCase.Ctx<typeof InternalUseCase>): Promise<void> {}
 * }
 *
 * schedule.register(new SubscriberReminder(deps).registration());
 * ```
 */
export function ScheduledUseCase<
  const Token extends string,
  const Schedule extends ScheduleSpec,
>(token: Token, schedule: Schedule) {
  abstract class Scheduled extends InternalUseCase(token) {
    /** Cron fields passed to {@link ScheduledUseCase}. */
    static readonly schedule: Schedule = schedule;

    /** Job for `ScheduleCoordinator.register`. `onTick` calls `execute`. */
    registration(this: {
      execute(ctx: InternalCtx): Promise<unknown>;
    }): ScheduleRegistration {
      return {
        ...schedule,
        onTick: async ({ signal }) => {
          if (signal.aborted) return;
          await this.execute(InternalUseCase.call(signal));
        },
      };
    }
  }

  return Scheduled;
}
