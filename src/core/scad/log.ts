// Reading OpenSCAD's console output: errors, warnings and traces with their file and line, echo() output, and the "not a 3D object" family of messages that mean the render produced nothing to export.

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  message: string;
  file?: string;
  line?: number;
}

export interface ParsedLog {
  diagnostics: Diagnostic[];
  echo: string[];
}

const LOCATED = /^(ERROR|WARNING|DEPRECATED|TRACE):\s*(.*?)(?:,? in file "?([^",]+?)"?,\s*line (\d+))?\.?\s*$/;

/**
 * Parse the combined stdout/stderr of an OpenSCAD run. `fileFor` maps the path OpenSCAD prints (relative or absolute inside the engine's working directory) back to a project path, or returns undefined for library files.
 */
export function parseLog(log: string, fileFor: (printed: string) => string | undefined = (p) => p): ParsedLog {
  const diagnostics: Diagnostic[] = [];
  const echo: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("ECHO: ")) {
      echo.push(line.slice(6));
      continue;
    }
    const m = LOCATED.exec(line);
    if (m) {
      const [, level, message, printedFile, lineNo] = m;
      // "ERROR: Parser error: syntax error in file x.scad, line 4" — keep the useful part.
      const text = message.replace(/^Parser error:\s*/, "Parse error: ");
      const severity: Severity = level === "ERROR" ? "error" : level === "TRACE" ? "info" : "warning";
      const d: Diagnostic = { severity, message: level === "TRACE" ? `Trace: ${text}` : text };
      if (printedFile !== undefined) {
        const file = fileFor(printedFile);
        if (file !== undefined) d.file = file;
        d.line = Number(lineNo);
      }
      diagnostics.push(d);
      continue;
    }
    if (/^Current top level object is (empty|not a 3D object)/.test(line) || /^Can't parse file/.test(line)) {
      diagnostics.push({ severity: "error", message: line });
    }
  }
  return { diagnostics, echo };
}
