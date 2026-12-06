import type { Logger } from '@hexok/logger';
import { isPFError } from '@ts-pf/protocol';

/**
 * `onError` for the ts-pf handlers. Declared and protocol errors are
 * expected. Unknown throws and `INTERNAL` are logged.
 */
export function logUnexpected(logger: Logger): (error: unknown) => void {
  return (error) => {
    if (isPFError(error) && error.code !== 'INTERNAL') return;
    logger.error(error instanceof Error ? error : 'Internal error');
  };
}
