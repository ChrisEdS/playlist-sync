const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const standalone = path.join(root, ".next", "standalone");

if (!fs.existsSync(standalone)) {
  throw new Error("Run next build with DESKTOP_BUILD=1 first (.next/standalone is missing).");
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dest, { recursive: true });
}

copyDir(path.join(root, ".next", "static"), path.join(standalone, ".next", "static"));
copyDir(path.join(root, "public"), path.join(standalone, "public"));
copyDir(path.join(root, "drizzle"), path.join(standalone, "drizzle"));

const serverJs = path.join(standalone, "server.js");
if (!fs.existsSync(serverJs)) {
  console.warn("Warning: server.js was not at .next/standalone/server.js");
}

console.log("Standalone app ready at", standalone);
