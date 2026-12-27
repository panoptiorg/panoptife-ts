// packages: zustand zustand/vanilla

/** The state is the object of the store itself: a function in the state that
 *  changes the state has a short way to it. */
class Store {
  getState() {
    return this;
  }
  getInitialState() {
    return this;
  }
  setState(next) {
    Object.assign(this, typeof next === 'function' ? next(this) : next);
  }
  subscribe(run) {
    run(this, this);
    return () => {};
  }
  $call(select) {
    return select ? select(this) : this;
  }
}

export { Store as StoreApi, Store as UseBoundStore };

function fill(make, store: Store) {
  Object.assign(store, make((next) => store.setState(next), () => store, store));
  return store;
}

export function createStore(make, $site: Store) {
  return fill(make, $site);
}

export function create(make, $site: Store) {
  return fill(make, $site);
}

/** `create<State>()((set) => …)` */
export function create$0($site: Store) {
  return (make) => fill(make, $site);
}
export { create$0 as createStore$0 };

export function useStore(store: Store, select) {
  return select ? select(store) : store;
}
