import { useSyncExternalStore } from "react";

/** Values by key, kept for the page's life and read live by what draws them. */
export interface KeyedStore<T> {
	readonly get: (key: string) => T;
	readonly set: (key: string, value: T) => void;
	/** The key's value, live; the empty one for no key. */
	readonly use: (key: string | null) => T;
}

export function keyedStore<T>(empty: T): KeyedStore<T> {
	const values = new Map<string, T>();
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void): (() => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	};
	const get = (key: string): T => values.get(key) ?? empty;
	return {
		get,
		set(key, value) {
			values.set(key, value);
			for (const listener of listeners) listener();
		},
		use: (key) => useSyncExternalStore(subscribe, () => (key === null ? empty : get(key))),
	};
}
