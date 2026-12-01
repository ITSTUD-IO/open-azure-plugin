import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const skill = new URL("../plugins/open-azure/skills/prepare-container-app/", import.meta.url);
const fixture = JSON.parse(readFileSync(new URL("assets/example.json", skill)));
test("prepare reviewable files in an application repo, validate locally and preserve existing files", t => {
  const cwd = mkdtempSync(join(tmpdir(), "container-app-offline-"));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  execFileSync("git", ["init", "--quiet"], {cwd});
  writeFileSync(join(cwd,"Dockerfile"), "FROM scratch\n");
  const run = (params, dir) => spawnSync(process.execPath,[fileURLToPath(new URL("scaffold.mjs",skill)),dir],{
    cwd, encoding:"utf8", input:JSON.stringify(params)
  });
  const {imageReference, ...missing} = fixture;
  assert.match(run(missing,"draft").stderr,/Missing parameters: imageReference/);
  assert.deepEqual(readdirSync(cwd).sort(),[".git","Dockerfile"]);
  const result=run(fixture,"draft");
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Validated draft/);
  const params=readFileSync(join(cwd,"draft","dev.bicepparam"),"utf8");
  assert.ok(params.includes(imageReference));
  assert.deepEqual(readdirSync(join(cwd,"draft")).sort(),["dev.bicepparam","main.bicep"]);
  assert.match(run({...fixture,port:9090},"draft").stderr,/EEXIST/);
  assert.equal(readFileSync(join(cwd,"draft","dev.bicepparam"),"utf8"),params);
  writeFileSync(join(cwd,"main.tf"),"");
  assert.match(run(fixture,"another").stderr,/Terraform project detected/);
  assert.equal(readFileSync(join(cwd,"Dockerfile"),"utf8"),"FROM scratch\n");
});
