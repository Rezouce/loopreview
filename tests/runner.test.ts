import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { noPushEnv } from "../src/core/runner.ts";
import { featureRepo, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

describe("agents cannot push", () => {
  it("adds to the git config variables already set", () => {
    const env = noPushEnv({ GIT_CONFIG_COUNT: "2" });
    expect(env.GIT_CONFIG_COUNT).toBe("8");
    expect(env.GIT_CONFIG_KEY_2).toBe("url.lr-push-blocked:.pushInsteadOf");
    expect(env.GIT_CONFIG_VALUE_2).toBe("https://");
  });

  it("makes git push fail without reaching the remote, while fetch URLs stay as they are", () => {
    repo = featureRepo();
    repo.git("remote", "add", "origin", "https://example.invalid/repo.git");
    const env = { ...process.env, ...noPushEnv(process.env), GIT_TERMINAL_PROMPT: "0" };
    let message = "";
    try {
      execFileSync("git", ["push", "origin", "feature"], { cwd: repo.dir, env, stdio: "pipe" });
    } catch (e) {
      message = String((e as { stderr?: Buffer }).stderr);
    }
    expect(message).toContain("lr-push-blocked");
    expect(execFileSync("git", ["remote", "get-url", "origin"], { cwd: repo.dir, env, encoding: "utf8" }).trim()).toBe("https://example.invalid/repo.git");
  });
});
