import { registerHooks } from "node:module";

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/src/officer-workspace/kpis.ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: `export * from ${JSON.stringify(`${url}?original`)};
          export function calculateKpis() { throw new Error("synthetic calculator failure"); }`,
      };
    }
    return nextLoad(url, context);
  },
});
