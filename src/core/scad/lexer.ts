// Tokenizer for OpenSCAD source. It only has to be good enough for the statement-level parser in parse.ts: identifiers, numbers, strings, punctuation and the `<path>` after include/use, each with its source offsets. Comments and whitespace are skipped. It never throws — unknown characters become single-character punctuation and an unterminated string or comment runs to the end of the file — because the editor feeds it half-typed code on every keystroke.

export type TokenType = "ident" | "number" | "string" | "punct" | "path" | "eof";

export interface Token {
  type: TokenType;
  value: string;
  start: number;
  end: number;
}

export interface LexError {
  message: string;
  start: number;
}

const TWO_CHAR = new Set(["==", "!=", "<=", ">=", "&&", "||", "<<", ">>"]);
const IDENT_START = /[\p{L}_$]/u;
const IDENT_PART = /[\p{L}\p{N}_$]/u;

export function lex(src: string): { tokens: Token[]; errors: LexError[] } {
  const tokens: Token[] = [];
  const errors: LexError[] = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close < 0) {
        errors.push({ message: "unterminated comment", start: i });
        i = n;
      } else {
        i = close + 2;
      }
      continue;
    }
    const start = i;
    if (c === '"') {
      i++;
      while (i < n && src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
      if (i >= n) errors.push({ message: "unterminated string", start });
      i = Math.min(i + 1, n);
      tokens.push({ type: "string", value: src.slice(start, i), start, end: i });
      continue;
    }
    if (isDigit(c) || (c === "." && isDigit(src[i + 1]))) {
      if (c === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        i += 2;
        while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
      } else {
        while (i < n && isDigit(src[i])) i++;
        if (src[i] === "." && isDigit(src[i + 1] ?? "")) {
          i++;
          while (i < n && isDigit(src[i])) i++;
        } else if (src[i] === "." && !IDENT_START.test(src[i + 1] ?? "")) {
          i++; // "1." is a number; "a.x" member access is not ours to split
        }
        if (src[i] === "e" || src[i] === "E") {
          const sign = src[i + 1] === "+" || src[i + 1] === "-" ? 1 : 0;
          if (isDigit(src[i + 1 + sign] ?? "")) {
            i += 1 + sign;
            while (i < n && isDigit(src[i])) i++;
          }
        }
      }
      tokens.push({ type: "number", value: src.slice(start, i), start, end: i });
      continue;
    }
    if (IDENT_START.test(c)) {
      i++;
      while (i < n && IDENT_PART.test(src[i])) i++;
      const value = src.slice(start, i);
      tokens.push({ type: "ident", value, start, end: i });
      // include <path> / use <path>: the path is not an expression, it may contain any character but '>'.
      if (value === "include" || value === "use") {
        let j = i;
        while (j < n && (src[j] === " " || src[j] === "\t")) j++;
        if (src[j] === "<") {
          const close = src.indexOf(">", j + 1);
          const stop = close < 0 ? n : close + 1;
          const line = src.indexOf("\n", j);
          if (close >= 0 && (line < 0 || close < line)) {
            tokens.push({ type: "path", value: src.slice(j + 1, close), start: j, end: stop });
            i = stop;
          }
        }
      }
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR.has(two)) {
      tokens.push({ type: "punct", value: two, start, end: i + 2 });
      i += 2;
      continue;
    }
    tokens.push({ type: "punct", value: c, start, end: i + 1 });
    i++;
  }
  tokens.push({ type: "eof", value: "", start: n, end: n });
  return { tokens, errors };
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** Offsets of the first character of every line, for offset → line lookups. */
export function lineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
  return starts;
}

/** 1-based line of an offset, given lineStarts(src). */
export function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
