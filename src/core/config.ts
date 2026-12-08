// The user's settings, kept in ~/.loopreview/config.json: for now, the agent that runs verify
// when the user names none.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LrError } from "./model.ts";

export interface Config {
  /** Verify's agent, as RUNNER[:MODEL][@EFFORT]. */
  verify?: string;
}

export const configFile = (home: string) => join(home, ".loopreview", "config.json");

export function readConfig(home: string): Config {
  const file = configFile(home);
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
    const verify = (raw as Record<string, unknown>).verify;
    return typeof verify === "string" && verify ? { verify } : {};
  } catch (e) {
    throw new LrError(`Cannot read ${file}: ${(e as Error).message}. Fix it or remove it.`);
  }
}

export function writeConfig(home: string, config: Config): string {
  const file = configFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 1) + "\n");
  return file;
}
