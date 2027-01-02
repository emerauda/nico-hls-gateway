// notices.mjs: makes the clips server/video/notice/<why>.ts. When a Niconico video cannot be played the player shows one of them,
// which says why; tv-video.mjs names them (MADE). 10 s, silent, one piece each.
//   node tools/notices.mjs <chrome> <ffmpeg> <an empty folder for the pictures> [only this one]
// The texts stand here, and in other words of the same meaning on the page.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MADE } from "../server/tv-video.mjs";

const TEXTS = {
  gone: ["この動画は、削除されたか、見つかりません", "This video has been deleted or does not exist"],
  private: ["この動画は、いまは公開されていません", "This video is not public at the moment"],
  sensitive: ["センシティブな動画は、ログインが必要なので流せません", "Sensitive videos need a Niconico account and cannot be played here"],
  member: ["チャンネル会員限定の動画なので、流せません", "This video is for channel members only"],
  premium: ["プレミアム会員限定の動画なので、流せません", "This video is for Niconico Premium members only"],
  paid: ["有料の動画なので、流せません", "This video has to be paid for on Niconico"],
  region: ["見られる国が限られた動画なので、流せません", "This video is limited to certain countries"],
  site: ["ニコニコから返事がありません。少し待って、もう一度貼ってください", "Niconico is not answering. Please wait a moment and paste it again"],
  expired: ["この URL は使えなくなりました。ニコニコの URL から、もう一度やり直してください", "This address no longer works. Please start again from the Niconico address"],
  none: ["この動画は、ここでは流せません", "This video cannot be played here"],
  busy: ["いまは混み合っています。10 分ほど待ってから、もう一度試してください", "Too many videos are being asked for. Please try again in about 10 minutes"],
};
const [chrome, ffmpeg, folder, only] = process.argv.slice(2);
if (!folder) { console.error("which Chrome, which ffmpeg, which folder?"); process.exit(2); }
const dir = path.resolve(folder);
const out = path.join(import.meta.dirname, "..", "server", "video", "notice");
if (MADE.join() !== Object.keys(TEXTS).join()) throw new Error("not the same as MADE in tv-video.mjs");
for (const x of [dir, out]) fs.mkdirSync(x, { recursive: true });
for (const [why, [ja, en]] of Object.entries(TEXTS)) {
  if (only && why !== only) continue;
  const page = path.join(dir, why + ".html"), png = path.join(dir, why + ".png"), ts = path.join(out, why + ".ts");
  fs.writeFileSync(page, `<!DOCTYPE html><meta charset="utf-8"><style>
body{margin:0;width:1280px;height:720px;box-sizing:border-box;padding:0 120px;display:flex;flex-direction:column;justify-content:center;gap:34px;overflow:hidden;color:#f3f7ff;
 background:radial-gradient(ellipse 65% 60% at 8% 0,#112a37,transparent),radial-gradient(ellipse 70% 70% at 92% 0,#1a2254,transparent),#080f1c;font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans CJK JP",sans-serif}
p{margin:0;text-wrap:balance;word-break:auto-phrase;line-break:strict}
.ja{font-size:50px;font-weight:700;line-height:1.5}.en{font-size:31px;font-weight:600;line-height:1.45;color:#aabbd2}
i{width:74px;height:6px;border-radius:3px;background:#ffd38b}
</style><i></i><p class="ja" lang="ja">${ja}</p><p class="en" lang="en">${en}</p>`);
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--user-data-dir=" + path.join(dir, "profile"), "--window-size=1280,720", "--virtual-time-budget=3000", "--screenshot=" + png, pathToFileURL(page).href], { stdio: "ignore" });
  execFileSync(ffmpeg, ["-v", "error", "-y", "-loop", "1", "-framerate", "30", "-i", png, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "10", "-vf", "scale=1280:720,format=yuv420p",
    "-c:v", "libx264", "-profile:v", "main", "-preset", "veryslow", "-tune", "stillimage", "-crf", "24", "-g", "300", "-keyint_min", "300", "-c:a", "aac", "-b:a", "64k", "-map_metadata", "-1", "-f", "mpegts", ts]);
  console.log(why.padEnd(10), fs.statSync(ts).size, "bytes");
}
