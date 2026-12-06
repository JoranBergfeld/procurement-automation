declare module "saxon-js" {
  const SaxonJS: {
    transform(options: { stylesheetInternal: unknown; sourceText: string; destination: "serialized" }, mode: "sync"): { principalResult: string };
    XPath: {
      evaluate(expression: string, context: unknown, options?: { params?: Record<string, unknown>; resultForm?: "array" }): unknown;
    };
  };
  export default SaxonJS;
}
