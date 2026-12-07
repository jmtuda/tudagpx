import { execFileSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";
export function cloudSQL() {
  // Credential lives only in this process. Never emit CLI stderr or connection URLs.
  const url=execFileSync("npx",["--yes","neonctl@latest","connection-string","production","--project-id","ancient-bar-91390962","--pooled"],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  return neon(url);
}
