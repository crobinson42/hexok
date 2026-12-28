/** The rules `hexok check` enforces. Each one is stated in `agent/hexok/architecture.md`. */
export type Rule =
  | 'layout'
  | 'name'
  | 'one-export'
  | 'service-class'
  | 'placement'
  | 'token'
  | 'execute-method'
  | 'missing-compose'
  | 'import-direction'
  | 'feature-import'
  | 'feature-cycle'
  | 'relative-import'
  | 'testing-import'
  | 'library'
  | 'env'
  | 'function-port';

export type Violation = {
  readonly rule: Rule;
  /** From the directory the check ran in, with forward slashes. */
  readonly path: string;
  readonly line: number;
  readonly message: string;
};
