// Minimal JSON-schema subset validator for agent output. It covers the keywords agent output schemas may use; any
// other keyword is rejected so a schema can never silently loosen validation.
import type { JsonSchema } from "./runtime.ts";

const supported = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const", "minimum", "maximum",
  "minLength", "maxLength", "minItems", "maxItems", "pattern", "description",
]);

export function validateAgainstSchema(value: unknown, schema: JsonSchema, path = "$"): string[] {
  const unsupported = Object.keys(schema).filter((key) => !supported.has(key));
  if (unsupported.length) return [`${path}: schema uses unsupported keyword(s) ${unsupported.join(", ")}`];
  const problems: string[] = [];
  const type = schema.type as string | undefined;
  if (type && !matchesType(value, type)) return [`${path}: expected ${type}`];
  if (schema.enum && !(schema.enum as unknown[]).some((option) => Object.is(option, value))) problems.push(`${path}: not an allowed value`);
  if ("const" in schema && !Object.is(schema.const, value)) problems.push(`${path}: must equal ${JSON.stringify(schema.const)}`);
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) problems.push(`${path}: below minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) problems.push(`${path}: above maximum ${schema.maximum}`);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) problems.push(`${path}: shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) problems.push(`${path}: longer than ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) problems.push(`${path}: does not match pattern`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) problems.push(`${path}: fewer than ${schema.minItems} items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) problems.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, index) => problems.push(...validateAgainstSchema(item, schema.items as JsonSchema, `${path}[${index}]`)));
  }
  if (type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const key of (schema.required ?? []) as string[]) if (!(key in record)) problems.push(`${path}.${key}: required`);
    for (const [key, child] of Object.entries(record)) {
      if (properties[key]) problems.push(...validateAgainstSchema(child, properties[key], `${path}.${key}`));
      else if (schema.additionalProperties !== true) problems.push(`${path}.${key}: additional property not allowed`);
    }
  }
  return problems;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return false;
  }
}
