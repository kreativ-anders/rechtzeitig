// Loads the YAML files that ship with rechtzeitig (data/, lang/, rule.yml).
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { errorMessage } from "./text.ts";

const ROOT = new URL("../", import.meta.url);

/** Parses a YAML file. `path` is relative to the repository root or a file URL; errors name the file. */
export function loadYaml<T>(path: string | URL): T {
  const url = typeof path === "string" ? new URL(path, ROOT) : path;
  try {
    return parse(readFileSync(url, "utf8")) as T;
  } catch (e) {
    throw new Error(`${url.pathname}: ${errorMessage(e)}`);
  }
}

/** One section of data/thresholds.yml, the numbers a check decides by. Throws when the section is missing. */
export function threshold<T>(section: string): T {
  const value = loadYaml<Record<string, T>>("data/thresholds.yml")[section];
  if (value === undefined) throw new Error(`data/thresholds.yml: no section ${section}`);
  return value;
}
