/**
 * Builds the app and runs its tests in a simulator, on a Mac with Xcode: the "iPhone app" workflow
 * runs it, and so can you.
 *
 *   node scripts/xcode-test.ts [--pictures] [-only-testing:... | -skip-testing:...]
 *
 * In GitHub Actions a failure is also written as an annotation, so it is read beside the change.
 * `--pictures` writes what the UI tests photographed to `screenshots/`.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const RESULT = `${root}DerivedData/tests.xcresult`;
const xcrun = (...args: string[]) =>
  execFileSync("xcrun", args, { encoding: "utf8", maxBuffer: 1 << 28 });

interface Device {
  name: string;
  udid: string;
}

/** The newest plain iPhone of the newest iOS this Xcode has. */
function simulator(): Device {
  const { devices } = JSON.parse(xcrun("simctl", "list", "devices", "available", "-j")) as {
    devices: Record<string, Device[]>;
  };
  const newest = Object.keys(devices)
    .filter((runtime) => runtime.includes("iOS") && devices[runtime]?.length)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  const phones = (devices[newest ?? ""] ?? []).filter(({ name }) => /^iPhone \d+$/.test(name));
  const phone = phones.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })).at(-1);
  if (!phone) throw new Error("Xcode has no iPhone simulator: add one in its settings");
  return phone;
}

function annotate(title: string, lines: string[]): void {
  const text = lines.join("\n").slice(0, 60_000);
  console.log(`${title}\n${text}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    const escaped = text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
    console.log(`::error title=${title}::${escaped}`);
  }
}

interface TestNode {
  name: string;
  nodeType: string;
  result?: string;
  children?: TestNode[];
}

/** What failed, under the name of its test. */
function failures(nodes: TestNode[], test = ""): string[] {
  return nodes.flatMap((node) => {
    const name = node.nodeType === "Test Case" ? node.name : test;
    const own = node.nodeType === "Failure Message" ? [`${name}: ${node.name}`] : [];
    return [...own, ...failures(node.children ?? [], name)];
  });
}

process.on("uncaughtException", (error) => {
  annotate("The tests did not run", [String(error.stack ?? error)]);
  process.exit(1);
});

const phone = simulator();
console.log(`Testing on ${phone.name}`);
// Started before its tests, to put away the keyboard's one-time introduction, which covers the keys.
xcrun("simctl", "bootstatus", phone.udid, "-b");
xcrun(
  ...["simctl", "spawn", phone.udid, "defaults", "write", "com.apple.keyboard.preferences"],
  ...["DidShowContinuousPathIntroduction", "-bool", "true"],
);
rmSync(RESULT, { recursive: true, force: true });

const output: string[] = [];
const run = spawn(
  "xcodebuild",
  [
    "test",
    ...["-project", "InkAndWit.xcodeproj", "-scheme", "InkAndWit"],
    ...["-destination", `id=${phone.udid}`],
    ...["-derivedDataPath", "DerivedData", "-resultBundlePath", RESULT],
    ...process.argv.filter((argument) => /^-(only|skip)-testing:/.test(argument)),
    // Once more for a test that failed, in an app started anew: a hosted Mac now and then stops
    // answering for a minute, in a screenshot or a press. What is broken fails both times.
    ...[
      "-retry-tests-on-failure",
      "-test-iterations",
      "2",
      "-test-repetition-relaunch-enabled",
      "YES",
    ],
    ...["-parallel-testing-enabled", "NO", "CODE_SIGNING_ALLOWED=YES", "CODE_SIGN_IDENTITY=-"],
  ],
  { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
);
run.stdout.on("data", (chunk: Buffer) => {
  output.push(chunk.toString());
  process.stdout.write(chunk);
});
const code = await new Promise<number | null>((done) => run.on("close", done));

if (code !== 0) {
  const lines = output.join("").split("\n");
  const errors = [...new Set(lines.filter((line) => /(^|\s)error:/.test(line)))];
  annotate("The build or its tests failed", errors.length ? errors : lines.slice(-40));
}
try {
  const { testNodes } = JSON.parse(
    xcrun("xcresulttool", "get", "test-results", "tests", "--path", RESULT, "--compact"),
  ) as { testNodes: TestNode[] };
  const failed = failures(testNodes);
  if (code !== 0 && failed.length) annotate("Tests that failed", failed);
  if (process.argv.includes("--pictures")) pictures();
} catch (error) {
  console.log(`No test results to read: ${error}`);
}
process.exitCode = code ?? 1;

/** Each picture at half its size, as JPEG: to look at, not to publish. */
function pictures(): void {
  const raw = `${root}DerivedData/attachments`;
  const out = `${root}screenshots`;
  rmSync(raw, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  xcrun("xcresulttool", "export", "attachments", "--path", RESULT, "--output-path", raw);
  const manifest = JSON.parse(readFileSync(`${raw}/manifest.json`, "utf8")) as {
    attachments: { exportedFileName: string; suggestedHumanReadableName: string }[];
  }[];
  for (const { exportedFileName, suggestedHumanReadableName } of manifest.flatMap(
    ({ attachments }) => attachments,
  )) {
    // "reading-light_0_<uuid>.png"; what XCTest attaches by itself has other names.
    const name = /^([a-z-]+)_\d+_[\w-]+\.png$/.exec(suggestedHumanReadableName)?.[1];
    if (!name) continue;
    execFileSync("sips", [
      ...["-s", "format", "jpeg", "-s", "formatOptions", "70", "--resampleWidth", "603"],
      ...[`${raw}/${exportedFileName}`, "--out", `${out}/${name}.jpg`],
    ]);
  }
}
