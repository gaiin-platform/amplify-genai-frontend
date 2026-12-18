/**
 * Newer Node versions (25+) ship an experimental global `localStorage` that is `undefined` unless
 * `--localstorage-file` is passed. In vitest's jsdom environment `window` IS `globalThis`, so that
 * broken global shadows jsdom's storage and tests touching `localStorage` throw "Cannot read
 * properties of undefined (reading 'getItem')". When that happens, restore a working Storage
 * (jsdom's own if vitest exposes it, else a small in-memory one).
 *
 * A no-op on Node versions without the problem and in the plain `node` environment (no `window`).
 */
class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(String(key), String(value));
  }
  [name: string]: any;
}

if (typeof window !== 'undefined') {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    let broken = false;
    try {
      broken = (globalThis as any)[name] == null;
    } catch {
      broken = true;
    }
    if (!broken) continue;
    const fromJsdom = (globalThis as any).jsdom?.window?.[name];
    Object.defineProperty(globalThis, name, {
      value: fromJsdom ?? new MemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}

// Marks this file as a module (required by `isolatedModules`; Next's build type-checks it).
export {};
