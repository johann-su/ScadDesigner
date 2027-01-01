// Statement-level parser for OpenSCAD. It finds what the rest of the app needs to tie geometry back to code — every module instantiation (a "call site") with its name, modifiers and source range, its lexical parent and children, the module and function definitions with their parameter lists, the variables assigned, and include/use directives — and skips expressions as balanced token runs instead of parsing them. Arguments, assignments and function bodies are never interpreted.
//
// It is error-tolerant: an unexpected token is recorded and the parser resynchronises at the next `;` or `}`, so a half-typed file still yields the call sites before and after the mistake. Callers that rewrite source (instrument.ts) must check `errors` and leave a file alone when it has any; OpenSCAD is the authority on whether code is valid.

import { lex, lineAt, lineStarts, type Comment, type Token } from "./lexer";

export interface CallSite {
  /** Index in the file's `calls`, in source order. */
  index: number;
  name: string;
  /** Debug modifiers in front of the call, e.g. "#" or "%". */
  modifiers: string;
  /** Offset of the first modifier, or of the name. */
  start: number;
  nameStart: number;
  nameEnd: number;
  /** Offset of `(` and just past the matching `)`. */
  argsStart: number;
  argsEnd: number;
  /** Just past the end of the whole statement, child statements included. */
  end: number;
  line: number;
  endLine: number;
  /** The call this one is a child of, lexically. */
  parent: CallSite | null;
  /** Calls in this call's child statement, lexically (not through module bodies). */
  children: CallSite[];
  /** Name of the module definition whose body contains this call, if any. */
  module: string | null;
}

export interface ModuleDef {
  name: string;
  start: number;
  end: number;
  nameStart: number;
  nameEnd: number;
  line: number;
  /** Offsets of `(` and just past `)` of its parameter list. */
  paramsStart: number;
  paramsEnd: number;
  /** Calls at the top of the body (no parent call). */
  calls: CallSite[];
}

export interface IncludeRef {
  kind: "include" | "use";
  path: string;
  start: number;
  end: number;
  line: number;
}

export interface ParseError {
  message: string;
  start: number;
  line: number;
}

export interface ParsedScad {
  calls: CallSite[];
  /** Calls at file level, outside any module definition and any other call. */
  topCalls: CallSite[];
  modules: ModuleDef[];
  functions: { name: string; start: number; end: number; nameStart: number; line: number; paramsStart: number; paramsEnd: number }[];
  /** `name = value;` statements, with the module whose body holds them (null at file level or in a call's children). */
  assignments: Assignment[];
  includes: IncludeRef[];
  /** Every comment, in source order (the notes in the code are read from these). */
  comments: Comment[];
  errors: ParseError[];
}

export interface Assignment {
  name: string;
  start: number;
  nameStart: number;
  /** Just past the `;`. */
  end: number;
  /** Offset of the value, just past the `=`. */
  valueStart: number;
  line: number;
  module: string | null;
  /** Inside a call's children ({ x = 1; cube(x); }), not at the level of the file or a module body. */
  inCall: boolean;
}

const MODIFIERS = new Set(["!", "#", "%", "*"]);
const OPENERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

class Parser {
  private pos = 0;
  readonly calls: CallSite[] = [];
  readonly topCalls: CallSite[] = [];
  readonly modules: ModuleDef[] = [];
  readonly functions: ParsedScad["functions"] = [];
  readonly assignments: Assignment[] = [];
  readonly includes: IncludeRef[] = [];
  readonly errors: ParseError[] = [];
  private readonly starts: number[];

  constructor(
    src: string,
    private readonly tokens: Token[],
  ) {
    this.starts = lineStarts(src);
  }

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.pos + ahead, this.tokens.length - 1)];
  }

  private next(): Token {
    const t = this.peek();
    if (t.type !== "eof") this.pos++;
    return t;
  }

  private is(t: Token, value: string): boolean {
    return t.type === "punct" && t.value === value;
  }

  private line(offset: number): number {
    return lineAt(this.starts, offset);
  }

  private error(message: string, at: Token): void {
    this.errors.push({ message, start: at.start, line: this.line(at.start) });
  }

  /** Skip to just past the next `;` at nesting depth 0, or stop before an unmatched `}`. */
  private recover(): void {
    let depth = 0;
    while (this.peek().type !== "eof") {
      const t = this.peek();
      if (t.type === "punct") {
        if (OPENERS[t.value]) depth++;
        else if (CLOSERS.has(t.value)) {
          if (depth === 0) return;
          depth--;
        } else if (t.value === ";" && depth === 0) {
          this.next();
          return;
        }
      }
      this.next();
    }
  }

  /** Consume a balanced group starting at the current opener; returns the offset just past its closer. */
  private skipGroup(): number {
    const open = this.next();
    const stack = [OPENERS[open.value]];
    while (stack.length > 0) {
      const t = this.next();
      if (t.type === "eof") {
        this.error(`missing "${stack[stack.length - 1]}"`, open);
        return t.start;
      }
      if (t.type !== "punct") continue;
      // Directly inside an argument list, `;` or `{` can only mean the `)` was forgotten (the C-style for of list comprehensions puts its `;` deeper, inside `[`). Stop there so the next statements still parse.
      if (stack.length === 1 && open.value === "(" && (t.value === ";" || t.value === "{")) {
        this.error('missing ")"', open);
        this.pos--;
        return t.start;
      }
      if (OPENERS[t.value]) stack.push(OPENERS[t.value]);
      else if (CLOSERS.has(t.value)) {
        if (t.value !== stack[stack.length - 1]) {
          this.error(`unexpected "${t.value}"`, t);
          // Leave the stray closer for the enclosing statement list to handle.
          this.pos--;
          return t.start;
        }
        stack.pop();
        if (stack.length === 0) return t.end;
      }
    }
    return this.peek().start;
  }

  /** Skip an expression up to and including the terminating `;`. */
  private skipExpressionStatement(): number {
    while (this.peek().type !== "eof") {
      const t = this.peek();
      if (t.type === "punct") {
        if (OPENERS[t.value]) {
          this.skipGroup();
          continue;
        }
        if (t.value === ";") return this.next().end;
        if (CLOSERS.has(t.value)) {
          this.error('missing ";"', t);
          return t.start;
        }
      }
      this.next();
    }
    this.error('missing ";"', this.peek());
    return this.peek().start;
  }

  parseFile(): void {
    while (this.peek().type !== "eof") {
      if (this.is(this.peek(), "}")) {
        this.error('unexpected "}"', this.next());
        continue;
      }
      this.statement(null, null);
    }
  }

  /** Parse one statement; returns the offset just past it. */
  private statement(parent: CallSite | null, module: ModuleDef | null): number {
    const t = this.peek();
    if (this.is(t, ";")) return this.next().end;
    if (this.is(t, "{")) {
      this.next();
      while (this.peek().type !== "eof" && !this.is(this.peek(), "}")) {
        this.statement(parent, module);
      }
      const close = this.peek();
      if (this.is(close, "}")) return this.next().end;
      this.error('missing "}"', t);
      return close.start;
    }
    if (t.type === "ident") {
      const after = this.peek(1);
      if (t.value === "module" && after.type === "ident") return this.moduleDef();
      if (t.value === "function" && after.type === "ident") return this.functionDef();
      if ((t.value === "include" || t.value === "use") && after.type === "path") {
        this.next();
        this.next();
        this.includes.push({ kind: t.value, path: after.value, start: t.start, end: after.end, line: this.line(t.start) });
        return after.end;
      }
      if (this.is(after, "=")) {
        this.next();
        const eq = this.next();
        const end = this.skipExpressionStatement();
        this.assignments.push({ name: t.value, start: t.start, nameStart: t.start, end, valueStart: eq.end, line: this.line(t.start), module: module?.name ?? null, inCall: parent !== null });
        return end;
      }
    }
    // Instantiation (or if/else), possibly behind debug modifiers.
    let modifiers = "";
    const first = this.peek();
    while (this.peek().type === "punct" && MODIFIERS.has(this.peek().value)) modifiers += this.next().value;
    const head = this.peek();
    if (head.type === "ident" && head.value === "if" && this.is(this.peek(1), "(")) {
      this.next();
      this.skipGroup();
      let end = this.statement(parent, module);
      if (this.peek().type === "ident" && this.peek().value === "else") {
        this.next();
        end = this.statement(parent, module);
      }
      return end;
    }
    if (head.type === "ident" && this.is(this.peek(1), "(")) {
      return this.instantiation(first, modifiers, parent, module);
    }
    this.error(head.type === "eof" ? "unexpected end of file" : `unexpected "${head.value}"`, head);
    if (head.type !== "eof" && !this.is(head, "}")) {
      this.next();
      this.recover();
    }
    return head.start;
  }

  private instantiation(first: Token, modifiers: string, parent: CallSite | null, module: ModuleDef | null): number {
    const name = this.next();
    const argsStart = this.peek().start;
    const argsEnd = this.skipGroup();
    const call: CallSite = {
      index: this.calls.length,
      name: name.value,
      modifiers,
      start: first.start,
      nameStart: name.start,
      nameEnd: name.end,
      argsStart,
      argsEnd,
      end: argsEnd,
      line: this.line(first.start),
      endLine: 0,
      parent,
      children: [],
      module: module?.name ?? null,
    };
    this.calls.push(call);
    if (parent) parent.children.push(call);
    else if (module) module.calls.push(call);
    else this.topCalls.push(call);
    call.end = this.statement(call, module);
    call.endLine = this.line(Math.max(call.start, call.end - 1));
    return call.end;
  }

  private moduleDef(): number {
    const kw = this.next();
    const name = this.next();
    const def: ModuleDef = {
      name: name.value,
      start: kw.start,
      end: name.end,
      nameStart: name.start,
      nameEnd: name.end,
      line: this.line(kw.start),
      paramsStart: name.end,
      paramsEnd: name.end,
      calls: [],
    };
    this.modules.push(def);
    if (!this.is(this.peek(), "(")) {
      this.error('expected "(" after module name', this.peek());
      this.recover();
      return this.peek().start;
    }
    def.paramsStart = this.peek().start;
    def.paramsEnd = this.skipGroup();
    def.end = this.statement(null, def);
    return def.end;
  }

  private functionDef(): number {
    const kw = this.next();
    const name = this.next();
    const paramsStart = this.peek().start;
    let paramsEnd = name.end;
    if (this.is(this.peek(), "(")) paramsEnd = this.skipGroup();
    const end = this.skipExpressionStatement();
    this.functions.push({ name: name.value, start: kw.start, end, nameStart: name.start, line: this.line(kw.start), paramsStart: paramsEnd > name.end ? paramsStart : name.end, paramsEnd });
    return end;
  }
}

export function parseScad(src: string): ParsedScad {
  const { tokens, errors: lexErrors, comments } = lex(src);
  const parser = new Parser(src, tokens);
  parser.parseFile();
  const starts = lineStarts(src);
  return {
    calls: parser.calls,
    topCalls: parser.topCalls,
    modules: parser.modules,
    functions: parser.functions,
    assignments: parser.assignments,
    includes: parser.includes,
    comments,
    errors: [...lexErrors.map((e) => ({ ...e, line: lineAt(starts, e.start) })), ...parser.errors],
  };
}

/** The innermost call site whose statement contains `offset`. */
export function callAt(parsed: ParsedScad, offset: number): CallSite | null {
  let best: CallSite | null = null;
  for (const call of parsed.calls) {
    if (call.start <= offset && offset < call.end) {
      if (!best || call.end - call.start <= best.end - best.start) best = call;
    }
  }
  return best;
}

/** The module definition containing `offset`, if any. */
export function moduleAt(parsed: ParsedScad, offset: number): ModuleDef | null {
  return parsed.modules.find((m) => m.start <= offset && offset < m.end) ?? null;
}
