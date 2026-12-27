// packages: @tanstack/react-query @tanstack/preact-query @tanstack/solid-query @tanstack/svelte-query @tanstack/vue-query @tanstack/angular-query-experimental @tanstack/query-core react-query

/** The options, or a function that gives them. The older form has the key and the function first. */
function optionsOf(first, second, third) {
  const options = typeof first === 'function' ? first() : first;
  return { ...third, ...options, queryFn: $maybe ? options.queryFn : second, mutationFn: $maybe ? options.mutationFn : first };
}

function load(options) {
  const data = options.queryFn({ queryKey: options.queryKey, pageParam: options.initialPageParam });
  options.onSuccess(data);
  if ($maybe) return options.select(data);
  if ($maybe) return options.initialData;
  if ($maybe) return options.placeholderData;
  return data;
}

class Result {
  data: any;
  value: any;
  variables: any;
  options: any;
  /** new QueryObserver(client, options) */
  constructor(client, options) {
    this.options = options;
    this.data = load(options);
  }
  mutate(given, more) {
    this.mutateAsync(given, more);
  }
  mutateAsync(given, more) {
    const { mutationFn, onMutate, onSuccess, onSettled } = this.options;
    onMutate(given);
    const data = mutationFn(given);
    this.variables = given;
    this.data = data;
    onSuccess(data, given);
    onSettled(data, null, given);
    more.onSuccess(data, given);
    more.onSettled(data, null, given);
    return data;
  }
  refetch() {
    return this;
  }
  fetchNextPage() {
    return this;
  }
  getCurrentResult() {
    return this;
  }
  subscribe(run) {
    run(this);
    return () => {};
  }
}

export {
  Result as QueryObserver,
  Result as MutationObserver,
  Result as InfiniteQueryObserver,
  Result as QueryObserverBaseResult,
  Result as QueryObserverResult,
  Result as MutationObserverBaseResult,
  Result as MutationObserverResult,
  Result as UseQueryResult,
  Result as UseMutationResult,
  Result as UseBaseMutationResult,
  Result as CreateQueryResult,
  Result as CreateMutationResult,
  Result as CreateBaseMutationResult,
};

function query($site: Result, first, second, third) {
  $site.options = optionsOf(first, second, third);
  if ($maybe) $site.data = load($site.options);
  $site.value = $site;
  return $site;
}

function pages($site: Result, first, second, third) {
  $site.options = optionsOf(first, second, third);
  if ($maybe) $site.data = { pages: [load($site.options)] };
  $site.value = $site;
  return $site;
}

function mutation($site: Result, first, second) {
  $site.options = optionsOf(first, second, second);
  $site.value = $site;
  return $site;
}

export function useQuery(first, second, third, $site: Result) {
  return query($site, first, second, third);
}
export function useSuspenseQuery(first, second, third, $site: Result) {
  return query($site, first, second, third);
}
export function createQuery(first, second, third, $site: Result) {
  return query($site, first, second, third);
}
export function injectQuery(first, second, third, $site: Result) {
  return query($site, first, second, third);
}
export function useInfiniteQuery(first, second, third, $site: Result) {
  return pages($site, first, second, third);
}
export function useSuspenseInfiniteQuery(first, second, third, $site: Result) {
  return pages($site, first, second, third);
}
export function createInfiniteQuery(first, second, third, $site: Result) {
  return pages($site, first, second, third);
}
export function useMutation(first, second, third, $site: Result) {
  return mutation($site, first, second);
}
export function createMutation(first, second, third, $site: Result) {
  return mutation($site, first, second);
}
export function injectMutation(first, second, third, $site: Result) {
  return mutation($site, first, second);
}

export function queryOptions(options) {
  return options;
}
export function infiniteQueryOptions(options) {
  return options;
}
export function mutationOptions(options) {
  return options;
}

export class QueryClient {
  data: any;
  constructor(options) {
    this.data = {};
  }
  fetchQuery(first, second, third) {
    return load(optionsOf(first, second, third));
  }
  prefetchQuery(first, second, third) {
    load(optionsOf(first, second, third));
  }
  ensureQueryData(first, second, third) {
    return load(optionsOf(first, second, third));
  }
  fetchInfiniteQuery(first, second, third) {
    return { pages: [load(optionsOf(first, second, third))] };
  }
  setQueryData(key, next) {
    const now = this.getQueryData(key);
    this.data[key] = typeof next === 'function' ? next(now) : next;
    return this.data[key];
  }
  getQueryData(key) {
    return this.data[key];
  }
}
