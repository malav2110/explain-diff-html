// Runs the step 1 host-resolution shell snippets from SKILL.md in bash
// using temporary git repositories and a stubbed gh executable.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const skillPath = fileURLToPath(new URL("../skills/explain-diff-html/SKILL.md", import.meta.url));
const skill = readFileSync(skillPath, "utf8").replace(/\r\n/g, "\n");
const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
const sh = process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash";

function toShPath(path: string): string {
  if (process.platform !== "win32") return path;
  return path.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive: string) => {
    return `/${drive.toLowerCase()}`;
  });
}

function getInRepoSnippet(): string {
  const match = skill.match(/```bash\n(target_(?:host|slug)[\s\S]*?echo "in_repo=\$in_repo")\n```/);
  if (!match?.[1]) throw new Error("Could not find in_repo bash block in SKILL.md");
  return match[1];
}

function getNoCloneCommands(): string[] {
  const start = skill.indexOf("#### No-clone path");
  const end = skill.indexOf("\n### ", start);
  if (start === -1 || end === -1) throw new Error("Could not find No-clone path in SKILL.md");
  const section = skill.slice(start, end);
  const blocks = [...section.matchAll(/^ *```bash\n([\s\S]*?)\n *```$/gm)]
    .map((match) => (match[1] ?? "").replace(/^   /gm, ""))
    .filter((block) => /\bgh\b/.test(block));
  const treeMatch = section.match(/`(gh api [^`]*git\/trees\/[^`]*)`/);
  if (!treeMatch?.[1]) {
    throw new Error("Could not find inline gh api git/trees command in SKILL.md");
  }
  return [...blocks, treeMatch[1]];
}

const inRepoCases = [
  {
    name: "github.com HTTPS clone with Enterprise URL target",
    origin: "https://github.com/owner/repo.git",
    targetHost: "ghe.example.com",
    targetSlug: "owner/repo",
    expected: "in_repo=false",
  },
  {
    name: "Enterprise HTTPS clone with github.com URL target",
    origin: "https://ghe.example.com/owner/repo.git",
    targetHost: "github.com",
    targetSlug: "owner/repo",
    expected: "in_repo=false",
  },
  {
    name: "Enterprise SSH clone with matching Enterprise URL target",
    origin: "git@ghe.example.com:Owner/Repo.git",
    targetHost: "ghe.example.com",
    targetSlug: "owner/repo",
    expected: "in_repo=true",
  },
  {
    name: "SSH URL with port and user with matching host",
    origin: "ssh://git@ghe.example.com:2222/Owner/Repo.git",
    targetHost: "ghe.example.com",
    targetSlug: "owner/repo",
    expected: "in_repo=true",
  },
  {
    name: "Enterprise clone with owner/repo#12 target naming no host",
    origin: "https://ghe.example.com/owner/repo.git",
    targetHost: "",
    targetSlug: "owner/repo",
    expected: "in_repo=true",
  },
  {
    name: "github.com clone with bare target",
    origin: "https://github.com/owner/repo.git",
    targetHost: "",
    targetSlug: "",
    expected: "in_repo=true",
  },
  {
    name: "numeric owner SSH clone with matching host",
    origin: "git@ghe.example.com:1234/repo.git",
    targetHost: "ghe.example.com",
    targetSlug: "1234/repo",
    expected: "in_repo=true",
  },
  {
    name: "SSH host alias clone with github.com URL target falls back",
    origin: "git@github-work:owner/repo.git",
    targetHost: "github.com",
    targetSlug: "owner/repo",
    expected: "in_repo=false",
  },
  {
    name: "checkout with no origin remote and an owner/repo target",
    origin: "",
    targetHost: "",
    targetSlug: "owner/repo",
    expected: "in_repo=false",
  },
];

for (const item of inRepoCases) {
  test(`in_repo: ${item.name}`, () => {
    const temp = mkdtempSync(join(tmpdir(), "in-repo-host-"));
    try {
      const repoDir = toShPath(temp);
      const init = spawnSync(
        sh,
        [
          "-c",
          `cd "${repoDir}" && git init -q${item.origin ? ` && git remote add origin "${item.origin}"` : ""}`,
        ],
        { encoding: "utf8" },
      );
      expect(init.status, init.stderr).toBe(0);

      const snippet = getInRepoSnippet()
        .replace(/target_host="[^"]*"/, `target_host="${item.targetHost}"`)
        .replace(/target_slug="[^"]*"/, `target_slug="${item.targetSlug}"`);
      const result = spawnSync(sh, ["-c", `cd "${repoDir}"\n${snippet}`], {
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(item.expected);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

for (const host of ["ghe.example.com", "github.com"]) {
  test(`no-clone path forwards ${host} to every gh command`, () => {
    const temp = mkdtempSync(join(tmpdir(), "no-clone-host-"));
    try {
      const binDir = join(temp, "bin");
      const workDir = join(temp, "work");
      const logFile = join(temp, "gh.log");
      const shBinDir = toShPath(binDir);
      const shWorkDir = toShPath(workDir);
      const shLogFile = toShPath(logFile);

      const setup = spawnSync(sh, ["-c", `mkdir -p "${shBinDir}" "${shWorkDir}"`], {
        encoding: "utf8",
      });
      expect(setup.status, setup.stderr).toBe(0);

      const stubGh = join(binDir, "gh");
      writeFileSync(
        stubGh,
        `#!/bin/sh
printf '%s\\n' "$*" >> "${shLogFile}"
if [ "$1" = "pr" ] && [ "$2" = "diff" ]; then
  echo "diff --git a/foo.txt b/foo.txt"
elif [ "$1" = "api" ]; then
  case "$*" in
    *pulls/*/files*)
      printf 'deadbeef\\tfoo.txt\\n'
      ;;
    *git/blobs/*)
      echo "blob content"
      ;;
    *git/trees/*)
      echo '{"tree":[]}'
      ;;
  esac
fi
`,
        "utf8",
      );
      chmodSync(stubGh, 0o755);

      const commands = getNoCloneCommands().map((block) =>
        block
          .replaceAll("host/owner/repo", `${host}/myorg/myrepo`)
          .replaceAll("--hostname host", `--hostname ${host}`)
          .replaceAll("owner/repo", "myorg/myrepo")
          .replaceAll("<n>", "12")
          .replaceAll("<work>", shWorkDir)
          .replaceAll("<headRefOid>", "0123456789abcdef0123456789abcdef01234567"),
      );
      expect(commands).toHaveLength(5);

      const script = `set -e\nexport PATH="${shBinDir}:$PATH"\n${commands.join("\n")}\n`;
      const result = spawnSync(sh, ["-c", script], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);

      const calls = readFileSync(logFile, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      expect(calls).toHaveLength(6);
      expect(calls[0]).toBe(`auth status --active --hostname ${host}`);

      const viewCall = calls.find((call) => call.startsWith("pr view "));
      const diffCall = calls.find((call) => call.startsWith("pr diff "));
      expect(viewCall).toContain(`-R ${host}/myorg/myrepo`);
      expect(viewCall).toContain("commits");
      expect(diffCall).toContain(`-R ${host}/myorg/myrepo`);

      const apiCalls = calls.filter((call) => call.startsWith("api "));
      expect(apiCalls).toHaveLength(3);
      for (const call of apiCalls) {
        expect(call).toContain(`--hostname ${host}`);
      }

      expect(readFileSync(join(workDir, "diff.txt"), "utf8")).toContain("diff --git");
      expect(readFileSync(join(workDir, "files", "foo.txt"), "utf8").trim()).toBe("blob content");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

const loginCases = [
  { name: "stops at a host that gh is not logged in to", active: 1, all: 1, stops: true },
  { name: "ignores a bad token of an inactive account", active: 0, all: 1, stops: false },
  { name: "accepts a login with a gh that has no --active", active: 1, all: 0, stops: false },
];

for (const item of loginCases) {
  test(`no-clone path ${item.name}`, () => {
    const temp = mkdtempSync(join(tmpdir(), "no-clone-login-"));
    try {
      const stubGh = join(temp, "gh");
      writeFileSync(
        stubGh,
        `#!/bin/sh
case "$*" in
  *--active*) exit ${item.active} ;;
  *) exit ${item.all} ;;
esac
`,
        "utf8",
      );
      chmodSync(stubGh, 0o755);

      const check = (getNoCloneCommands()[0] ?? "").replaceAll(
        "--hostname host",
        "--hostname ghe.example.com",
      );
      const result = spawnSync(sh, ["-c", `export PATH="${toShPath(temp)}:$PATH"\n${check}`], {
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      if (item.stops) {
        expect(result.stdout).toMatch(/^STOP: .*gh auth login --hostname ghe\.example\.com$/m);
      } else {
        expect(result.stdout).toBe("");
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

for (const [value, host] of [
  ["", "github.com"],
  ["ghe.example.com", "ghe.example.com"],
]) {
  test(`host of an owner/repo target with GH_HOST="${value}"`, () => {
    const block = skill.match(/```bash\n *(echo "host=[^\n]*)\n *```/)?.[1];
    if (!block) throw new Error("Could not find the host block in SKILL.md");
    const result = spawnSync(sh, ["-c", block], {
      encoding: "utf8",
      env: { ...process.env, GH_HOST: value },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`host=${host}`);
  });
}
