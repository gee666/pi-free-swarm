import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "@earendil-works/pi-coding-agent";
import { createModels, getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { createMainRuntime } from "../../src/main-runtime.js";
import { resolveModelAssignments } from "../../src/model-allocation.js";
import { loadSettings } from "../../src/settings.js";
import { createTempDb } from "../helpers/temp-db.js";
import { buildAgentArgs } from "../../src/agents/launch.js";
import { buildRunEnvironment, captureLaunchContext, type LaunchSource } from "../../src/tools/run-environment.js";

test("captures authenticated catalog capability and conservative pricing metadata without credentials", () => {
  const temp = createTempDb();
  try {
    const model: Model<"anthropic-messages"> = {
      id: "fixture",
      name: "Fixture",
      provider: "anthropic",
      api: "anthropic-messages",
      baseUrl: "https://fixture.invalid",
      reasoning: true,
      input: ["text"],
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.2 },
      contextWindow: 1000,
      maxTokens: 100,
    };
    const zeroPriced = { ...model, id: "unpriced", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    const catalog = createModels();
    catalog.setProvider(openaiProvider());
    catalog.setProvider(openaiCodexProvider());
    const openai = catalog.getModel("openai", "gpt-6.3-astra");
    const codex = catalog.getModel("openai-codex", "gpt-6.3-astra");
    assert.ok(openai && codex);
    // Same map Pi constructs for a template that reports only low, medium and xhigh.
    const local: Model<"openai-completions"> = {
      ...model,
      api: "openai-completions",
      provider: "llama.cpp",
      id: "template-model",
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh" },
    };
    const runtime = createMainRuntime({
      cwd: temp.cwd,
      extensionPath: "/extension.ts",
      createHost: () => ({
        start: () => {},
        ensure: async () => "",
        boardUrl: () => null,
        stop: async () => {},
        releaseSync: () => {},
      }),
    });
    const env = buildRunEnvironment(runtime, temp.db, loadSettings(temp.cwd).settings, {
      model,
      thinkingLevel: "high",
      isProjectTrusted: () => true,
      modelRegistry: { getAvailable: () => [model, zeroPriced, openai, codex, local] },
    });
    const available = env.availableModels;
    assert.ok(available);
    assert.deepEqual(available.slice(0, 2), [
      { provider: model.provider, id: model.id, thinkingLevels: getSupportedThinkingLevels(model), pricingKnown: true },
      {
        provider: model.provider,
        id: "unpriced",
        thinkingLevels: getSupportedThinkingLevels(model),
        pricingKnown: false,
      },
    ]);
    assert.deepEqual(env.launch.model, { provider: model.provider, modelId: model.id, thinkingLevel: "high" });
    assert.equal(JSON.stringify(available).includes("apiKey"), false);
    const profiles = [
      { provider: openai.provider, model: openai.id, thinkingLevel: "low" },
      { provider: codex.provider, model: codex.id, thinkingLevel: "minimal" },
      { provider: local.provider, model: local.id, thinkingLevel: "xhigh" },
    ];
    assert.deepEqual(resolveModelAssignments(3, profiles, env.launch.model, available), [
      { provider: "openai", modelId: openai.id, thinkingLevel: "low" },
      { provider: "openai-codex", modelId: codex.id, thinkingLevel: "minimal" },
      { provider: "llama.cpp", modelId: local.id, thinkingLevel: "xhigh" },
    ]);
    assert.equal(codex.thinkingLevelMap?.minimal, "low");
    for (const [unsupportedModel, thinkingLevel] of [
      [openai, "off"],
      [openai, "minimal"],
      [codex, "off"],
      [local, "high"],
    ] as const) {
      // Explicit profiles are validated even if this last profile gets no worker.
      const unsupported = { provider: unsupportedModel.provider, model: unsupportedModel.id, thinkingLevel };
      assert.throws(
        () => resolveModelAssignments(1, [...profiles, unsupported], env.launch.model, available),
        /models\[3\]\.thinkingLevel: .* is unsupported/,
      );
    }
  } finally {
    temp.cleanup();
  }
});

const extension = "/checkout/pi-free-swarm/index.ts";
const limits = "npm:oira666_pi-limits-wait";
const ctx: LaunchSource = { model: undefined, thinkingLevel: undefined, isProjectTrusted: () => true };

for (const flag of ["-ne", "--no-extensions"]) {
  test(`captureLaunchContext forwards ${flag} while retaining explicit checkout and package extensions`, () => {
    const context = captureLaunchContext(ctx, extension, ["node", "pi", flag, "-e", extension, "-e", limits]);
    assert.deepEqual(context, {
      extensionArgs: [extension, limits],
      noExtensions: true,
      projectTrusted: true,
      model: null,
    });
    const child = parseArgs(
      buildAgentArgs({
        name: "Maria",
        cwd: "/project",
        sessionFile: "/session.jsonl",
        systemPromptFile: "/prompt.md",
        context,
        env: {},
      }),
    );
    assert.equal(child.noExtensions, true);
    assert.deepEqual(child.extensions, [extension, limits]);
    assert.equal(child.mode, "rpc");
    assert.equal(child.projectTrustOverride, true);
  });
}

test("captureLaunchContext preserves default behavior and does not forward other resource restrictions", () => {
  for (const argv of [
    ["node", "pi"],
    ["node", "pi", "-ns", "-np", "--no-themes", "-nc"],
    ["node", "pi", "--", "-ne"],
    ["node", "pi", "--append-system-prompt", "--no-extensions"],
  ]) {
    const context = captureLaunchContext(ctx, extension, argv);
    assert.deepEqual(context, { extensionArgs: [extension], projectTrusted: true, model: null });
  }
});

test("captureLaunchContext reads process argv by default and keeps the captured policy for later spawns", () => {
  const argv = process.argv;
  try {
    process.argv = ["node", "pi", "-ne", "-e", limits];
    const context = captureLaunchContext(ctx, extension);
    const spec = {
      name: "Maria",
      cwd: "/project",
      sessionFile: "/session.jsonl",
      systemPromptFile: "/prompt.md",
      context,
      env: {},
    };
    const initialArgs = buildAgentArgs(spec);
    process.argv = ["node", "pi"];
    assert.equal(context.noExtensions, true);
    assert.ok(initialArgs.includes("--no-extensions"));
    assert.deepEqual(buildAgentArgs(spec), initialArgs);
    assert.equal(captureLaunchContext(ctx, extension).noExtensions, undefined);
  } finally {
    process.argv = argv;
  }
});
