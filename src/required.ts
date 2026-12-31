/** Check a lifecycle or data invariant before using the value. */
export function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value, received " + String(value));
  return value;
}
