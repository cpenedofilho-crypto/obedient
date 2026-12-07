import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { CrewRuntime } from "./crew-runner.js";

// Explicit opt-in. No inherited environment beyond the allowlist.
export function pythonCrewRuntime(python: string, env: NodeJS.ProcessEnv): CrewRuntime {
  if (env.OBEDIENT_FINANCE_CREW_SIMULATION !== "1") throw new Error("CREW_DISABLED");
  const childEnv: NodeJS.ProcessEnv = {};
  for (const key of ["PATH","SYSTEMROOT","OPENAI_API_KEY","OPENAI_MODEL_NAME"]) {
    if (env[key]) childEnv[key] = env[key];
  }
  childEnv.CREWAI_DISABLE_TELEMETRY = "true";
  childEnv.OTEL_SDK_DISABLED = "true";
  return scenario => new Promise((resolve,reject) => {
    const child = spawn(python,[fileURLToPath(new URL("../crew_runtime/main.py",import.meta.url))],{env:childEnv,stdio:["pipe","pipe","ignore"],shell:false});
    let output = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("CREW_TIMEOUT")); },30000);
    child.on("error",() => { clearTimeout(timer); reject(new Error("CREW_UNAVAILABLE")); });
    child.stdin.on("error",() => { child.kill(); clearTimeout(timer); reject(new Error("CREW_INPUT_FAILED")); });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data",(chunk:string) => {
      output += chunk;
      if (output.length > 4096) { child.kill("SIGKILL"); clearTimeout(timer); reject(new Error("CREW_OUTPUT_LIMIT")); }
    });
    child.on("close",code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error("CREW_FAILED"));
      try { resolve(JSON.parse(output)); } catch { reject(new Error("CREW_INVALID_JSON")); }
    });
    child.stdin.end(JSON.stringify(scenario));
  });
}
