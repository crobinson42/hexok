---
"hexok": patch
---

A use case from a `UseCase.context` family with a guard or hooks throws when it is constructed and `execute` is a class field. Before, the field replaced the wrapped method, so the guard and the hooks never ran. Declare `execute` as a method.
