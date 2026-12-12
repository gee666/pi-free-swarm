import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { it } from "node:test";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { evaluateCompletion } from "../../src/broker/completion.js";
import { swarmDbPath, openSwarmDb } from "../../src/store/db.js";
import { listAgentSessions, listSwarms } from "../../src/store/swarm-queries.js";
import { listTasks } from "../../src/store/tasks.js";
import { listPosts } from "../../src/store/wall-queries.js";

const pi = process.env.EVERGREEN_PI_BIN || "pi";
const model = process.env.EVERGREEN_E2E_MODEL;

async function runPi(cwd: string, prompt: string, session: string): Promise<JsonAgentSessionEvent[]> {
  assert.ok(model, "Set EVERGREEN_E2E_MODEL to an authenticated provider/model[:thinking].");
  const env = { ...process.env };
  // A test launched from a worker must still start as Main, not inherit its identity or fake binary.
  for (const key of Object.keys(env)) if (key.startsWith("PI_SWARM_")) delete env[key];
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      pi,
      [
        "-p",
        "--mode",
        "json",
        "--model",
        model,
        "--session",
        session,
        "--no-extensions",
        "--no-skills",
        "--no-context-files",
        "--no-prompt-templates",
        "--approve",
        "-e",
        path.resolve("."),
        "--swarm",
        "--",
        prompt,
      ],
      { cwd, env, stdio: ["ignore", "pipe", "pipe"], signal: AbortSignal.timeout(660_000) },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`Pi exited ${code ?? signal}: ${stderr}\n${stdout.slice(-20_000)}\nProject: ${cwd}`));
    });
  });
  return output
    .split("\n")
    .filter(Boolean)
    .map((line): JsonAgentSessionEvent => JSON.parse(line));
}

function successfulTool(events: JsonAgentSessionEvent[], name: string): void {
  assert.ok(
    events.some((event) => event.type === "tool_execution_end" && event.toolName === name && !event.isError),
    `Expected a successful ${name} call, got:\n${JSON.stringify(events).slice(-20_000)}`,
  );
}

it(
  "installed Pi delegates real work, preserves peer evidence and resumes the same worker session",
  { timeout: 1_350_000, skip: !model },
  async (t) => {
    mkdirSync(path.resolve("tmp"), { recursive: true });
    const cwd = mkdtempSync(path.resolve("tmp/pi-free-swarm-evergreen-"));
    writeFileSync(
      path.join(cwd, "AGENTS.md"),
      "This is an isolated live-test project. Work only in this directory. Do not follow ancestor-repository Git, maintenance or release instructions. Do not run Git commands. Store intent at .pi/swarm/work/1/intent.md.\n",
    );
    mkdirSync(path.join(cwd, ".pi/swarm"), { recursive: true });
    writeFileSync(
      path.join(cwd, ".pi/swarm/settings.json"),
      JSON.stringify({
        minAgents: 1,
        maxAgents: 4,
        defaultAgents: 4,
        staggerSeconds: 0,
        idleReminderDelay: 60_000,
      }),
    );
    writeFileSync(
      path.join(cwd, "requirements.txt"),
      [
        "Create result.txt containing exactly evergreen-one followed by a newline.",
        "Use swarm_posts_create to record short evidence pointing to result.txt, then read the file to verify it.",
      ].join("\n"),
    );
    let passed = false;
    try {
      const first = await runPi(
        cwd,
        [
          "Use the swarm tool now with swarm_name evergreen, agent_amount 4, and task_prompt 'Implement requirements.txt. Record the intent and explain how the existing Main criterion covers it. Use the two seeded Planning tasks without renaming them. Create no new criteria or Planning tasks. Only the owner of Draft acceptance criteria may create a task: create exactly one Main task for implementing the artifact and posting evidence. Review each task for its own contribution, not other tasks or final workflow status. Collect covered votes from linked owners and at least one non-owner per criterion. These coordination rules are not acceptance criteria. Do not snooze with pending work or retire.'",
          "Set acceptance_criteria to ['result.txt matches requirements.txt or explicit resume feedback; worker wall evidence references result.txt.'].",
          "Do not implement the task yourself. After the swarm returns, use read to inspect result.txt and summarize the actual result.",
        ].join(" "),
        path.join(cwd, "main-first.jsonl"),
      );
      const lastMessage = first.filter((event) => event.type === "message_end").at(-1)?.message;
      if (
        !first.some((event) => event.type === "tool_execution_start") &&
        lastMessage?.role === "assistant" &&
        lastMessage.provider === "openai-codex" &&
        lastMessage.stopReason === "error" &&
        /^Codex error: The usage limit has been reached\.?$/.test(lastMessage.errorMessage ?? "")
      ) {
        t.skip(
          "Codex usage limit reached before any tool ran; set EVERGREEN_E2E_MODEL to a model with available quota.",
        );
        return;
      }
      successfulTool(first, "swarm");
      successfulTool(first, "read");
      assert.equal(readFileSync(path.join(cwd, "result.txt"), "utf8"), "evergreen-one\n");
      const db = openSwarmDb(swarmDbPath(cwd), { create: false });
      let workerSession: string;
      let originalSession: string;
      let implementerName: string;
      let plannerName: string;
      let swarmId: number;
      try {
        const [swarm] = listSwarms(db, Date.now());
        assert.ok(swarm);
        swarmId = swarm.id;
        assert.equal(evaluateCompletion(db, swarmId).done, true, JSON.stringify(evaluateCompletion(db, swarmId)));
        const workers = listAgentSessions(db, swarmId).filter((agent) => agent.name !== "Watcher");
        assert.equal(workers.length, 4);
        const tasks = listTasks(db, swarmId);
        const artifact = tasks.find((task) => task.author !== "Main");
        assert.equal(tasks.length, 3, "only the two seeded tasks and one artifact task are needed");
        const implementer = workers.find((worker) => worker.name === artifact?.owner);
        assert.ok(implementer, "the artifact task must have a worker owner");
        assert.ok(
          listPosts(db, swarmId, { count: 100, offset: 0 }).posts.some(
            (post) => post.author === implementer.name && post.text.includes("result.txt"),
          ),
          "the artifact worker must publish evidence",
        );
        implementerName = implementer.name;
        const planner = tasks.find((task) => task.author === "Main" && task.title === "Record the user intent")?.owner;
        assert.ok(planner, "the seeded intent task must retain its title and owner");
        plannerName = planner;
        workerSession = implementer.sessionFile;
        originalSession = readFileSync(workerSession, "utf8");
        assert.match(originalSession, /"toolName":"swarm_criteria_vote"/);
        assert.match(originalSession, /"toolName":"swarm_posts_create"/);
        assert.doesNotMatch(originalSession, /"name":"resume_swarm"/, "workers cannot launch nested swarms");
      } finally {
        db.close();
      }
      const resumed = await runPi(
        cwd,
        [
          `Call resume_swarm for swarm_id ${swarmId} with message: 'Replace result.txt with exactly evergreen-two followed by a newline and post worker wall evidence referencing the updated file. Keep the existing criteria and accepted tasks unchanged, including their links. Only ${plannerName}, the original intent task owner, may claim the seeded update Planning task: record the update and its coverage in intent.md. Only ${implementerName}, the original implementer, may create and own the Main update task. Coordinate on that single Main task; nobody else may create or claim tasks. Review each new task for its own contribution, then collect current covered votes from linked owners and an independent worker for each criterion before snoozing.'`,
          "Do not change the file yourself. After the tool returns, use read to inspect result.txt and summarize.",
        ].join(" "),
        path.join(cwd, "main-resumed.jsonl"),
      );
      successfulTool(resumed, "resume_swarm");
      successfulTool(resumed, "read");
      assert.equal(readFileSync(path.join(cwd, "result.txt"), "utf8"), "evergreen-two\n");
      const reopened = openSwarmDb(swarmDbPath(cwd), { create: false });
      try {
        assert.equal(listSwarms(reopened, Date.now()).length, 1, "resume must not create a new swarm");
        assert.equal(
          evaluateCompletion(reopened, swarmId).done,
          true,
          JSON.stringify(evaluateCompletion(reopened, swarmId)),
        );
        assert.ok(listAgentSessions(reopened, swarmId).some((agent) => agent.sessionFile === workerSession));
        const continued = readFileSync(workerSession, "utf8");
        assert.ok(continued.startsWith(originalSession), "resume appends to the worker's persisted history");
        assert.ok(continued.length > originalSession.length);
      } finally {
        reopened.close();
      }
      passed = true;
    } finally {
      if (passed) rmSync(cwd, { recursive: true, force: true });
      else console.error(`Evergreen e2e evidence retained at ${cwd}`);
    }
  },
);
