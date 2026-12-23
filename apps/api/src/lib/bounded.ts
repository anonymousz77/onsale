/**
 * Set a key in a Map used as an in-process cache, evicting the oldest entries past `max`.
 * Maps iterate in insertion order, so re-inserting a key marks it as the newest.
 */
export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}
