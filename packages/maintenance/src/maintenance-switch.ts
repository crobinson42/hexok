import { Errors, Port } from 'hexok';
import type {
  MaintenanceNotice,
  MaintenanceState,
} from './maintenance-state.js';

export class MaintenanceError extends Errors('maintenance', {
  Unavailable: { message: 'The maintenance switch could not be reached' },
}) {}

/**
 * The on or off state that every process of an application shares. An adapter that cannot reach its store rejects with
 * `MaintenanceError.Unavailable`, and does so within a bounded time.
 */
export abstract class MaintenanceSwitch extends Port('MaintenanceSwitch') {
  abstract read(): Promise<MaintenanceState>;
  /** Turning it on again replaces the notice. */
  abstract turnOn(notice?: MaintenanceNotice): Promise<void>;
  abstract turnOff(): Promise<void>;
}
