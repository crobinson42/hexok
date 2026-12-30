import { Adapter } from 'hexok';
import {
  type MaintenanceNotice,
  type MaintenanceState,
  parseMaintenanceNotice,
} from './maintenance-state.js';
import { MaintenanceSwitch } from './maintenance-switch.js';

/**
 * Keeps the state in the process, so it switches one process. Use it in tests, and with `{ active: true, notice: {} }` for a process
 * that must be in maintenance whatever the shared switch says.
 */
export class MemoryMaintenanceSwitch extends Adapter(MaintenanceSwitch) {
  #state: MaintenanceState;

  constructor(initial: MaintenanceState = { active: false }) {
    super();
    this.#state = initial.active
      ? { active: true, notice: parseMaintenanceNotice(initial.notice) }
      : initial;
  }

  async read(): Promise<MaintenanceState> {
    return this.#state;
  }

  async turnOn(notice: MaintenanceNotice = {}): Promise<void> {
    this.#state = { active: true, notice: parseMaintenanceNotice(notice) };
  }

  async turnOff(): Promise<void> {
    this.#state = { active: false };
  }
}
