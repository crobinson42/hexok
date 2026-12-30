---
"@hexok/maintenance": minor
---

Add `@hexok/maintenance`: the `MaintenanceSwitch` port, `MemoryMaintenanceSwitch`, and `Maintenance`, which answers 503 in place of any Node or fetch handler while the switch is on. `pausable` stops background work for the same time.
