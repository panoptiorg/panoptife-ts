// A text that is made from parts of another text and of new parts. It knows for
// each position where it comes from, so messages and flows show the original.

interface Part {
  /** where the part starts in the new text */
  readonly at: number;
  /** its place in the original text */
  readonly from: number;
  /** a new text: all of it has one place */
  readonly made: boolean;
}

export class Rewrite {
  private readonly texts: string[] = [];
  private readonly parts: Part[] = [];
  private length = 0;

  constructor(private readonly original: string) {}

  /** A part of the original text. */
  copy(start: number, end: number): this {
    return this.push(this.original.slice(start, end), start, false);
  }

  /** A new text that belongs to this place. */
  add(text: string, from: number): this {
    return this.push(text, from, true);
  }

  private push(text: string, from: number, made: boolean): this {
    if (!text) return this;
    this.parts.push({ at: this.length, from, made });
    this.texts.push(text);
    this.length += text.length;
    return this;
  }

  get text(): string {
    return this.texts.join('');
  }

  /** The place of a position in the original text. */
  placeOf(at: number): number {
    let low = 0;
    let high = this.parts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.parts[middle]!.at <= at) low = middle;
      else high = middle - 1;
    }
    const part = this.parts[low];
    if (!part) return 0;
    return part.made ? part.from : part.from + at - part.at;
  }
}

/** The text of a file that was changed before it was read, and its places. */
export class Changed {
  private readonly lines: number[] = [0];

  /** @param steps the last change first */
  constructor(
    original: string,
    readonly text: string,
    private readonly steps: readonly Rewrite[],
  ) {
    for (let i = 0; i < original.length; i++) if (original.charCodeAt(i) === 10) this.lines.push(i + 1);
  }

  /** Line and column in the original file, both from 1. */
  place(at: number): { line: number; col: number } {
    const pos = this.steps.reduce((p, s) => s.placeOf(p), at);
    let low = 0;
    let high = this.lines.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.lines[middle]! <= pos) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, col: pos - this.lines[low]! + 1 };
  }
}
