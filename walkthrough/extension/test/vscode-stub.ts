/** Just enough of the vscode API for Highlighter, plus a model of Cursor's comment service. */

interface Thread {
  label?: string;
  body: string;
  author: string;
  line: number;
  disposed: boolean;
  controller: Controller;
  dispose(): void;
}

interface Controller {
  id: string;
  disposed: boolean;
}

type Listener<T> = (e: T) => void;

/** What the Cursor window shows. Only a controller the comment service still knows can render. */
export const cursor = {
  known: new Set<Controller>(),
  threads: [] as Thread[],
  controllersCreated: 0,
  windowListeners: [] as Listener<{ focused: boolean; active: boolean }>[],
  dimOtherLines: undefined as boolean | undefined,
  /** A built-in extension host starts: Cursor forgets every controller, whichever host owns it. */
  restartBuiltinHost(): void {
    this.known.clear();
  },
  panels(): string[] {
    return this.threads.filter((t) => !t.disposed && this.known.has(t.controller)).map((t) => t.label ?? '');
  },
  bodies(): string[] {
    return this.threads.filter((t) => !t.disposed && this.known.has(t.controller)).map((t) => t.body);
  },
  authors(): string[] {
    return this.threads.filter((t) => !t.disposed && this.known.has(t.controller)).map((t) => t.author);
  },
  lines(): number[] {
    return this.threads.filter((t) => !t.disposed && this.known.has(t.controller)).map((t) => t.line);
  },
  fireWindowState(focused: boolean): void {
    for (const l of this.windowListeners) l({ focused, active: true });
  },
  reset(): void {
    this.known.clear();
    this.threads = [];
    this.controllersCreated = 0;
    this.windowListeners = [];
    this.dimOtherLines = undefined;
    window.visibleTextEditors = [];
  },
};

export class Range {
  constructor(
    readonly startLine: number,
    readonly startCharacter: number,
    readonly endLine: number,
    readonly endCharacter: number,
  ) {}
}

export class Uri {
  private constructor(private readonly value: string) {}
  static parse(value: string): Uri {
    return new Uri(value);
  }
  toString(): string {
    return this.value;
  }
}

export class MarkdownString {
  isTrusted?: unknown;
  constructor(readonly value: string) {}
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export const CommentMode = { Preview: 1 };
export const CommentThreadCollapsibleState = { Collapsed: 0, Expanded: 1 };
export const OverviewRulerLane = { Full: 7 };

let nextDecoId = 0;
const noop = { dispose() {} };

export const window = {
  createTextEditorDecorationType: (opts?: Record<string, unknown>) => ({ id: ++nextDecoId, opts, dispose() {} }),
  visibleTextEditors: [] as unknown[],
  onDidChangeVisibleTextEditors: () => noop,
  onDidChangeWindowState(listener: Listener<{ focused: boolean; active: boolean }>) {
    cursor.windowListeners.push(listener);
    return noop;
  },
};

export const workspace = {
  getConfiguration: () => ({
    get: (key: string, fallback: unknown) => (key === 'dimOtherLines' && cursor.dimOtherLines !== undefined ? cursor.dimOtherLines : fallback),
  }),
};

export const comments = {
  createCommentController(id: string) {
    const controller: Controller = { id, disposed: false };
    cursor.known.add(controller);
    cursor.controllersCreated++;
    return {
      createCommentThread(_uri: Uri, range: Range, comments: { body: MarkdownString; author: { name: string } }[]) {
        const thread: Thread = {
          body: comments[0].body.value,
          author: comments[0].author.name,
          line: range.startLine,
          disposed: false,
          controller,
          dispose() {
            thread.disposed = true;
          },
        };
        cursor.threads.push(thread);
        return thread;
      },
      dispose() {
        controller.disposed = true;
        cursor.known.delete(controller);
      },
    };
  },
};
