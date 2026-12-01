import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync, constants } from "node:fs";
import { join } from "node:path";

const assets = new URL("./assets/", import.meta.url);
const example = JSON.parse(readFileSync(new URL("example.json", assets)));
const patterns = {
  location: /^[a-z][a-z0-9]{1,30}$/,
  appName: /^(?!.*--)[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/,
  environmentName: /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/,
  identityName: /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/,
  registryHost: /^[a-z0-9]{5,50}\.azurecr\.io$/,
  imageReference: /^[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[0-9a-f]{64}$/,
  secretUri: /^https:\/\/[a-z][a-z0-9-]{1,22}[a-z0-9]\.vault\.azure\.net\/secrets\/[A-Za-z0-9-]+(?:\/[0-9a-fA-F]{32})?$/,
  appEnvVarName: /^[A-Za-z_][A-Za-z0-9_]{0,126}$/,
  readinessPath: /^\/[A-Za-z0-9_./-]*$/,
  livenessPath: /^\/[A-Za-z0-9_./-]*$/,
};

function prepare() {
  // The working directory identifies the application. Never resolve output against the plugin.
  const root = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim());
  if (realpathSync(".") !== root) throw Error("Run from the target application Git root.");
  const dir = process.argv[2] ?? "infra-container-app";
  if (process.argv.length > 3 || !/^[a-z][a-z0-9-]{0,62}$/.test(dir)) throw Error("Choose one new directory name at the Git root.");
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8" }).split("\0");
  if (files.some(f => /\.(?:tf|tf\.json|tfvars|tfvars\.json)$|(?:^|\/)terragrunt\.hcl$/i.test(f))) throw Error("Terraform project detected. Use its existing IaC workflow.");
  const input = JSON.parse(readFileSync(0, "utf8"));
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Expected a JSON object.");
  if (Object.keys(input).some(k => !Object.hasOwn(example, k))) throw Error("Unknown input key.");
  const missing = Object.keys(example).filter(k => !Object.hasOwn(input, k));
  if (missing.length) throw Error("Missing parameters: " + missing.join(", "));
  for (const [key, pattern] of Object.entries(patterns)) {
    if (typeof input[key] !== "string" || !pattern.test(input[key]) || /[\r\n]/.test(input[key])) throw Error("Invalid parameter: " + key);
  }
  if (input.appEnvVarName.toUpperCase() === "APPLICATIONINSIGHTS_CONNECTION_STRING") throw Error("Reserved monitoring variable.");
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535 || typeof input.externalIngress !== "boolean") throw Error("Invalid port or ingress setting.");
  execFileSync("bicep", ["--version"], {stdio:"inherit"});
  const target = join(root, dir);
  mkdirSync(target); // Exclusive creation also rejects an existing symlink.
  copyFileSync(new URL("main.bicep", assets), join(target,"main.bicep"), constants.COPYFILE_EXCL);
  const params = Object.keys(example).map(k => "param " + k + " = " + (typeof input[k] === "string" ? "'" + input[k] + "'" : input[k]));
  writeFileSync(join(target,"dev.bicepparam"), ["using './main.bicep'", "", ...params, ""].join("\n"), {flag:"wx"});
  for (const args of [["lint","main.bicep","--no-restore"],["build","main.bicep","--no-restore","--stdout"],["build-params","dev.bicepparam","--no-restore","--stdout"]]) {
    const p = spawnSync("bicep", args, {cwd:target, stdio:["ignore","ignore","pipe"],encoding:"utf8"});
    if (p.stderr) process.stderr.write(p.stderr);
    if (p.error || p.status !== 0 || /\bwarning\b/i.test(p.stderr ?? "")) throw Error("Validation stopped at bicep " + args[0] + ". Inspect the draft in " + dir);
  }
  console.log("Validated " + dir + "/main.bicep and " + dir + "/dev.bicepparam");
}

try { prepare(); } catch (err) { console.error(err.message); process.exitCode = 1; }
