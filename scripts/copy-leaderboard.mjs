// Copies the 90R bill leaderboard (separate project) into dist/ so every tec deploy keeps
// tec.joshuaru.sh/90r-bill-leaderboard/. Source: ~/Documents/Projects/90r-bill-leaderboard/site
// or $LEADERBOARD_SITE. Skips quietly if neither exists.
import { cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const src = process.env.LEADERBOARD_SITE || join(homedir(), "Documents/Projects/90r-bill-leaderboard/site");
if (existsSync(join(src, "index.html"))) {
  cpSync(src, "dist/90r-bill-leaderboard", { recursive: true });
  console.log(`copied leaderboard from ${src}`);
} else {
  console.warn(`leaderboard not found at ${src}; /90r-bill-leaderboard will be missing from this deploy`);
}
