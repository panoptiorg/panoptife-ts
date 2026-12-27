// packages: redux @reduxjs/toolkit react-redux reselect

class Store {
  state: any;
  reducer: any;
  getState() {
    return this.state;
  }
  dispatch(action) {
    if (typeof action === 'function') return action((a) => this.dispatch(a), () => this.state);
    this.state = this.reducer(this.state, action);
    return action;
  }
  subscribe(run) {
    run();
    return () => {};
  }
  replaceReducer(reducer) {
    this.reducer = reducer;
  }
}

export { Store, Store as EnhancedStore, Store as MiddlewareAPI };

function start($site: Store, reducer, state) {
  if ($maybe) $site.state = state;
  $site.reducer = reducer;
  return $site;
}

export function createStore(reducer, state, more, $site: Store) {
  return start($site, reducer, state);
}
export function legacy_createStore(reducer, state, more, $site: Store) {
  return start($site, reducer, state);
}
export function createStore$again($site: Store) {
  $site.state = $site.reducer($site.state, {});
}
export function legacy_createStore$again($site: Store) {
  $site.state = $site.reducer($site.state, {});
}

export function configureStore(options, $site: Store) {
  const { reducer } = options;
  return start($site, typeof reducer === 'function' ? reducer : combineReducers(reducer), options.preloadedState);
}
export function configureStore$again($site: Store) {
  $site.state = $site.reducer($site.state, {});
}

export function combineReducers(reducers) {
  return (state, action) => {
    const next = { ...state };
    for (const key of Object.keys(reducers)) next[key] = reducers[key](state[key], action);
    return next;
  };
}

export function bindActionCreators(creators, dispatch) {
  return creators;
}

export function createAction(type, prepare) {
  return (payload) => (prepare ? prepare(payload) : { type, payload });
}

export function createSlice(options) {
  const { reducers, initialState } = options;
  const actions = {};
  for (const key of Object.keys(reducers)) actions[key] = (payload) => ({ type: key, payload });
  return {
    actions,
    reducer: (state, action) => {
      const now = $maybe ? initialState : state;
      for (const key of Object.keys(reducers)) {
        const next = reducers[key](now, action);
        if ($maybe) return next;
      }
      return now;
    },
    getInitialState: () => initialState,
  };
}

export function createReducer(first, build) {
  return (state) => ($maybe ? first : state);
}

export function createAsyncThunk(type, load) {
  return (given) => (dispatch, getState) => {
    const payload = load(given, { dispatch, getState });
    dispatch({ type, payload, meta: { arg: given } });
    return { type, payload };
  };
}

export function createSelector$2(first, last) {
  return (state) => last(first(state));
}
export function createSelector$3(first, second, last) {
  return (state) => last(first(state), second(state));
}
export function createSelector$4(first, second, third, last) {
  return (state) => last(first(state), second(state), third(state));
}

export function useSelector(select) {
  return select($shared.state);
}

export function useStore() {
  return $shared;
}

export function useDispatch() {
  return (action) => $shared.dispatch(action);
}

/** The store of the program: `<Provider store={store}>`. */
const $shared = new Store();

export class Provider {
  $render(props) {
    $shared.state = props.store.state;
    $shared.reducer = props.store.reducer;
  }
}
