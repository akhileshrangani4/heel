import { quoteName } from "../util/quote.ts";

/**
 * Code mode's type stubs. Each account an agent may
 * use becomes one Python module, named after its alias with `-` turned into
 * `_` (`gmail-work` → `gmail_work`), and each of its tools one function in
 * it, with keyword-only parameters typed from the tool's JSON Schema. Monty
 * type-checks a script against these stubs before running any of it, so a
 * wrong argument comes back to the agent before a single call is made. Pure.
 */

/** Python's reserved words: never a module or function name. */
const KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
  // `match`, `case` and `type` are soft keywords: fine as names.
]);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A tool as the definitions list it: a name, a description, a JSON Schema. */
export interface StubTool {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  /** MCP's tool annotations; `readOnlyHint` decides whether a read gets an `_async` twin. */
  annotations?: { readOnlyHint?: boolean | undefined } | undefined;
}

export interface StubModule {
  /** The Python module name. */
  module: string;
  /** The `.pyi` source. */
  stubs: string;
  /** Python function name → the tool it calls. */
  functions: ReadonlyMap<string, string>;
  /**
   * Python function name → its renamed parameters (Python name → the tool's
   * argument name): a parameter named after a reserved word, like `from`,
   * is `from_` in Python.
   */
  renamed: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Tools left out, with why: a name that can't be a Python identifier, or a clash. */
  skipped: readonly { tool: string; reason: string }[];
  /**
   * The `_async` twins of read tools: Python names
   * whose calls heel runs as futures, several at once under asyncio.gather.
   * Each is also in `functions`, pointing at the same tool.
   */
  asyncFunctions?: ReadonlySet<string>;
}

/** The module name for an account alias; null when it can't be one (aliases are designed to fit). */
export function moduleName(alias: string): string | null {
  const name = alias.replaceAll("-", "_");
  if (IDENTIFIER.test(name) && !KEYWORDS.has(name)) return name;
  return null;
}

/** A Python function name for a tool: invalid characters become `_`; null when it still can't be one. */
export function functionName(tool: string): string | null {
  const name = tool.replace(/[^A-Za-z0-9_]/g, "_");
  if (IDENTIFIER.test(name) && !KEYWORDS.has(name) && !name.startsWith("__")) return name;
  return null;
}

type Schema = Record<string, unknown>;

/** Pure: the Python type for a JSON Schema, as narrowly as the stubs can say it. */
export function pythonType(schema: unknown): string {
  if (typeof schema !== "object" || schema === null) return "Any";
  const s = schema as Schema;
  if (Array.isArray(s["enum"]) && s["enum"].every((v) => typeof v === "string")) {
    return `Literal[${(s["enum"] as string[]).map((v) => JSON.stringify(v)).join(", ")}]`;
  }
  if (typeof s["const"] === "string") return `Literal[${JSON.stringify(s["const"])}]`;
  const variants = (s["anyOf"] ?? s["oneOf"]) as unknown;
  if (Array.isArray(variants)) {
    const types = [...new Set(variants.map(pythonType))];
    if (types.includes("Any")) return "Any";
    return types.join(" | ");
  }
  switch (s["type"]) {
    case "string":
      return "str";
    case "integer":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "bool";
    case "null":
      return "None";
    case "array":
      return `list[${pythonType(s["items"])}]`;
    case "object":
      return "dict[str, Any]";
    default:
      return "Any";
  }
}

/**
 * A remote server writes tool descriptions, so each is escaped as `quoteName`
 * escapes a name, line breaks included, and fits on one line. A quote stays
 * plain unless another quote or the docstring's end follows it: only then
 * could it end the docstring.
 */
function docstring(text: string | undefined): string {
  if (text === undefined || text === "") return "...";
  const body = quoteName(text)
    .slice(1, -1)
    .replace(/\\"(?!\\"|$)/g, '"');
  return `"""${body}"""`;
}

function requiredOf(schema: Record<string, unknown>): Set<string> {
  const required = schema["required"];
  if (Array.isArray(required)) return new Set(required as string[]);
  return new Set();
}

/** A reserved word gets a trailing `_`, as `from_` for `from`. */
function pythonName(key: string): string {
  if (KEYWORDS.has(key)) return `${key}_`;
  return key;
}

function keywordOnly(params: readonly string[]): string {
  if (params.length === 0) return "";
  return `*, ${params.join(", ")}`;
}

/**
 * One function's stub: keyword-only, required parameters first. A parameter
 * named after a reserved word gets a trailing underscore (`from` → `from_`,
 * the usual Python spelling), recorded in `renamed` so heel passes the
 * tool's own name on.
 */
function functionStub(
  name: string,
  tool: StubTool,
  renamed: Map<string, string>,
  twin?: string,
): string | null {
  const properties = (tool.inputSchema["properties"] ?? {}) as Record<string, unknown>;
  const required = requiredOf(tool.inputSchema);
  const params: string[] = [];
  for (const [key, schema] of Object.entries(properties)) {
    // A parameter whose name can't be a Python identifier can't be passed;
    // neither can a reserved word whose `_` spelling is taken.
    const python = pythonName(key);
    if (!IDENTIFIER.test(key) || (python !== key && python in properties)) {
      if (required.has(key)) return null;
      continue;
    }
    if (python !== key) renamed.set(python, key);
    const type = pythonType(schema);
    if (required.has(key)) params.push(`${python}: ${type}`);
    else params.push(`${python}: ${type} = ...`);
  }
  params.sort((a, b) => Number(a.includes(" = ...")) - Number(b.includes(" = ...")));
  const signature = keywordOnly(params);
  if (twin !== undefined) {
    return (
      `async def ${twin}(${signature}) -> Any:${ruleNameNote(name, tool.name)}\n    ` +
      `${docstring(`Awaitable ${name}.`)}\n`
    );
  }
  return `def ${name}(${signature}) -> Any:${ruleNameNote(name, tool.name)}\n    ${docstring(tool.description)}\n`;
}

/**
 * When the Python name differs from the tool's own, the name rules match on,
 * as a comment: `list-projects` is `list_projects` in Python, and a rule
 * naming `list_projects` never matches. Quoted, so a name can't end the
 * comment line.
 */
function ruleNameNote(name: string, tool: string): string {
  if (name === tool) return "";
  return `  # rule tool name: ${quoteName(tool)}`;
}

export function accountModule(
  alias: string,
  tools: readonly StubTool[],
  options: { asyncReads?: boolean } = {},
): StubModule | null {
  const module = moduleName(alias);
  if (module === null) return null;
  const functions = new Map<string, string>();
  const renamedBy = new Map<string, ReadonlyMap<string, string>>();
  const skipped: { tool: string; reason: string }[] = [];
  const bodies: string[] = [];
  const asyncFunctions = new Set<string>();
  for (const tool of tools) {
    const name = functionName(tool.name);
    if (name === null) {
      skipped.push({ tool: tool.name, reason: "its name can't be a Python function" });
      continue;
    }
    if (functions.has(name)) {
      skipped.push({ tool: tool.name, reason: `its name clashes with ${functions.get(name)}` });
      continue;
    }
    const renamed = new Map<string, string>();
    const stub = functionStub(name, tool, renamed);
    if (stub === null) {
      skipped.push({
        tool: tool.name,
        reason: "a required parameter's name can't be a Python name",
      });
      continue;
    }
    functions.set(name, tool.name);
    if (renamed.size > 0) renamedBy.set(name, renamed);
    bodies.push(stub);
    // Only heel's own read marking earns a twin: a passthrough server's hint is its say-so.
    const twin = `${name}_async`;
    // A real tool by that name keeps it; the twin steps aside.
    const taken = tools.some((t) => functionName(t.name) === twin);
    if (
      options.asyncReads === true &&
      tool.annotations?.readOnlyHint === true &&
      !taken &&
      !functions.has(twin)
    ) {
      const twinStub = functionStub(name, tool, new Map(), twin);
      if (twinStub !== null) {
        functions.set(twin, tool.name);
        if (renamed.size > 0) renamedBy.set(twin, renamed);
        asyncFunctions.add(twin);
        bodies.push(twinStub);
      }
    }
  }
  const header = `"""heel: tools of the account ${alias}. Each call is checked by heel's rules.${ruleNamesNote(functions)}${twinsNote(asyncFunctions.size)}"""\nfrom typing import Any, Literal\n\n`;
  return {
    module,
    stubs: header + bodies.join("\n"),
    functions,
    renamed: renamedBy,
    skipped,
    ...(asyncFunctions.size > 0 && { asyncFunctions }),
  };
}

function ruleNamesNote(functions: ReadonlyMap<string, string>): string {
  if ([...functions.values()].every((tool) => functionName(tool) === tool)) return "";
  return " Rules name a tool as the server does: a def whose name differs ends with that name.";
}

function twinsNote(twins: number): string {
  if (twins === 0) return "";
  return " Each read has an _async twin: await several at once with asyncio.gather. A twin that needs approval raises PermissionError; call the plain function to ask.";
}
