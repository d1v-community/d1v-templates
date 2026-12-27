import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

function run(args) {
  const result = spawnSync("pnpm", args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const flutter = spawnSync("flutter", ["--version"], { stdio: "ignore" });
if (flutter.status === 0) {
  run(["run", "build"]);
} else if (existsSync("public/app/index.html") && existsSync("public/app/main.dart.js")) {
  console.log("Flutter SDK unavailable; using prebuilt public/app assets.");
  run(["run", "build:remix"]);
} else {
  console.error("Flutter SDK is required to build the /app web client. Install Flutter, or provide a prebuilt public/app with index.html and main.dart.js.");
  process.exit(1);
}
run(["exec", "node", "scripts/build-cloudflare.mjs"]);
