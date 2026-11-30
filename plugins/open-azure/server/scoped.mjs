import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const arm = "https://management.azure.com";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const name = /^[a-z0-9][a-z0-9-]{0,95}$/i;
const group = /^[\p{L}\p{N}_(). -]{1,90}$/u;
const string = { type: "string", minLength: 1 };
function tool(name, description, keys, required) {
  return {
    name,
    description,
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required,
      properties: Object.fromEntries(
        keys.map((k) => [k, k === "events" ? { type: "boolean" } : string]),
      ),
    },
  };
}
const inventory = tool(
  "scoped_inventory",
  "List visible resources in one confirmed subscription or group. Optional exact type and location filters.",
  ["subscription", "resourceGroup", "resourceType", "location"],
  ["subscription"],
);
const diagnosis = tool(
  "container_app_diagnosis",
  "Inspect one app. Optional revision selects replicas. Optional events reads at most 20 activity records from the last hour.",
  ["subscription", "resourceGroup", "app", "revision", "environment", "events"],
  ["subscription", "resourceGroup", "app"],
);
const catalog = [inventory, diagnosis];
const same = (a, b) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const fields = (obj, keys) =>
  Object.fromEntries(
    keys
      .filter((k) => ["boolean", "string", "number"].includes(typeof obj?.[k]))
      .map((k) => [k, obj[k]]),
  );
function validate(spec, a) {
  if (
    !a ||
    typeof a !== "object" ||
    spec.inputSchema.required.some((k) => !Object.hasOwn(a, k)) ||
    Object.keys(a).some(
      (k) => !Object.hasOwn(spec.inputSchema.properties, k),
    ) ||
    !uuid.test(a.subscription) ||
    Object.entries(a).some(([k, v]) =>
      k === "events"
        ? typeof v !== "boolean"
        : typeof v !== "string" || !v || v.length > 200,
    ) ||
    ("resourceGroup" in a &&
      (!group.test(a.resourceGroup) || a.resourceGroup.endsWith("."))) ||
    ["app", "environment", "revision"].some((k) => k in a && !name.test(a[k]))
  )
    throw Error("invalid scope");
}
function containerStatus(container, includeReadiness) {
  const status = {};
  if (typeof container.name === "string" && name.test(container.name))
    status.name = container.name;
  if (["Running", "Terminated", "Waiting"].includes(container.runningState))
    status.runningState = container.runningState;
  if (
    Number.isInteger(container.restartCount) &&
    container.restartCount >= 0 &&
    container.restartCount <= 2147483647
  )
    status.restartCount = container.restartCount;
  if (typeof container.started === "boolean")
    status.started = container.started;
  if (includeReadiness && typeof container.ready === "boolean")
    status.ready = container.ready;
  return status;
}

async function liveReader(subscription) {
  const argv = [
    "account",
    "get-access-token",
    "--subscription",
    subscription,
    "--resource",
    arm + "/",
    "--query",
    "accessToken",
    "-o",
    "tsv",
    "--only-show-errors",
  ];
  const win = process.platform === "win32";
  const { stdout } = await promisify(execFile)(
    win ? "cmd.exe" : "az",
    win ? ["/d", "/c", "az.cmd", ...argv] : argv,
    { timeout: 20000, windowsHide: true },
  );
  return async (url) => {
    const res = await fetch(url, {
      redirect: "error",
      headers: { Authorization: "Bearer " + stdout.trim() },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw Object.assign(Error(), { status: res.status });
    return res.json();
  };
}
function failure(e) {
  return [401, 403].includes(e.status)
    ? "unauthorized"
    : e.status === 404
      ? "missing-or-invisible"
      : "unavailable";
}
async function page(read, url, project, max = 200) {
  const rows = [],
    seen = new Set();
  try {
    const initial = new URL(url);
    for (let i = 0; i < 10; i++) {
      if (seen.has(url)) break;
      seen.add(url);
      const data = await read(url);
      if (!Array.isArray(data.value)) throw Error();
      for (const item of data.value) {
        const row = project(item);
        if (row) {
          if (rows.length === max) return { status: "partial", rows };
          rows.push(row);
        }
      }
      if (!data.nextLink)
        return { status: rows.length ? "complete" : "empty", rows };
      const next = new URL(data.nextLink);
      if (
        next.origin !== arm ||
        next.username ||
        next.password ||
        next.pathname !== initial.pathname ||
        [...initial.searchParams].some(
          ([k, v]) =>
            next.searchParams.getAll(k).length !== 1 ||
            next.searchParams.get(k) !== v,
        ) ||
        [...next.searchParams.keys()].some(
          (k) =>
            !initial.searchParams.has(k) &&
            !["$skiptoken", "skiptoken", "$skip"].includes(k.toLowerCase()),
        )
      )
        break;
      url = next.href;
    }
    return { status: "partial", rows };
  } catch (e) {
    return {
      status: seen.size > 1 || rows.length ? "partial" : failure(e),
      reason: failure(e),
      rows,
    };
  }
}
async function one(read, id, project) {
  try {
    const obj = await read(arm + id + "?api-version=2025-01-01");
    if (!same(obj.id, id) || !obj.properties) throw Error();
    return { status: "observed", ...project(obj.properties) };
  } catch (e) {
    return { status: failure(e) };
  }
}
export async function run(which, a, reader = liveReader) {
  const spec = catalog.find((t) => t.name === which);
  if (!spec) throw Error();
  validate(spec, a);
  const read = await reader(a.subscription);
  const sub = "/subscriptions/" + a.subscription;
  const scope =
    sub + (a.resourceGroup ? "/resourceGroups/" + a.resourceGroup : "");
  if (spec === inventory)
    return page(
      read,
      arm + encodeURI(scope) + "/resources?api-version=2021-04-01",
      (r) => {
        if (
          typeof r.id !== "string" ||
          !r.name ||
          !r.type ||
          !r.id.toLowerCase().startsWith((scope + "/").toLowerCase())
        )
          throw Error();
        if (
          (a.resourceType && !same(r.type, a.resourceType)) ||
          (a.location && !same(r.location, a.location))
        )
          return;
        return fields(r, ["id", "name", "type", "location"]);
      },
    );
  const id = scope + "/providers/Microsoft.App/containerApps/" + a.app;
  const app = await one(read, id, (p) =>
    fields(p, [
      "environmentId",
      "managedEnvironmentId",
      "provisioningState",
      "runningStatus",
      "latestRevisionName",
      "latestReadyRevisionName",
    ]),
  );
  const observations = { app };
  const findings = [];
  if (app.status !== "observed") return { observations, findings };
  if (a.environment) {
    const env =
      scope + "/providers/Microsoft.App/managedEnvironments/" + a.environment;
    observations.environment = same(
      app.environmentId ?? app.managedEnvironmentId,
      env,
    )
      ? await one(read, env, (p) => fields(p, ["provisioningState"]))
      : { status: "outside-confirmed-target" };
  }
  function children(path, project) {
    return page(
      read,
      arm + encodeURI(path) + "?api-version=2025-01-01",
      (r) => {
        if (
          typeof r.name !== "string" ||
          !name.test(r.name) ||
          !same(r.id, path + "/" + r.name) ||
          !r.properties
        )
          throw Error();
        return { name: r.name, ...project(r.properties) };
      },
    );
  }
  observations.revisions = await children(id + "/revisions", (p) =>
    fields(p, [
      "active",
      "healthState",
      "runningState",
      "provisioningState",
      "replicas",
      "createdTime",
    ]),
  );
  if (a.revision)
    observations.replicas = await children(
      id + "/revisions/" + a.revision + "/replicas",
      (p) => ({
        ...(["Running", "NotRunning", "Unknown"].includes(p.runningState)
          ? { runningState: p.runningState }
          : {}),
        containers: (p.containers ?? []).map((c) => containerStatus(c, true)),
        initContainers: (p.initContainers ?? []).map((c) =>
          containerStatus(c, false),
        ),
      }),
    );
  if (a.events) {
    const since = new Date(Date.now() - 3600000).toISOString();
    const query = new URLSearchParams({
      "api-version": "2015-04-01",
      $select: "resourceId,eventTimestamp,level,operationName,status",
      $filter: `eventTimestamp ge '${since}' and eventTimestamp le '${new Date().toISOString()}' and resourceUri eq '${id}'`,
    });
    observations.events = await page(
      read,
      arm +
        sub +
        "/providers/Microsoft.Insights/eventtypes/management/values?" +
        query,
      (r) => {
        if (!same(r.resourceId, id)) throw Error();
        return {
          ...fields(r, ["eventTimestamp", "level"]),
          ...fields(
            { operation: r.operationName?.value, status: r.status?.value },
            ["operation", "status"],
          ),
        };
      },
      20,
    );
  }
  if (app.provisioningState === "Failed" && !app.latestReadyRevisionName)
    findings.push(
      "App provisioning reports Failed. Azure returned no latest ready revision name.",
    );
  if (
    observations.replicas?.rows.some((r) =>
      r.initContainers.some((c) => c.runningState === "Waiting"),
    )
  )
    findings.push(
      "At least one init container in the selected revision reports Waiting.",
    );
  if (
    app.latestRevisionName &&
    app.latestReadyRevisionName &&
    !same(app.latestRevisionName, app.latestReadyRevisionName)
  )
    findings.push(
      "Latest and latest-ready revisions differ. Check revision health and rollout timing.",
    );
  if (
    observations.replicas?.rows.some((r) =>
      r.containers.some((c) => c.ready === false),
    )
  )
    findings.push(
      "At least one observed container reports ready=false. The cause is undetermined.",
    );
  return { observations, findings };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for await (const line of createInterface({ input: process.stdin })) {
    let req;
    try {
      req = JSON.parse(line);
      if (req.id === undefined) continue;
      let result;
      if (req.method === "initialize")
        result = {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "scoped-azure", version: "1.0.0" },
        };
      else if (req.method === "ping") result = {};
      else if (req.method === "tools/list") result = { tools: catalog };
      else if (req.method === "tools/call") {
        try {
          result = {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  await run(req.params.name, req.params.arguments),
                ),
              },
            ],
          };
        } catch {
          result = {
            isError: true,
            content: [
              {
                type: "text",
                text: "Invalid request or scoped Azure CLI authentication unavailable.",
              },
            ],
          };
        }
      } else throw Error();
      console.log(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }));
    } catch {
      console.log(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req?.id ?? null,
          error: { code: -32601, message: "Unsupported request" },
        }),
      );
    }
  }
}
