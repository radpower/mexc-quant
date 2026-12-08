import { loadConfig } from "../config.ts";
import { MultiProfileRunner } from "../paper/multiRunner.ts";
import { PaperRunner } from "../paper/runner.ts";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const once = args.includes("--once");
  const envArgIdx = args.indexOf("--env");
  const envPath = envArgIdx >= 0 && args[envArgIdx + 1] ? args[envArgIdx + 1]! : ".env";
  const profilesArgIdx = args.indexOf("--profiles");
  const profilesPath =
    profilesArgIdx >= 0 && args[profilesArgIdx + 1]
      ? args[profilesArgIdx + 1]!
      : process.env.PROFILES_PATH || "";

  const cfg = loadConfig(envPath);
  if (profilesPath) {
    const runner = new MultiProfileRunner(cfg, profilesPath);
    await runner.start(once);
  } else {
    const runner = new PaperRunner(cfg);
    await runner.start(once);
  }
}

main().catch((err) => {
  console.error("Paper runner failed:", err);
  process.exit(1);
});
