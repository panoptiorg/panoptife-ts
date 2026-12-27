// The places that the rows for this program name: `Arg(1).<object#handler>`.

/** An argument of a call, or a part of it. undefined: each part. */
interface Place {
  readonly argument: number;
  readonly parts: ReadonlyArray<string | undefined>;
  /** `Arg(1).Parameter(0)`: what the function in the argument gets */
  readonly parameter?: number;
}

export function placeOf(text: string | undefined): Place | undefined {
  const m = /^Arg\((\d+)\)(.*?)(?:\.Parameter\((\d+)\))?$/.exec(text ?? '');
  if (!m) return undefined;
  const parts = [...m[2]!.matchAll(/<object#([^>]+)>|\{\}/g)].map((x) => x[1]);
  return { argument: Number(m[1]), parts, parameter: m[3] === undefined ? undefined : Number(m[3]) };
}
