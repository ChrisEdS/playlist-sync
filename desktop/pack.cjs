const { spawnSync } = require("child_process");
const path = require("path");

const root = path.join(__dirname, "..");
const env = { ...process.env, DESKTOP_BUILD: "1" };

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) process.exit(result.status || 1);
}

run("npx", ["next", "build"]);
run("node", [path.join("desktop", "prepare-standalone.cjs")]);

const extra = process.argv.slice(2);
run("npx", ["electron-builder", "--publish", "never", ...extra]);
