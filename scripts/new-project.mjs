import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { slug } from "../symphony/project.mjs";
import { syncProject } from "./sync-project.mjs";

const coreRoot = fileURLToPath(new URL("../", import.meta.url));
const templateRoot = join(coreRoot, "template");

// Every placeholder a template may use, written __NAME__. In Markdown keep them
// in backticks: Prettier rewrites a bare __NAME__ to **NAME**, which is never
// replaced.
export const placeholders = [
  "CORE_VERSION",
  "PROJECT_NAME",
  "PROJECT_SLUG",
  "REPO",
  "OWNER",
  "DATE",
  "INFRASTRUCTURE",
];

// Hosting providers with a guide in the core's infrastructure/ directory. A
// project picks one with --infrastructure, or later in project.yaml.
export const infrastructureProviders = ["dokploy", "aws"];

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? listFiles(path) : [path];
    }),
  );
  return files.flat();
}

async function isEmptyOrMissing(directory) {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
}

export async function createProject(target, values) {
  for (const key of ["name", "repo", "owner"])
    if (!values[key]) throw new Error(`Missing required option: ${key}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(values.repo))
    throw new Error("--repo must look like owner/name");
  const provider = values.infrastructure ?? null;
  if (provider !== null && !infrastructureProviders.includes(provider))
    throw new Error(
      `--infrastructure must be one of: ${infrastructureProviders.join(", ")}`,
    );
  const destination = resolve(target);
  if (!(await isEmptyOrMissing(destination)))
    throw new Error(`Target directory is not empty: ${destination}`);

  const version = (await readFile(join(coreRoot, "VERSION"), "utf8")).trim();
  const replacements = {
    __CORE_VERSION__: version,
    __PROJECT_NAME__: values.name,
    __PROJECT_SLUG__: slug(values.name) || "project",
    __REPO__: values.repo,
    __OWNER__: values.owner,
    __DATE__: values.date ?? new Date().toISOString().slice(0, 10),
    __INFRASTRUCTURE__: provider ?? "null",
  };

  const written = [];
  for (const source of await listFiles(templateRoot)) {
    const path = relative(templateRoot, source);
    let text = (await readFile(source, "utf8")).replaceAll("\r\n", "\n");
    for (const [placeholder, value] of Object.entries(replacements))
      text = text.replaceAll(placeholder, value);
    await mkdir(join(destination, path, ".."), { recursive: true });
    await writeFile(join(destination, path), text);
    written.push(path);
  }
  const synced = await syncProject(destination);
  return {
    destination,
    version,
    files: written.sort(),
    warnings: synced.warnings,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: "string" },
      repo: { type: "string" },
      owner: { type: "string" },
      infrastructure: { type: "string" },
    },
  });
  if (positionals.length !== 1) {
    console.error(
      'Usage: node scripts/new-project.mjs <target-dir> --name "My App" --repo owner/my-app --owner "Name" [--infrastructure dokploy|aws]',
    );
    process.exit(2);
  }
  try {
    const result = await createProject(positionals[0], values);
    console.log(
      `Created ${result.destination} from Project OS core ${result.version} (${result.files.length} files).`,
    );
    for (const warning of result.warnings) console.log(`warning: ${warning}`);
    console.log(
      "Next: run npm install, write memory/vision.md, then fill the TODO(owner) items.",
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
