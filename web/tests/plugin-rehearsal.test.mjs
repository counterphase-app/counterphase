import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { STAGED_PROPOSAL_PATH } from "../serve.mjs";
import { createDemoAdapter } from "../src/adapter/demoAdapter.js";
import {
  DEFAULT_SECTION_IDS,
  LIVE_DEFAULT_SECTION_IDS,
  parseCustomizationConfig,
} from "../src/state/customization.js";
import { createStore } from "../src/state/store.js";
import { renderAppHtml } from "../src/ui/render.js";
import { REPO_ONLY_SKIP, REPO_ROOT } from "./repo-checkout.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const COMPONENTS_CLI = path.join(WEB_ROOT, "components.mjs");
const PROPOSE_CLI = path.join(WEB_ROOT, "propose-layout.mjs");
const STAGED_STUB_PATH = path.join(WEB_ROOT, "src", "state", "stagedProposal.js");

function createMemoryStorage() {
  const map = new Map();
  return {
    writes: 0,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      this.writes += 1;
      map.set(k, String(v));
    },
    removeItem(k) {
      this.writes += 1;
      map.delete(k);
    },
  };
}

function parseStagedModulePayload(source) {
  const match = source.match(/^export const STAGED_PROPOSAL = Object\.freeze\((.*)\);\n$/s);
  assert.ok(match, "Expected frozen STAGED_PROPOSAL module export");
  return JSON.parse(match[1]);
}

test("rehearsal: release marketplaces resolve the packaged setup skill for all hosts", { skip: REPO_ONLY_SKIP }, async () => {
  const root = path.join(REPO_ROOT, "packaging", "plugin");
  const version = (await fs.readFile(path.join(root, "..", "VERSION"), "utf8")).trim();
  for (const host of ["claude", "codex", "antigravity"]) {
    const manifest = JSON.parse(await fs.readFile(path.join(root, `.${host}-plugin`, "plugin.json"), "utf8"));
    assert.equal(manifest.name, "counterphase");
    assert.equal(manifest.version, version);
  }
  const guide = await fs.readFile(path.join(root, "skills", "counterphase-setup", "SKILL.md"), "utf8");
  assert.match(guide, /^---\nname: counterphase-setup\n/);
  assert.match(guide, /Set up Counterphase/);
});

test("rehearsal: Claude Code marketplace and manifest match the other hosts and find the skill", { skip: REPO_ONLY_SKIP }, async () => {
  const json = async (...parts) => JSON.parse(await fs.readFile(path.join(...parts), "utf8"));
  const marketplace = await json(REPO_ROOT, ".claude-plugin", "marketplace.json");
  const claude = await json(WEB_ROOT, ".claude-plugin", "plugin.json");
  const codex = await json(WEB_ROOT, ".codex-plugin", "plugin.json");
  assert.equal(marketplace.name, "counterphase");
  assert.ok(marketplace.owner.name);
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => ({ name, source })), [{ name: "counterphase", source: "./packaging/plugin" }]);
  assert.deepEqual([claude.name, claude.version, claude.description], [codex.name, codex.version, codex.description]);
  // Claude Code scans skills/ by default, and only plugin.json belongs in .claude-plugin/.
  assert.ok((await fs.stat(path.join(WEB_ROOT, "skills", claude.name, "SKILL.md"))).isFile());
  assert.deepEqual(await fs.readdir(path.join(WEB_ROOT, ".claude-plugin")), ["plugin.json"]);
});

test("rehearsal: Codex marketplace, Codex manifest, Antigravity manifest, icon and shared skill are aligned", { skip: REPO_ONLY_SKIP }, async () => {
  const marketplace = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, ".agents", "plugins", "marketplace.json"), "utf8"),
  );
  assert.equal(marketplace.name, "counterphase");
  assert.equal(marketplace.plugins.length, 1);
  const entry = marketplace.plugins[0];
  assert.equal(entry.name, "counterphase");
  assert.deepEqual(entry.source, { source: "local", path: "./packaging/plugin" });
  assert.equal(entry.policy.installation, "AVAILABLE");
  assert.equal(entry.policy.authentication, "ON_INSTALL");

  const codex = JSON.parse(
    await fs.readFile(path.join(WEB_ROOT, ".codex-plugin", "plugin.json"), "utf8"),
  );
  const agy = JSON.parse(
    await fs.readFile(path.join(WEB_ROOT, ".antigravity-plugin", "plugin.json"), "utf8"),
  );
  assert.equal(codex.name, "counterphase-web");
  assert.equal(agy.name, "counterphase-web");
  assert.equal(agy.version, codex.version);
  assert.equal(agy.description, codex.description);

  const gemini = JSON.parse(await fs.readFile(path.join(WEB_ROOT, "gemini-extension.json"), "utf8"));
  assert.equal(gemini.name, "counterphase-web");
  assert.equal(gemini.version, codex.version);
  assert.deepEqual(gemini.mcpServers.counterphase, {
    command: "node", args: ["${extensionPath}/counterphase.mjs", "mcp", "--agent", "Gemini CLI"]
  });
  // Codex resolves a relative cwd against its installed copy. Args are literal.
  const config = JSON.parse(await fs.readFile(path.join(WEB_ROOT, codex.mcpServers), "utf8"));
  const server = config.mcpServers.counterphase;
  assert.deepEqual(server, { command: "node", cwd: ".", args: ["counterphase.mjs", "mcp", "--agent", "codex"] });
  assert.ok((await fs.stat(path.join(WEB_ROOT, server.cwd, server.args[0]))).isFile());
  const agyLogo = await fs.readFile(path.join(WEB_ROOT, agy.logo), "utf8");
  const codexLogo = await fs.readFile(path.join(WEB_ROOT, codex.interface.logo), "utf8");
  assert.equal(agyLogo, codexLogo);
  assert.match(agyLogo, /^<svg\b/);

  const skillPath = path.join(WEB_ROOT, codex.skills, codex.name, "SKILL.md");
  const skill = await fs.readFile(skillPath, "utf8");
  assert.match(skill, /^---\nname: counterphase-web\n/);
  assert.match(skill, /node components\.mjs/);
  assert.match(skill, /node propose-layout\.mjs --stdin/);
  assert.ok(Array.isArray(codex.interface.defaultPrompt) && codex.interface.defaultPrompt.length > 0);
  assert.match(skill, /node counterphase\.mjs suggest/);
  assert.ok(codex.interface.defaultPrompt.some((prompt) => /set up counterphase/i.test(prompt)));
  assert.ok(codex.interface.defaultPrompt.some((prompt) => /morning feed/i.test(prompt)));
});

test("rehearsal: discovery, --help onboarding and live/iPhone boundaries", () => {
  const helpRes = spawnSync(process.execPath, [COMPONENTS_CLI, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage:/);
  assert.match(helpRes.stdout, /components\.mjs/);

  const discRes = spawnSync(process.execPath, [COMPONENTS_CLI], { encoding: "utf8" });
  assert.equal(discRes.status, 0);
  const discovery = JSON.parse(discRes.stdout);
  assert.equal(discovery.format, "counterphase-components-1");
  assert.deepEqual(discovery.targets.demo.sections, DEFAULT_SECTION_IDS);
  assert.deepEqual(discovery.targets.live.sections, LIVE_DEFAULT_SECTION_IDS);
  assert.equal(discovery.targets.live.persistence, "session");
  assert.equal(discovery.targets.iphone.sections, null);
  assert.equal(discovery.targets.iphone.review, null);
  assert.match(discovery.targets.iphone.pairing, /iPhone & Devices/);
  assert.ok(discovery.targets.iphone.optionalAI.length >= 2);

  // Live reader proposal succeeds for live sections and rejects demo-only sections
  const liveOk = spawnSync(
    process.execPath,
    [COMPONENTS_CLI, "live", "today", "reading", "mail", "--theme", "mocha", "--interest", "design"],
    { encoding: "utf8" },
  );
  assert.equal(liveOk.status, 0);
  const liveParsed = parseCustomizationConfig(liveOk.stdout, {
    allowedSectionIds: LIVE_DEFAULT_SECTION_IDS,
  });
  assert.deepEqual(liveParsed.sections, ["today", "reading", "mail"]);
  assert.equal(liveParsed.theme, "mocha");
  assert.deepEqual(liveParsed.interests, ["design"]);

  for (const disallowed of ["note", "podcast", "saved"]) {
    const liveBad = spawnSync(process.execPath, [COMPONENTS_CLI, "live", "today", disallowed], {
      encoding: "utf8",
    });
    assert.equal(liveBad.status, 1);
    assert.equal(liveBad.stdout, "");
  }
});

test("rehearsal: custom morning feed pipeline -> loopback review -> Cancel -> Apply -> Undo on synthetic data", async () => {
  const stubBefore = await fs.readFile(STAGED_STUB_PATH, "utf8");

  // Step 1: compose custom morning feed from README prompt via components.mjs
  const composed = spawnSync(
    process.execPath,
    [
      COMPONENTS_CLI,
      "demo",
      "today",
      "reading",
      "mail",
      "--theme",
      "mocha",
      "--interest",
      "design",
      "--interest",
      "architecture",
    ],
    { encoding: "utf8" },
  );
  assert.equal(composed.status, 0);

  // Step 2: pipe composed JSON into propose-layout.mjs --stdin --port 0 --no-open
  const child = spawn(process.execPath, [PROPOSE_CLI, "--stdin", "--port", "0", "--no-open"], {
    cwd: WEB_ROOT,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(composed.stdout);

  let stdout = "";
  let stderr = "";
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for URL. stdout=${stdout} stderr=${stderr}`)),
        5000,
      );
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const match = stdout.match(/URL:\s+(http:\/\/127\.0\.0\.1:\d+\/)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early (${code}): ${stderr}`));
      });
    });

    const baseUrl = url.slice(0, -1);

    // Offline CSP intact and disk stub untouched
    const indexRes = await fetch(url);
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.match(indexHtml, /connect-src \x27none\x27/);
    assert.match(indexHtml, /script-src \x27self\x27/);
    assert.equal(await fs.readFile(STAGED_STUB_PATH, "utf8"), stubBefore);

    // Plugin manifests, skill and CLI scripts are NEVER exposed over HTTP
    for (const blockedPath of [
      "/.codex-plugin/plugin.json",
      "/.antigravity-plugin/plugin.json",
      "/skills/counterphase-web/SKILL.md",
      "/components.mjs",
      "/propose-layout.mjs",
      "/package.json",
      "/README.md",
    ]) {
      const res = await fetch(`${baseUrl}${blockedPath}`);
      assert.ok(
        res.status === 403 || res.status === 404,
        `Expected ${blockedPath} to be blocked (403/404), got ${res.status}`,
      );
    }

    // Fetch in-memory staged proposal
    const propRes = await fetch(`${baseUrl}${STAGED_PROPOSAL_PATH}`);
    assert.equal(propRes.status, 200);
    assert.equal(propRes.headers.get("cache-control"), "no-store");
    const payload = parseStagedModulePayload(await propRes.text());

    // Step 3: Review -> Cancel (zero persistence, defaults intact)
    const itemStorage = createMemoryStorage();
    const themeStorage = createMemoryStorage();
    const interestStorage = createMemoryStorage();
    const customizationStorage = createMemoryStorage();
    const session1 = createMemoryStorage();

    const store1 = createStore(createDemoAdapter({ storage: itemStorage }), {
      themeStorage,
      interestStorage,
      customizationStorage,
      proposalSessionStorage: session1,
    });
    await store1.init();

    const open1 = store1.openStagedProposal(payload);
    assert.equal(open1.ok, true);
    assert.equal(open1.diff.hasChanges, true);

    const reviewState = store1.getState();
    assert.equal(reviewState.customizationOpen, true);
    assert.deepEqual(reviewState.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
    assert.equal(reviewState.theme, "computer");
    assert.deepEqual(reviewState.interests, []);
    assert.equal(themeStorage.writes + interestStorage.writes + customizationStorage.writes, 0);

    const reviewHtml = renderAppHtml(reviewState);
    assert.match(reviewHtml, /Review layout proposal/);
    assert.match(reviewHtml, /Same as this device → Mocha/);
    assert.match(reviewHtml, /design, architecture/);
    assert.match(reviewHtml, /data-action="apply-customization"/);
    assert.match(reviewHtml, /data-action="clear-customization-review"/);

    store1.clearCustomizationReview();
    const afterCancel = store1.getState();
    assert.equal(afterCancel.customizationOpen, false);
    assert.deepEqual(afterCancel.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
    assert.equal(afterCancel.theme, "computer");
    assert.deepEqual(afterCancel.interests, []);
    assert.equal(themeStorage.writes + interestStorage.writes + customizationStorage.writes, 0);

    // Step 4: Fresh session -> Review -> Apply -> Undo
    const store2 = createStore(createDemoAdapter({ storage: itemStorage }), {
      themeStorage,
      interestStorage,
      customizationStorage,
      proposalSessionStorage: createMemoryStorage(),
    });
    await store2.init();
    assert.equal(store2.openStagedProposal(payload).ok, true);
    assert.equal(store2.applyCustomization().ok, true);

    const applied = store2.getState();
    assert.deepEqual(applied.visibleSectionIds, ["today", "reading", "mail"]);
    assert.equal(applied.theme, "mocha");
    assert.deepEqual(applied.interests, ["design", "architecture"]);
    assert.ok(themeStorage.writes > 0 && interestStorage.writes > 0 && customizationStorage.writes > 0);

    // Undo restores defaults cleanly
    assert.equal(store2.undoCustomization(), true);
    const undone = store2.getState();
    assert.deepEqual(undone.visibleSectionIds, [...DEFAULT_SECTION_IDS]);
    assert.equal(undone.theme, "computer");
    assert.deepEqual(undone.interests, []);
  } finally {
    const exitPromise = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exitPromise;
  }
});

test("rehearsal: invalid proposals fail closed before server launch and never echo secrets into stderr", () => {
  const secretToken = "sk-secret-do-not-echo-987654321";
  const cases = [
    JSON.stringify({ format: "counterphase-web-config-1", version: 1, [secretToken]: "1" }),
    JSON.stringify({ format: "counterphase-web-config-1", version: 1, api_key: secretToken }),
    JSON.stringify({ format: "counterphase-web-config-1", version: 1, sections: [secretToken] }),
    JSON.stringify({ format: "counterphase-web-config-1", version: 1, theme: secretToken }),
    JSON.stringify({ format: "counterphase-web-config-1", version: 1, sections: ["today", "today"] }),
    JSON.stringify({ format: "counterphase-web-config-1", version: 1 }),
    "not-json-" + secretToken,
  ];

  for (const input of cases) {
    const res = spawnSync(process.execPath, [PROPOSE_CLI, "--stdin", "--port", "0", "--no-open"], {
      cwd: WEB_ROOT,
      input,
      encoding: "utf8",
    });
    assert.equal(res.status, 1, `Expected exit 1 for invalid input: ${input.slice(0, 60)}`);
    assert.equal(res.stdout, "", "Invalid proposal must not print any URL or stdout");
    assert.equal(
      res.stderr.includes(secretToken),
      false,
      `Stderr must never echo untrusted input/secrets: ${res.stderr}`,
    );
  }
});
