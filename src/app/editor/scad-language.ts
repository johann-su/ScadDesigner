// OpenSCAD syntax for CodeMirror: a small stream tokenizer (keywords, builtin modules and functions, $-variables, numbers, strings, comments) and the highlight style, drawn from the app's colour tokens so it follows the theme.

import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const KEYWORDS = new Set(["module", "function", "if", "else", "for", "let", "each", "include", "use", "intersection_for", "assert", "echo"]);
const ATOMS = new Set(["true", "false", "undef", "PI"]);
const BUILTINS = new Set([
  "cube", "sphere", "cylinder", "polyhedron", "square", "circle", "polygon", "text", "import", "surface",
  "translate", "rotate", "scale", "mirror", "multmatrix", "resize", "color", "offset", "hull", "minkowski",
  "union", "difference", "intersection", "linear_extrude", "rotate_extrude", "projection", "render", "children", "roof",
  "abs", "sign", "sin", "cos", "tan", "acos", "asin", "atan", "atan2", "floor", "round", "ceil", "ln", "log", "pow", "sqrt",
  "exp", "min", "max", "norm", "cross", "len", "concat", "lookup", "str", "chr", "ord", "search", "rands", "version", "is_undef",
  "is_num", "is_bool", "is_string", "is_list", "is_function", "parent_module",
]);

interface TokState {
  inComment: boolean;
}

export const scadLanguage = StreamLanguage.define<TokState>({
  name: "openscad",
  startState: () => ({ inComment: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.skipTo("*/")) {
        stream.match("*/");
        state.inComment = false;
      } else stream.skipToEnd();
      return "comment";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("//")) {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.match("/*")) {
      state.inComment = true;
      return "comment";
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
    if (stream.match(/^<[^>\s]+\.scad>/)) return "string";
    if (stream.match(/^(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/)) return "number";
    if (stream.match(/^\$[A-Za-z_]\w*/)) return "special";
    const word = stream.match(/^[A-Za-z_]\w*/) as RegExpMatchArray | null;
    if (word) {
      const w = word[0];
      if (KEYWORDS.has(w)) return "keyword";
      if (ATOMS.has(w)) return "atom";
      if (BUILTINS.has(w)) return "builtin";
      return "variableName";
    }
    if (stream.match(/^[!#%*](?=\s*[A-Za-z_])/)) return "meta";
    stream.next();
    return "operator";
  },
  languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } } },
  tokenTable: { special: t.special(t.variableName), builtin: t.standard(t.variableName), meta: t.meta },
});

export const scadHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.comment, color: "var(--code-comment)", fontStyle: "italic" },
    { tag: t.string, color: "var(--code-string)" },
    { tag: t.number, color: "var(--code-number)" },
    { tag: t.keyword, color: "var(--code-keyword)", fontWeight: "600" },
    { tag: t.atom, color: "var(--code-number)" },
    { tag: t.standard(t.variableName), color: "var(--code-builtin)" },
    { tag: t.special(t.variableName), color: "var(--code-special)" },
    { tag: t.meta, color: "var(--code-special)", fontWeight: "700" },
    { tag: t.operator, color: "var(--code-operator)" },
  ]),
);
