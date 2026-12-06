import { drillScenario, runDrillScenario } from "./drill-scenarios.ts";
import { initializeTelemetry, flushTelemetry, shutdownTelemetry, signal } from "./telemetry.ts";

if (process.env.DEPLOYMENT_ENVIRONMENT !== "test" || process.env.MONITORING_DRILL !== "true") {
  throw new Error("The controlled monitoring drill is permitted only in test");
}
const scenario = drillScenario(process.env.MONITORING_DRILL_SCENARIO);
await initializeTelemetry();
const result = await runDrillScenario(scenario);
signal("monitoring.drill", { "monitoring.drill.scenario": scenario, "drill.signals": result.signals });
await flushTelemetry();
console.log(JSON.stringify({ event: "monitoring.drill.completed", scenario, signals: result.signals, abandoned: result.abandoned, businessEndpointsCalled: false }));
if (result.abandoned) {
  // Simulates a killed replica: the in-flight agent.run is never ended or exported.
  process.exit(0);
}
await result.close();
await shutdownTelemetry();
