// packages: swr swr/immutable swr/mutation

class Result {
  data: any;
  key: any;
  load: any;
  trigger(arg) {
    this.data = this.load(this.key, { arg });
    return this.data;
  }
  mutate(next) {
    this.data = typeof next === 'function' ? next(this.data) : next;
    return this.data;
  }
}

export { Result as SWRResponse, Result as SWRMutationResponse };

export default function use(key, load, options, $site: Result) {
  const given = typeof key === 'function' ? key() : key;
  const data = load(given);
  if ($maybe) $site.data = data;
  if ($maybe) $site.data = options.fallbackData;
  $site.key = given;
  $site.load = load;
  options.onSuccess(data);
  return $site;
}
