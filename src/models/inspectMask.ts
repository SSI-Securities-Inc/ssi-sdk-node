/**
 * Internal helper (NOT re-exported from `models/index.ts`): hide identifying fields from
 * `console.log` / `util.inspect`, while the object itself stays intact.
 *
 * It adds a NON-enumerable `[util.inspect.custom]` method. `inspect` then prints a shallow copy in
 * which the listed keys read `[redacted]`. Nothing else changes: `obj.field`, `Object.keys`,
 * `JSON.stringify` and spreads see the real value. A spread / `Object.assign` copy is a new plain
 * object without the method, so it prints in full again.
 */

const INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom');
const REDACTED = '[redacted]';

type InspectFn = (value: unknown, options?: unknown) => string;

export function hideFromInspect<T extends object>(target: T, keys: readonly string[]): T {
  Object.defineProperty(target, INSPECT_CUSTOM, {
    value(this: Record<string, unknown>, _depth: unknown, options: unknown, inspect?: InspectFn) {
      const copy: Record<string, unknown> = { ...this };
      for (const key of keys) {
        if (key in copy) copy[key] = REDACTED;
      }
      return typeof inspect === 'function' ? inspect(copy, options) : copy;
    },
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return target;
}
