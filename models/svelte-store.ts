// packages: svelte/store

class Store {
  value: any;
  start: any;
  from: any;
  change: any;
  set(value) {
    this.value = value;
  }
  update(change) {
    this.value = change(this.value);
  }
  subscribe(run) {
    run(this.value);
    return () => {};
  }
  $value() {
    return this.value;
  }
}

export { Store as Readable, Store as Writable };

export function writable(value, start, $site: Store) {
  if ($maybe) $site.value = value;
  $site.start = start;
  return $site;
}

export function writable$again($site: Store) {
  $site.start((v) => $site.set(v), (f) => $site.update(f));
}

export function readable(value, start, $site: Store) {
  if ($maybe) $site.value = value;
  $site.start = start;
  return $site;
}

export function readable$again($site: Store) {
  $site.start((v) => $site.set(v), (f) => $site.update(f));
}

export function derived(from, change, first, $site: Store) {
  if ($maybe) $site.value = first;
  $site.from = from;
  $site.change = change;
  return $site;
}

export function derived$again($site: Store) {
  const from = $site.from;
  const values = Array.isArray(from) ? [get(from[0]), get(from[1]), get(from[2]), get(from[3]), get(from[4]), get(from[5])] : get(from);
  const now = $site.change(values, (v) => $site.set(v), (f) => $site.update(f));
  if ($maybe) $site.value = now;
}

/** A store of this library, or any object with `subscribe`. */
export function get(store) {
  return store instanceof Store ? store.$value() : $read(store.subscribe);
}

export function $read(subscribe) {
  let value;
  subscribe((v) => {
    value = v;
  });
  return value;
}

export function readonly(store) {
  return store;
}

export function toStore(read, write, $site: Store) {
  $site.start = read;
  $site.change = write;
  return $site;
}

export function toStore$again($site: Store) {
  $site.change($site.value);
  $site.value = $site.start();
}

export function fromStore(store) {
  return {
    get current() {
      return get(store);
    },
    set current(value) {
      store.set(value);
    },
  };
}
