import { spawn } from "node:child_process";
import { join } from "node:path";
const root = "C:\\Users\\88\\Desktop\\web\\源码镜像\\apps\\web";
const bin = join(root, "node_modules/next/dist/bin/next");
console.log(`Starting next dev -p 3000 in ${root} at ${new Date().toISOString()}`);
const proc = spawn(process.execPath, [bin, "dev", "-p", "3000"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: "3000",
    NAVHUB_STORAGE_BASE_URL: "http://127.0.0.1:8787",
    NAVHUB_SITE_URL: "http://localhost:3000",
  },
});
proc.on("exit", (code) => {
  console.log(`[launcher] next dev exited code ${code} at ${new Date().toISOString()}`);
});
process.on("SIGTERM", () => { proc.kill("SIGTERM"); });
process.on("SIGINT", () => { proc.kill("SIGINT"); });
console.log(`spawned next dev pid=${proc.pid}`);