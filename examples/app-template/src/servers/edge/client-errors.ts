import { domainErrorDefs } from '#data/errors/domain.js';
import {
  type ClientDomainCode,
  domainErrorStatuses,
} from './domain-error-statuses.js';

type DomainCode = keyof typeof domainErrorStatuses;

/**
 * Every client-facing domain error, with its status. Procedures declare this
 * map once. A use case can throw a new code without a contract edit: the
 * status table is the only list, and a TypeScript client already narrows on
 * the code and its `data`.
 */
export const clientErrors = Object.fromEntries(
  (Object.keys(domainErrorStatuses) as DomainCode[])
    .filter(
      (code): code is ClientDomainCode => domainErrorStatuses[code] !== null,
    )
    .map((code) => [
      code,
      { ...domainErrorDefs[code], status: domainErrorStatuses[code] },
    ]),
) as {
  [K in ClientDomainCode]: (typeof domainErrorDefs)[K] & {
    status: (typeof domainErrorStatuses)[K];
  };
};
