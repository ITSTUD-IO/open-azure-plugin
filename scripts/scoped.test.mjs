import test from "node:test";
import assert from "node:assert/strict";
import { run } from "../plugins/open-azure/server/scoped.mjs";

const subscription = "00000000-0000-0000-0000-000000000001";
const a = { subscription, resourceGroup: "dev" };
const group = "/subscriptions/" + subscription + "/resourceGroups/dev";
const root =
  "https://management.azure.com" + group + "/resources?api-version=2021-04-01";
const row = {
  id: group + "/providers/Microsoft.App/containerApps/web",
  name: "web",
  location: "eastus",
  type: "Microsoft.App/containerApps",
};
function mock(...responses) {
  const calls = [];
  return {
    calls,
    reader: async () => async (url) => {
      calls.push(url);
      const response = responses.shift();
      if (response instanceof Error) throw response;
      assert.ok(response);
      return response;
    },
  };
}
test("explicit scope required before authentication", async () => {
  for (const args of [
    {},
    { subscription: "default" },
    { ...a, resourceGroup: "../prod" },
    { ...a, url: "http://other" },
  ])
    await assert.rejects(
      run("scoped_inventory", args, () => assert.fail()),
      /invalid scope/,
    );
});
test("pagination, filtering, empty and forbidden", async () => {
  const next = root + "&$skiptoken=abc";
  const m = mock(
    { value: [row], nextLink: next },
    { value: [{ ...row, location: "westus" }] },
  );
  const result = await run(
    "scoped_inventory",
    { ...a, location: "eastus" },
    m.reader,
  );
  assert.deepEqual(m.calls, [root, next]);
  assert.deepEqual(result, { status: "complete", rows: [row] });
  const empty = mock({ value: [] });
  assert.equal(
    (await run("scoped_inventory", { subscription }, empty.reader)).status,
    "empty",
  );
  assert.deepEqual(empty.calls, [
    "https://management.azure.com/subscriptions/" +
      subscription +
      "/resources?api-version=2021-04-01",
  ]);
  const denied = Object.assign(Error(), { status: 403 });
  assert.equal(
    (await run("scoped_inventory", a, mock(denied).reader)).status,
    "unauthorized",
  );
  assert.equal(
    (
      await run(
        "scoped_inventory",
        a,
        mock({ value: [row], nextLink: next }, denied).reader,
      )
    ).status,
    "partial",
  );
});
test("reject foreign origin, group or filter on continuation before sending", async () => {
  for (const next of [
    root.replace("dev", "prod"),
    root.replace("management.azure.com", "example.org"),
    root + "&$filter=true",
  ]) {
    const m = mock({ value: [row], nextLink: next });
    assert.equal(
      (await run("scoped_inventory", a, m.reader)).status,
      "partial",
    );
    assert.deepEqual(m.calls, [root]);
  }
});
test("fixed app paths, independent coverage and projected events", async () => {
  const id = row.id,
    rev = id + "/revisions/web--a";
  const m = mock(
    {
      id,
      properties: {
        environmentId: "/other",
        latestRevisionName: "new",
        latestReadyRevisionName: "old",
      },
    },
    {
      value: [
        {
          id: rev,
          name: "web--a",
          properties: { active: true, template: { secret: "hidden" } },
        },
      ],
    },
    {
      value: [
        {
          id: rev + "/replicas/pod",
          name: "pod",
          properties: { containers: [{ name: "web", ready: false }] },
        },
      ],
    },
    {
      value: [
        {
          resourceId: id,
          eventTimestamp: "t",
          caller: "hidden",
          properties: { message: "hidden" },
        },
      ],
    },
  );
  const result = await run(
    "container_app_diagnosis",
    { ...a, app: "web", environment: "prod", revision: "web--a", events: true },
    m.reader,
  );
  assert.equal(
    result.observations.environment.status,
    "outside-confirmed-target",
  );
  assert.equal(result.findings.length, 2);
  assert.equal(m.calls.length, 4);
  assert.deepEqual(
    m.calls.slice(0, 3).map((url) => new URL(url).pathname),
    [id, id + "/revisions", rev + "/replicas"],
  );
  assert.ok(
    new URL(m.calls[3]).searchParams
      .get("$filter")
      .endsWith("resourceUri eq '" + id + "'"),
  );
  assert.ok(!JSON.stringify(result).includes("hidden"));
});
