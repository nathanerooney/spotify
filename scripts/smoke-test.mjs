import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";

const serverArg = process.argv[2] || "src/server.mjs";
const cwdArg = process.argv[3] || process.cwd();
const serverPath = path.resolve(cwdArg, serverArg);

const BUDGET_MS = {
  initialize: Number(process.env.MCP_SMOKE_BUDGET_INITIALIZE_MS || 500),
  resourcesList: Number(process.env.MCP_SMOKE_BUDGET_RESOURCES_MS || 500),
};

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function parseFramedBuffer(buffer) {
  const headerEnd = buffer.indexOf("\r\n\r\n");
  if (headerEnd === -1) {
    return null;
  }

  const headerText = buffer.slice(0, headerEnd).toString("utf8");
  const match = headerText.match(/Content-Length:\s*(\d+)/i);
  if (!match) {
    throw new Error("Missing Content-Length header in framed response");
  }

  const contentLength = Number(match[1]);
  const bodyStart = headerEnd + 4;
  const bodyEnd = bodyStart + contentLength;
  if (buffer.length < bodyEnd) {
    return null;
  }

  const payload = JSON.parse(buffer.slice(bodyStart, bodyEnd).toString("utf8"));
  return { payload, rest: buffer.slice(bodyEnd) };
}

async function runFramedScenario() {
  const child = spawn(process.execPath, [serverPath], {
    cwd: cwdArg,
    stdio: ["pipe", "pipe", "inherit"],
  });

  let buffer = Buffer.alloc(0);
  let nextId = 1;

  function encode(payload) {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8"), body]);
  }

  function readMessage(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for framed response"));
      }, timeoutMs);

      const onData = (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const parsed = parseFramedBuffer(buffer);
        if (!parsed) {
          return;
        }

        buffer = parsed.rest;
        cleanup();
        resolve(parsed.payload);
      };

      function cleanup() {
        clearTimeout(timer);
        child.stdout.off("data", onData);
      }

      child.stdout.on("data", onData);
    });
  }

  async function rpc(method, params) {
    const id = nextId++;
    child.stdin.write(encode({ jsonrpc: "2.0", id, method, params }));
    return await readMessage();
  }

  try {
    const initializeStarted = Date.now();
    const initialize = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-framed", version: "1.0.0" },
    });
    const initializeMs = Date.now() - initializeStarted;
    child.stdin.write(encode({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }));

    const ping = await rpc("ping", {});
    const tools = await rpc("tools/list", {});
    const prompts = await rpc("prompts/list", {});

    const resourcesStarted = Date.now();
    const resources = await rpc("resources/list", {});
    const resourcesMs = Date.now() - resourcesStarted;
    const templates = await rpc("resources/templates/list", {});

    assert(initialize.result?.serverInfo?.name, "initialize did not return serverInfo.name");
    assert(Array.isArray(tools.result?.tools), "tools/list did not return a tools array");
    assert(Array.isArray(resources.result?.resources), "resources/list did not return a resources array");
    assert(Array.isArray(prompts.result?.prompts), "prompts/list did not return a prompts array");
    assert(
      Array.isArray(templates.result?.resourceTemplates),
      "resources/templates/list did not return a resourceTemplates array"
    );
    assert(ping.result && typeof ping.result === "object", "ping did not return an object");
    assert(
      resources.result.resources.length <= 20,
      `resources/list returned ${resources.result.resources.length} resources, expected <= 20`
    );
    assert(
      initializeMs <= BUDGET_MS.initialize,
      `initialize took ${initializeMs}ms, expected <= ${BUDGET_MS.initialize}ms`
    );
    assert(
      resourcesMs <= BUDGET_MS.resourcesList,
      `resources/list took ${resourcesMs}ms, expected <= ${BUDGET_MS.resourcesList}ms`
    );

    return {
      mode: "framed",
      initializeMs,
      resourcesMs,
      resourceCount: resources.result.resources.length,
    };
  } finally {
    child.kill();
  }
}

async function runLineScenario() {
  const child = spawn(process.execPath, [serverPath], {
    cwd: cwdArg,
    stdio: ["pipe", "pipe", "inherit"],
  });

  let buffer = "";
  let nextId = 0;

  function send(payload) {
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  function readMessage(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for line-delimited response"));
      }, timeoutMs);

      const onData = (chunk) => {
        buffer += chunk.toString("utf8");
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex === -1) {
          return;
        }

        const rawLine = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!rawLine) {
          return;
        }

        cleanup();
        resolve(JSON.parse(rawLine));
      };

      function cleanup() {
        clearTimeout(timer);
        child.stdout.off("data", onData);
      }

      child.stdout.on("data", onData);
    });
  }

  async function rpc(method, params) {
    const id = nextId++;
    send({ jsonrpc: "2.0", id, method, params });
    return await readMessage();
  }

  try {
    const initializeStarted = Date.now();
    const initialize = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "smoke-line", version: "1.0.0" },
    });
    const initializeMs = Date.now() - initializeStarted;
    send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });

    const ping = await rpc("ping", {});
    const tools = await rpc("tools/list", {});
    const prompts = await rpc("prompts/list", {});

    const resourcesStarted = Date.now();
    const resources = await rpc("resources/list", {});
    const resourcesMs = Date.now() - resourcesStarted;
    const templates = await rpc("resources/templates/list", {});

    assert(initialize.result?.serverInfo?.name, "initialize did not return serverInfo.name");
    assert(Array.isArray(tools.result?.tools), "tools/list did not return a tools array");
    assert(Array.isArray(resources.result?.resources), "resources/list did not return a resources array");
    assert(Array.isArray(prompts.result?.prompts), "prompts/list did not return a prompts array");
    assert(
      Array.isArray(templates.result?.resourceTemplates),
      "resources/templates/list did not return a resourceTemplates array"
    );
    assert(ping.result && typeof ping.result === "object", "ping did not return an object");
    assert(
      resources.result.resources.length <= 20,
      `resources/list returned ${resources.result.resources.length} resources, expected <= 20`
    );
    assert(
      initializeMs <= BUDGET_MS.initialize,
      `initialize took ${initializeMs}ms, expected <= ${BUDGET_MS.initialize}ms`
    );
    assert(
      resourcesMs <= BUDGET_MS.resourcesList,
      `resources/list took ${resourcesMs}ms, expected <= ${BUDGET_MS.resourcesList}ms`
    );

    return {
      mode: "line",
      initializeMs,
      resourcesMs,
      resourceCount: resources.result.resources.length,
    };
  } finally {
    child.kill();
  }
}

const results = await Promise.all([runFramedScenario(), runLineScenario()]);
console.log(JSON.stringify({ ok: true, serverPath, results }, null, 2));
