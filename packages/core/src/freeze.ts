/**
 * Freezes a value and every object and array in it, and gives it back: a kept view is shared by every read of its
 * revision, so nothing may change it. A `Map` is left as it is, read-only by its type.
 */
export function deepFreeze<T>(value: T): T {
	if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
	if (value instanceof Map) return value;
	Object.freeze(value);
	for (const item of Object.values(value)) deepFreeze(item);
	return value;
}
