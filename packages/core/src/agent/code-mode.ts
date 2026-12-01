import type { ToolDefinition } from "@vellum/provider";
import { type Expression, type MemberExpression, parse } from "acorn";

export type ToolMode = "traditional" | "code";

const cellTool: ToolDefinition = {
  name: "code_mode",
  description:
    "Experimental tool calling in a restricted JavaScript subset. Return names to discover nested tools, or return schemas.read_file for its contract. " +
    "Example: const r = await tools.read_file({path: 'README.md'}); return r.content; " +
    "Compose sequential calls with const bindings, object and array literals, and own JSON fields. Use tools['name'] for punctuation. Finish with return. " +
    "Each call uses normal permissions. Earlier successful actions persist if a later step fails.",
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", description: "A straight-line cell ending in return." } },
    required: ["code"],
    additionalProperties: false,
  },
};

// These tools change session state, need user interaction, or finish a turn.
const directOnly = new Set([
  "attempt_completion",
  "switch_workspace",
  "delegate_agent",
  "ask_followup_question",
]);

export function codeModeSurface(available: ToolDefinition[]) {
  const direct = available.filter((tool) => directOnly.has(tool.name));
  const nested = new Map(
    available
      .filter((tool) => !directOnly.has(tool.name) && tool.name !== cellTool.name)
      .map((tool) => [tool.name, tool])
  );
  return { tools: nested.size ? [...direct, cellTool] : direct, nested };
}

type Bindings = Map<string, unknown>;
type Value = (bindings: Bindings) => unknown;

function invalid(reason: string): never {
  throw new Error(reason);
}

function propertyName(node: MemberExpression["property"], computed: boolean): string {
  let name: string;
  if (!computed && node.type === "Identifier") name = node.name;
  else if (
    node.type === "Literal" &&
    (typeof node.value === "string" || typeof node.value === "number")
  )
    name = String(node.value);
  else return invalid("Use a literal property name or array index.");
  if (["__proto__", "constructor", "prototype"].includes(name)) invalid("Unavailable property.");
  return name;
}

// Compile the entire cell before invoking any tool. Only data constructors and
// own JSON field reads have evaluators. No JavaScript is evaluated by the host.
function compileValue(node: Expression, known: Set<string>, depth = 0): Value {
  if (depth > 64) invalid("Use at most 64 nested data expressions.");
  switch (node.type) {
    case "Literal": {
      const value = node.value;
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value))
      )
        return () => value;
      break;
    }
    case "TemplateLiteral": {
      const parts = node.expressions.map((expr) => compileValue(expr, known, depth + 1));
      return (bindings) =>
        node.quasis
          .map((literal, i) => {
            const part = parts[i];
            const value = part ? part(bindings) : "";
            if (typeof value === "object" && value !== null) invalid("Interpolate a scalar field.");
            return (literal.value.cooked ?? literal.value.raw) + String(value);
          })
          .join("");
    }
    case "BinaryExpression": {
      if (node.operator !== "+" || node.left.type === "PrivateIdentifier") break;
      const left = compileValue(node.left, known, depth + 1);
      const right = compileValue(node.right, known, depth + 1);
      return (bindings) => {
        const a = left(bindings);
        const b = right(bindings);
        if (typeof a === "number" && typeof b === "number") return a + b;
        if (
          (typeof a === "string" || typeof a === "number") &&
          (typeof b === "string" || typeof b === "number")
        )
          return String(a) + String(b);
        return invalid("Use strings or numbers for addition.");
      };
    }
    case "UnaryExpression":
      if (
        node.operator === "-" &&
        node.argument.type === "Literal" &&
        typeof node.argument.value === "number" &&
        Number.isFinite(node.argument.value)
      ) {
        const value = -node.argument.value;
        return () => value;
      }
      break;
    case "Identifier":
      if (!known.has(node.name)) invalid(`Unknown cell binding: ${node.name}`);
      return (bindings) => bindings.get(node.name);
    case "MemberExpression": {
      if (node.optional || node.object.type === "Super") break;
      const parent = compileValue(node.object, known, depth + 1);
      const key = propertyName(node.property, node.computed);
      return (bindings) => {
        const obj = parent(bindings);
        if (obj === null || typeof obj !== "object" || !Object.hasOwn(obj, key))
          invalid(`Missing result field: ${key}`);
        return (obj as Record<string, unknown>)[key];
      };
    }
    case "ArrayExpression": {
      const values = node.elements.map((el) =>
        el && el.type !== "SpreadElement"
          ? compileValue(el, known, depth + 1)
          : invalid("Use explicit array items.")
      );
      return (bindings) => values.map((value) => value(bindings));
    }
    case "ObjectExpression": {
      const pairs = node.properties.map((prop) => {
        if (prop.type !== "Property" || prop.kind !== "init" || prop.method || prop.computed)
          return invalid("Use plain object properties.");
        return [propertyName(prop.key, false), compileValue(prop.value, known, depth + 1)] as const;
      });
      return (bindings) => Object.fromEntries(pairs.map(([key, value]) => [key, value(bindings)]));
    }
  }
  return invalid(`Unsupported cell expression: ${node.type}`);
}

function compileCell(code: string, tools: Map<string, ToolDefinition>) {
  if (code.length > 32_768) invalid("Split cells larger than 32 KiB into smaller calls.");
  const { body } = parse(code, {
    ecmaVersion: 2022,
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
  });
  const tail = body.pop();
  if (tail?.type !== "ReturnStatement" || !tail.argument)
    return invalid("End the cell with return <value>.");
  if (body.length > 32) invalid("Use up to 32 tool calls per cell and continue in the next cell.");
  const known = new Set(["names", "schemas"]);
  const steps = body.map((stmt) => {
    if (
      stmt.type !== "VariableDeclaration" ||
      stmt.kind !== "const" ||
      stmt.declarations.length !== 1
    )
      return invalid("Use const name = await tools.toolName({ ... }); before return.");
    const decl = stmt.declarations[0];
    if (
      decl?.id.type !== "Identifier" ||
      known.has(decl.id.name) ||
      decl.id.name === "tools" ||
      decl.init?.type !== "AwaitExpression"
    )
      return invalid("Each step needs a new const binding and an awaited tool call.");
    const call = decl.init.argument;
    if (
      call.type !== "CallExpression" ||
      call.optional ||
      call.callee.type !== "MemberExpression" ||
      call.callee.optional ||
      call.callee.object.type !== "Identifier" ||
      call.callee.object.name !== "tools" ||
      call.arguments.length !== 1 ||
      call.arguments[0]?.type !== "ObjectExpression"
    )
      return invalid("Expected await tools.toolName({ ... }).");
    const tool = propertyName(call.callee.property, call.callee.computed);
    if (!tools.has(tool)) invalid(`Unavailable nested tool: ${tool}`);
    const input = compileValue(call.arguments[0], known);
    known.add(decl.id.name);
    return { binding: decl.id.name, tool, input };
  });
  return { steps, output: compileValue(tail.argument, known) };
}

// Bound expansion when many references point to the same large result. A
// replacer stops JSON.stringify before it allocates the full expanded string.
function boundedJson(value: unknown): string {
  let units = 0;
  return JSON.stringify(value ?? null, (key, item: unknown) => {
    units += key.length + (typeof item === "string" ? item.length : 1) + 1;
    if (units > 1_048_576)
      invalid("Cell value exceeds 1 MiB. Select fewer fields or page the tool output.");
    return item;
  });
}

interface NestedResult {
  result: string;
  isError: boolean;
  permissionBlocked: boolean;
  textOutput?: boolean;
}

export async function runCodeCell(
  code: unknown,
  tools: Map<string, ToolDefinition>,
  dispatch: (name: string, input: Record<string, unknown>, index: number) => Promise<NestedResult>
): Promise<NestedResult> {
  const completed: string[] = [];
  let permissionBlocked = false;
  try {
    if (typeof code !== "string") return invalid("code must be a string.");
    const { steps, output } = compileCell(code, tools);
    const bindings: Bindings = new Map();
    bindings.set("names", [...tools.keys()]);
    bindings.set("schemas", Object.fromEntries(tools));
    let retainedChars = 0;
    for (const [index, step] of steps.entries()) {
      const input = JSON.parse(boundedJson(step.input(bindings))) as Record<string, unknown>;
      const result = await dispatch(step.tool, input, index);
      permissionBlocked = result.permissionBlocked;
      if (result.isError) invalid(`${step.tool}: ${result.result}`);
      completed.push(step.tool);
      retainedChars += result.result.length;
      if (retainedChars > 4_194_304)
        invalid("Cell results exceed 4 MiB. Page tool reads across cells.");
      let value: unknown = result.result;
      if (!result.textOutput) {
        try {
          value = JSON.parse(result.result);
        } catch {
          /* Plain text tool output. */
        }
      }
      bindings.set(step.binding, value);
    }
    const value = output(bindings);
    const serialized = boundedJson(value);
    return {
      result: typeof value === "string" ? value : serialized,
      isError: false,
      permissionBlocked,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const receipt = completed.length ? ` Completed in order: ${completed.join(", ")}.` : "";
    return { result: reason + receipt, isError: true, permissionBlocked };
  }
}
