import { spawn } from "node:child_process";
const root = "C:\\Users\\88\\Desktop\\web\\源码镜像\\apps\\web";
const bin = join(root, "node_modules/next/dist/bin/next");
console.log("Starting next dev -p 3000 in", root);
const proc = spawn(process.execPath, [bin, "-dev", "-p", "3000"], {
  cwd: root,
  stdio: "inherit",
  env: {
    PORT: "3000",
    NAVHUB_STORAGE_BASE_URL: "http://127.0.0.1:8787",
    NAVHUB_SITE_URL: "http://localhost:3000",
  },
});
proc.on("exit", (code) => {
  console.log(`next dev exited code ${code}`);
  if (code !== 0) process.exit(1);
});