import "server-only";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);

function ffmpegPath(): string | null {
  try { return require("ffmpeg-static") as string; } catch { return null; }
}

/**
 * Re-encodes audio (or the audio track of a video) to mono MP3 at `kbps`.
 * Speech sounds the same at 64 kbps mono and takes a fraction of the space.
 * Returns null if ffmpeg isn't available or the conversion fails, so callers can keep the original.
 */
export async function toSpeechMp3(input: Uint8Array, kbps = 64): Promise<Uint8Array | null> {
  const bin = ffmpegPath();
  if (!bin) return null;
  const dir = await mkdtemp(join(tmpdir(), "bmg-"));
  const src = join(dir, "in"), out = join(dir, "out.mp3");
  try {
    await writeFile(src, input);
    await new Promise<void>((resolve, reject) => {
      const p = spawn(bin, ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", "44100",
        "-codec:a", "libmp3lame", "-b:a", `${kbps}k`, out]);
      let err = "";
      p.stderr.on("data", (d) => (err += d));
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.slice(0, 300) || `ffmpeg exited ${code}`))));
    });
    return new Uint8Array(await readFile(out));
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
