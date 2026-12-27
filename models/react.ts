// packages: react preact preact/hooks preact/compat

class State {
  value: any;
}

export function useState(first, $site: State) {
  if ($maybe) $site.value = typeof first === 'function' ? first() : first;
  return [
    $site.value,
    (next) => {
      $site.value = typeof next === 'function' ? next($site.value) : next;
    },
  ];
}

export function useReducer(reducer, first, init, $site: State) {
  if ($maybe) $site.value = init ? init(first) : first;
  return [
    $site.value,
    (action) => {
      $site.value = reducer($site.value, action);
    },
  ];
}

export function useActionState(act, first, link, $site: State) {
  if ($maybe) $site.value = first;
  return [
    $site.value,
    (data) => {
      $site.value = act($site.value, data);
    },
  ];
}

export function useOptimistic(state, update, $site: State) {
  if ($maybe) $site.value = state;
  return [
    $site.value,
    (v) => {
      $site.value = update ? update($site.value, v) : v;
    },
  ];
}

class Ref {
  current: any;
}

export function useRef(first, $site: Ref) {
  if ($maybe) $site.current = first;
  return $site;
}

export function createRef($site: Ref) {
  return $site;
}

export function useImperativeHandle(ref, make) {
  if (typeof ref === 'function') ref(make());
  else ref.current = make();
}

export function useMemo(make) {
  return make();
}

export function useCallback(f) {
  return f;
}

export function useEffect(run) {
  const stop = run();
  stop();
}

export function useLayoutEffect(run) {
  const stop = run();
  stop();
}

export function useInsertionEffect(run) {
  const stop = run();
  stop();
}

export function useSyncExternalStore(subscribe, now) {
  subscribe(() => {});
  return now();
}

export function useDeferredValue(value) {
  return value;
}

export function useTransition() {
  return [false, (run) => run()];
}

export function startTransition(run) {
  run();
}

export class Component {
  props: any;
  state: any;
  setState(next, done) {
    const given = typeof next === 'function' ? next(this.state, this.props) : next;
    this.state = { ...this.state, ...given };
    done();
  }
}

export class PureComponent extends Component {}

export function memo(component) {
  return component;
}

export function forwardRef(render) {
  return (props) => render(props, props.ref);
}

export function lazy(load) {
  return load().default;
}

/** A context is its own provider. */
class Context {
  value: any;
  Provider: Context;
  Consumer: Context;
  $render(props) {
    if ($maybe) this.value = props.value;
    if (typeof props.children === 'function') props.children(this.value);
  }
}

export { Context, Context as Provider, Context as ProviderExoticComponent, Context as Consumer };

export function createContext(first, $site: Context) {
  if ($maybe) $site.value = first;
  $site.Provider = $site;
  $site.Consumer = $site;
  return $site;
}

export function useContext(context) {
  return context.value;
}

export function use(what) {
  return $maybe ? what.value : what;
}
