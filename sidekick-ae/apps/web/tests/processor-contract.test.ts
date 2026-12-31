import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SAFETY_LIMITS, ingestOutputSchema, quarantineOutputSchema } from "@/lib/contracts";

const processorDir = path.resolve(__dirname, "../../processor");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

function cli(...args: string[]) {
  const run = spawnSync("python3", ["-m", "sidekick_processor.cli", ...args], { cwd: processorDir, encoding: "utf8" });
  return { status: run.status, json: JSON.parse(run.stdout) };
}

describe.skipIf(!hasFfmpeg)("processor (Python) output matches the job contracts (TypeScript)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sidekick-contract-"));

  it("INGEST output for a real clip parses as ingestOutputSchema", () => {
    const clip = path.join(dir, "clip.mp4");
    execFileSync("ffmpeg", [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30000/1001",
      "-f", "lavfi", "-i", "sine=f=440:r=48000",
      "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", clip,
    ]);
    const { status, json } = cli("probe", clip);
    expect(status).toBe(0);
    const output = ingestOutputSchema.strict().parse(json.output);
    expect(output).toMatchObject({ isVfr: false, fpsNum: 30000, fpsDen: 1001, durationFrames: 30 });
  });

  it("a rejected file produces quarantineOutputSchema", () => {
    const playlist = path.join(dir, "playlist.m3u8");
    writeFileSync(playlist, "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n/etc/hostname\n#EXT-X-ENDLIST\n");
    const { status, json } = cli("probe", playlist);
    expect(status).toBe(3);
    expect(quarantineOutputSchema.strict().parse(json).quarantined).toBe(true);
  });

  it("the processor's default limits equal DEFAULT_SAFETY_LIMITS", () => {
    const script =
      "import dataclasses, json; from sidekick_processor.limits import SafetyLimits as S;" +
      "print(json.dumps(dataclasses.asdict(S.from_json(json.loads(input())))) + '\\n' + json.dumps(dataclasses.asdict(S())))";
    const out = execFileSync("python3", ["-c", script], {
      cwd: processorDir,
      input: JSON.stringify(DEFAULT_SAFETY_LIMITS) + "\n",
      encoding: "utf8",
    });
    const [fromWeb, pythonDefaults] = out.trim().split("\n").map((line) => JSON.parse(line));
    expect(fromWeb).toEqual(pythonDefaults);
  });
});
