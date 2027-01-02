/**
 * Builds the app and runs its tests in a simulator, on a Mac with Xcode: the "iPhone app" workflow
 * runs it, and so can you.
 *
 *   node scripts/xcode-test.ts [--device=max|medium|ipad] [--pictures] [--once | --short] [-only-testing:... | -skip-testing:...]
 *
 * In GitHub Actions a failure is also written as an annotation, so it is read beside the change.
 * `--pictures` writes what the UI tests photographed to `screenshots/`. The device is a plain
 * iPhone, or one of the three the App Store takes its pictures from. `--once` does not try a failed
 * test again, for one whose answer is the same each time. `--short` gives each test five minutes.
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

const MODELS: Record<string, RegExp> = {
  max: /^iPhone \d+ Pro Max$/,
  medium: /^iPhone \d+$/,
  ipad: /^iPad Pro 13-inch/,
};
const asked = process.argv.find((argument) => argument.startsWith("--device="))?.slice(9);
const MODEL = asked ? MODELS[asked] : /^iPhone \d+$/;

/** What Apple asks of a picture in the App Store, in pixels, and where each size is put. */
const STORE: Record<string, { directory: string; size: string }> = {
  max: { directory: "store/large", size: "1320x2868" },
  medium: { directory: "store/medium", size: "1206x2622" },
  ipad: { directory: "store/ipad", size: "2064x2752" },
};

/** The newest of that model, with the newest iOS that has it: a phone of its own kind may have an iOS to itself. */
function simulator(): Device {
  if (!MODEL) throw new Error(`No device is called ${asked}: say max, medium or ipad`);
  const { devices } = JSON.parse(xcrun("simctl", "list", "devices", "available", "-j")) as {
    devices: Record<string, Device[]>;
  };
  const byNumber = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });
  const runtimes = Object.keys(devices).filter((runtime) => runtime.includes("iOS"));
  for (const runtime of runtimes.sort(byNumber)) {
    const found = (devices[runtime] ?? []).filter(({ name }) => MODEL.test(name));
    const device = found.sort((a, b) => byNumber(a.name, b.name))[0];
    if (!device) continue;
    console.log(`${device.name}, ${runtime.split(".").at(-1)}`);
    return device;
  }
  const names = runtimes.map((runtime) => {
    return `${runtime}: ${(devices[runtime] ?? []).map(({ name }) => name).join(", ")}`;
  });
  throw new Error(`Xcode has no such simulator: add one in its settings\n${names.join("\n")}`);
}

function annotate(title: string, lines: string[], kind: "error" | "warning" = "error"): void {
  const text = lines.join("\n");
  console.log(`${title}\n${text}`);
  if (process.env.GITHUB_ACTIONS !== "true") return;
  // GitHub keeps 4,096 characters of an annotation, and ten annotations of a step.
  for (let from = 0; from < Math.min(text.length, 16_000); from += 4000) {
    const part = text.slice(from, from + 4000);
    const escaped = part.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
    console.log(`::${kind} title=${title}::${escaped}`);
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
    // With `--once`, a test that hangs fails and says what it found until then, before GitHub stops
    // the job.
    ...(process.argv.includes("--once")
      ? ["-test-timeouts-enabled", "YES", "-maximum-test-execution-time-allowance", "1500"]
      : ["-retry-tests-on-failure", "-test-iterations", "2"].concat(
          "-test-repetition-relaunch-enabled",
          "YES",
        )),
    // A test that hangs is stopped and named, where it would hold up all the others.
    ...(process.argv.includes("--short")
      ? ["-test-timeouts-enabled", "YES", "-default-test-execution-time-allowance", "300"]
      : []),
    ...["-parallel-testing-enabled", "NO", "CODE_SIGNING_ALLOWED=YES", "CODE_SIGN_IDENTITY=-"],
  ],
  { cwd: root, stdio: ["ignore", "pipe", "inherit"] },
);
run.stdout.on("data", (chunk: Buffer) => {
  output.push(chunk.toString());
  process.stdout.write(chunk);
});
const code = await new Promise<number | null>((done) => run.on("close", done));

const lines = output.join("").split("\n");
const old = lines.filter((line) => /\.swift:\d+:\d+: warning: .* deprecated/.test(line));
if (old.length) annotate("Apple no longer wants these", [...new Set(old)], "warning");
if (code !== 0) {
  // Not what the system writes about its own services while the app runs.
  const ours = lines.filter((line) => /(^|\s)error:/.test(line) && !/ InkAndWit\[\d+/.test(line));
  const errors = [...new Set(ours)];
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
if (code !== 0) process.exitCode = code ?? 1;

/**
 * Each picture at half its size, as JPEG: to look at, not to publish. The App Store's, `store-…`,
 * keep their size, and as JPEG have no transparency, which Apple refuses.
 */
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
    const store = name.startsWith("store-") ? STORE[asked ?? ""] : undefined;
    if (store) {
      mkdirSync(`${out}/${store.directory}`, { recursive: true });
      const file = `${raw}/${exportedFileName}`;
      const said = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
      const size = [...said.toString().matchAll(/pixel\w+: (\d+)/g)].map(([, n]) => n).join("x");
      if (size !== store.size) {
        annotate("A picture Apple refuses", [`${name} is ${size}, not ${store.size}`]);
        process.exitCode = 1;
      }
    }
    execFileSync("sips", [
      ...["-s", "format", "jpeg", "-s", "formatOptions", store ? "92" : "70"],
      ...(store ? [] : asked === "ipad" ? ["-Z", "1376"] : ["--resampleWidth", "603"]),
      ...[`${raw}/${exportedFileName}`, "--out"],
      store ? `${out}/${store.directory}/${name.slice(6)}.jpg` : `${out}/${name}.jpg`,
    ]);
  }
}
