/** The consumer group: a static `group` on the class, or the handler token. */
export function groupOf(handler: { readonly token: string }): string {
  const ctor: unknown = handler.constructor;
  if (typeof ctor !== 'function' || !('group' in ctor)) return handler.token;
  const group = ctor.group;
  if (typeof group !== 'string' || group === '') return handler.token;
  return group;
}
