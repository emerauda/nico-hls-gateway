#!/usr/bin/env node
// tv-video (Node.js 20.19 or later, no packages): Niconico videos for the video players of VRChat.
//
// VRChat cannot play them by itself: picture and sound are two streams (its yt-dlp takes the picture only), and the lists and the
// two keys want a cookie that the player does not have. So this program asks the site like any viewer without an account, keeps the
// lists and keys in memory and gives them out under an address of our own. Picture and sound do not pass through here: the player
// of every viewer gets them from the site. Only a few channels have even those sent to nobody but the holder of the cookie: such a video is
// refused, or, with TV_VIDEO_RELAY=on, its pieces are fetched here and passed on (class Relay).
//
// It may have other programs beside it on its server, and they come first: everything that is passed on leaves at a limited speed, all of it
// together, and there is an end to what this program can take of the memory, and to what it can move in a day.
//
// What it answers, behind nginx:
//   GET  /v/<video>.<hour>.<signature>/<file>   one video, for everybody who has the address:
//        play.m3u8       the address that is pasted into VRChat. VRChat hands it to a yt-dlp, which has to name exactly one address:
//                        a list of one line does that, and leads to main.m3u8. (With the real master list the yt-dlp of VRChat names
//                        the picture without the sound, and the one of VRCVideoCacher names two.)
//        main.m3u8       the master list: one picture, one sound; or, when there is nothing to play, a short clip that says why
//        v.m3u8 a.m3u8   the lists as the site made them, only the address of the key is ours
//        v.key a.key     16 bytes each
//        v.<look>.m3u8, v.<look>.key, v.<look>.<n>.cmfv, and the same with a: of a video that is passed on. Every look at the site
//                        brings another key and other pieces, and what belongs together has to stay together
//        The address is a permit for one video until a full hour, and the signature keeps anybody from making one up. Nothing is
//        stored about it: it goes on working after a restart, and on a second server that has the same secret. Only the pieces that are
//        passed on belong to one look, which is in memory: after a restart, or on another server, such a video has to be loaded anew.
//   GET  /w/<key>/<file>   the same for a world into whose player somebody pastes an address of the site, see class World
//   GET  /w/open/<file>    with TV_VIDEO_OPEN=on: for the worlds of other people, which cannot have a key that stays one. With looks of their own,
//                        and never with pieces that are passed on
//        sm9.m3u8        in both of them: this one video, for a list that is written when a world is built. It is looked for when it is played
//   POST /make           {"text": "<what was pasted>", "token": "<from Turnstile>"} -> title, length, quality, the address for VRChat and
//                        until when it works, or why there is none. For the page, which is open to everybody; see class Check
//   GET  /status.json    is this service well, and the site? For the page, and for whoever watches over it from outside
//   GET  /status         counts, for people on this server
//
// Players may be given another name than the one of the page: with TV_VIDEO_MEDIA=https://<name> every address that is handed out, and every
// one in a list, leads there. So the page can stand behind a proxy that must not carry films (Cloudflare's, unless one pays for that).
//
// The site can see who asks: with TV_VIDEO_NAME=<name of the page> every request to it says "tv-video/1.1 (+https://<name>/)".
//
// What is never written to the disk: which videos, which addresses, who watches. The log has error codes only, and what is kept of
// a day (class Tally) is how often something was played, asked for or refused, and nothing else. What the addresses of a world play is kept
// in memory (/run) over a restart of this program, but not for whom.
// If the site answers in a form that is not known here, that is said ("changed") and nothing is guessed.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

export const VERSION = "1.1.0";
const HOST = "(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z][a-z0-9-]*[a-z0-9]";              // a name, as tv-video-install.sh takes it
const PROGRAM = crypto.createHash("sha256").update(fs.readFileSync(import.meta.filename)).digest("hex").slice(0, 8);      // are two servers the same?
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const MIN = 60e3, HOUR = 60 * MIN;
export const set = {                   // ms where nothing else is said. The tests change some
  life: 24,                            // h: how long an address works
  grace: 10 * MIN,                     // so much later it can still begin; and whoever has begun gets to the end
  again: HOUR,                         // a viewing that begins later than this after our last look has the site asked again (deleted?)
  spare: HOUR,                         // so much longer than the video itself the site's own signatures must still hold (pauses)
  tall: 1080,                          // the highest picture that is asked for
  budget: 10e3,                        // for one look at the site, all its requests together
  step: 5e3,                           // without a byte from the site
  wait: 12e3,                          // that somebody waits for a look, or for his turn
  looks: 3,                            // looks at the same time
  many: [40, 10 * MIN, 15],            // not more than so many looks in so long, for each of those who ask (Videos.begun). The third number: of the
  few: [10, 10 * MIN, 5],              // page's, for one address of the net. few: for those there who have not passed the check of Cloudflare, if there is one
  atonce: 4,                           // looks for one address of the net that wait for their turn or are under way: nobody fills the line of all the others
  verify: 4e3,                         // that Cloudflare has for its answer
  nos: 500,                            // refusals in memory
  quiet: MIN,                          // no look at all after the site has said "too many"
  sure: MIN,                           // that a clear "no" of the site is remembered
  calm: 10 * MIN,                      // and for the worlds of others both hold for so much longer: what is gone may be in the list of a world for years
  unsure: 5e3,                         // that a failure is remembered: for those who have asked at the same moment
  known: 120,                          // names of videos in memory (one that a world has asked for has two), the ones used last
  list: 4 << 20,                       // bytes: a list that is longer (some 12 h) is not taken
  passed: 12 << 20,                    // bytes of lists in memory whose pieces are passed on, the ones used last
  held: 48 << 20,                      // bytes of such pieces in memory, those that are on their way with them,
  piece: 6 << 20,                      // the longest one (6 s) that is passed on,
  fetches: 4,                          // and how many are fetched at the same time
  speed: 12.5e6,                       // bytes in 1 s: everything that is passed on, to all of them together
  flow: [50e9, 24 * HOUR],             // not more than so many bytes fetched and passed on in so long: the page is open to everybody
  slow: 30e3,                          // a player that takes longer for one piece, or one list, is cut off
  open: 60,                            // lists that are unpacked at the same time
  world: 1,                            // another number, and the addresses in the worlds are other ones: when the old ones have got around
  half: MIN,                           // that the first half of a number is remembered
  places: 1000,                        // addresses of a world that can play something at the same time
  pause: 60,                           // s: a clip in the list of a world, when nothing is wrong with the video. With 10 s the list would run through all its
                                       // videos, and ask for each of them
  stay: 6 * HOUR,                      // that such an address goes on playing its video after the last use, on top of the video's length
  asks: [20, 10 * MIN],                // numbers that a world asks for from one address of the net; and different places that it tries
  days: 8,                             // that the counts of a day are kept: today and a week
  probe: "sm9",                        // the video that is looked at to see how the site is: one that has been there from the beginning
  check: [30 * MIN, MIN, 5 * MIN],     // when that is done: after so long without any news; so soon after a doubt; and so often until the site is well again
  media: "",                           // https://<name> that the players are given, "" = the one that was asked
  name: "",                            // of the page: the site is told that it is this one that asks. "" = it only hears which program it is
  relay: false,                        // are the pieces passed on that the site gives only to the holder of the cookie? If not, such a video is refused
  others: false,                       // may the worlds of other people ask here as well?
};
const FRONT = { "X-Frontend-Id": "6", "X-Frontend-Version": "0", "Accept-Encoding": "gzip" };
const userAgent = () => "tv-video/" + VERSION.replace(/\.\d+$/, "") + (set.name && ` (+https://${set.name}/)`);
const WWW = "https://www.nicovideo.jp", API = "https://nvapi.nicovideo.jp";
const KEPT = "no-store, no-transform";  // by nobody on the way, and not packed or changed there either
const M3U8 = "application/vnd.apple.mpegurl", JSON_TYPE = "application/json; charset=utf-8";
const PLAYERS = /^(?:NSPlayer|ExoPlayer|AppleCoreMedia|stagefright)/;     // they get the master list at once, should one open play.m3u8
const FILES = /^\/v\/(_{0,2}(?:[a-z]{2})?\d{1,12})\.([0-9a-z]{3,6})\.([\w-]{22})\/(play\.m3u8|main\.m3u8|([va])(?:\.([0-9a-f]{12}))?(?:\.(\d{1,5})\.cmf[va]|\.m3u8|\.key))$/;      // _: for the world of somebody else; __: from a list there
export const outside = { request: (url, how, then) => https.request(url, how, then) };           // the tests put their own site here

// the site's own words for "no" -> ours. The page has a sentence for each of ours, and there is a clip for each group
const REASONS = {
  DELETED_VIDEO: "gone", ADMINISTRATOR_DELETE_VIDEO: "gone", RIGHT_HOLDER_DELETE_VIDEO: "gone", DELETED_CHANNEL_VIDEO: "gone",
  DELETED_COMMUNITY_VIDEO: "gone", HIDDEN_VIDEO: "private", HARMFUL_VIDEO: "sensitive", CHANNEL_MEMBER_ONLY: "member",
  COMMUNITY_MEMBER_ONLY: "member", PREMIUM_ONLY: "premium", PPV_VIDEO: "paid", DOMESTIC_VIDEO: "region", HIGH_RISK_COUNTRY_VIDEO: "region",
};
const PASSING = new Set(["busy", "down", "changed"]);                     // nothing is wrong with the video itself
const LIMIT = new Set(["OURS", "QUIET"]);                                 // "busy" by our own count: so many looks already, or the pause after the site has said "too many"
const OTHERS = new Set(["open", "list"]);                                 // the worlds of other people: what is pasted there, and what stands in their lists
export const NOTICES = ["gone", "private", "sensitive", "member", "premium", "paid", "region", "site", "expired", "none"];
export const MADE = [...NOTICES, "busy"];                                 // the clips. Only the first ten have an address in the list of a world, which cannot grow
const CLIPS = { later: "private", down: "site", changed: "site" };      // the others are called what the reason is called, or none
const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAADElEQVR42mNgoBwAAABEAAHpHptRAAAAAElFTkSuQmCC", "base64");      // a picture, 4 x 4
/** The list of a clip, ten seconds */
// seconds: as long as this at least, the same again and again. That is for an address in a list, when nothing is wrong with the video itself:
// after ten seconds the list would go on, and have one video after the other looked up
const clip = (why, seconds = 0) => {
  const one = `#EXTINF:10.0,\n${set.media}/notice/${CLIPS[why] ?? (MADE.includes(why) ? why : "none")}.ts\n`;
  const times = Math.min(Math.max(1, Math.ceil(seconds / 10)), 8640);
  return `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n${Array(times).fill(one).join("#EXT-X-DISCONTINUITY\n")}#EXT-X-ENDLIST\n`;
};

export class No extends Error {        // there is nothing to play. why: ours, code: what the site said, id: of which video, when that is known
  constructor(why, code = "") { super(why); this.why = why; this.code = code; }
}

// ---- what was pasted

const LINK = /(?:nicovideo\.(?:jp|life)\/(?:watch|shorts)(?:\/|\/?\?(?:[^\s#]*&)?v=)|nico\.ms\/)((?:[a-z]{2})?\d{1,12})(?![0-9a-z])/i;
const OURS = /\/v\/_{0,2}((?:[a-z]{2})?\d{1,12})\.[0-9a-z]{3,6}\.[\w-]{22}\//, LISTED = /\/w\/[\w-]{4,16}\/((?:sm|so|ss|nm|nl)\d{1,12})\.m3u8/;
const BARE = /(?<![0-9a-z])((?:sm|so|nm|nl|ss|lv)\d{1,12})(?![0-9a-z])/i;   // nl, nm: old; so: channels; ss: shorts; lv: broadcasts
const DIRECT = { "youtube.com": "YouTube", "youtu.be": "YouTube", "x.com": "X", "twitter.com": "X" };      // VRChat plays these by itself

/** -> ["video", its number], or why there is none: live, page (another one of the site), direct (what), site, nothing */
export function find(text) {
  try { text = decodeURIComponent(text); } catch { /* a % that is only a % */ }
  text = text.normalize("NFKC");
  let m = LINK.exec(text) ?? OURS.exec(text) ?? LISTED.exec(text);
  if (!m) {
    const site = /https?:\/\/([^\s/?#]+)/i.exec(text);
    if (site) {
      const host = site[1].split("@").pop().split(":")[0].toLowerCase();
      if (/^(?:.+\.)?live2?\.nicovideo\.jp$/.test(host)) return ["live", ""];
      if (/^(?:.+\.)?nicovideo\.jp$/.test(host)) return ["page", ""];
      for (const [name, what] of Object.entries(DIRECT)) if (host === name || host.endsWith("." + name)) return ["direct", what];
      return ["site", ""];
    }
    m = BARE.exec(text);
  }
  if (!m) return ["nothing", ""];
  const id = m[1].toLowerCase();
  return id.startsWith("lv") ? ["live", ""] : ["video", id];
}

/** Whom an address of the net stands for. With IPv6 every household has 2^64 of them, and a computer changes its own: so the first half counts */
export function who(ip) {
  if (!net.isIPv6(ip)) return ip;
  const [a, b] = ip.toLowerCase().split("::").map(x => (x ? x.split(":") : []));
  return [...a, ...(b ? Array(Math.max(0, 8 - a.length - b.length)).fill("0") : []), ...(b ?? [])].slice(0, 4).map(x => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

// ---- the address

let secret = null;
export const use = s => { secret = s; };
const mac = (text, bytes) => crypto.createHmac("sha256", secret).update(text).digest().subarray(0, bytes).toString("base64url");
export const sign = (id, hour) => mac(`v1 ${id} ${hour}`, 16);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** -> where the files of a video are, and until when. Whoever asks twice within an hour gets the same */
export function address(id, now = Date.now()) {
  const end = Math.ceil(now / HOUR) + set.life, hour = end.toString(36);
  return { base: `/v/${id}.${hour}.${sign(id, hour)}/`, until: end * HOUR };
}

// ---- the site

/** May this program (or a player) be sent there? Only https, only the site itself */
function ours(url) {
  if (typeof url !== "string" || !/^https:\/\/[!#-~]+$/.test(url) || !URL.canParse(url)) return null;
  const u = new URL(url);
  return !u.port && !u.username && !u.password && /^(?:[a-z0-9-]+\.)+nicovideo\.jp$/.test(u.hostname) ? u : null;
}

class Site {                           // the connections of one look, and the moment by which it has to be over
  cookie = "";
  end = new AbortController();
  over = this.end.signal;
  constructor(agent = new https.Agent({ keepAlive: true, maxSockets: 4 }), ms = set.budget) { this.agent = agent; this.timer = setTimeout(() => this.end.abort(), ms).unref(); }

  /** -> { status, headers, body }, the body not packed any more. Goes nowhere else: no redirect is followed */
  async ask(url, { headers = {}, body, most = 1 << 20, long = "changed", loose = false, count } = {}, last = false) {
    const u = ours(url);
    if (!u) throw new No("changed", "address");
    let q;
    try {
      const r = await new Promise((ok, no) => {
        q = outside.request(u, { method: body ? "POST" : "GET", agent: this.agent, signal: this.over, headers: { "User-Agent": userAgent(), ...FRONT, ...headers, ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) } }, res => {
          const parts = [];
          let size = 0;
          res.on("data", x => { size += x.length; count?.(x.length); if (size > most) { no(new No(long, "size")); q.destroy(); } else parts.push(x); });
          res.on("end", () => ok({ status: res.statusCode, headers: res.headers, ...(loose ? { parts, size } : { body: Buffer.concat(parts) }) }));
          res.on("error", no);
        });
        q.setTimeout(set.step, () => q.destroy(Object.assign(new Error(), { code: "SLOW" })));
        q.on("error", no);
        q.end(body);
      });
      if (!loose && r.headers["content-encoding"] === "gzip") r.body = await gunzip(r.body, { maxOutputLength: most });
      return r;
    } catch (e) {
      if (e instanceof No) throw e;
      if (e.code === "ERR_BUFFER_TOO_LARGE") throw new No(long, "size");
      if (q?.reusedSocket && e.code === "ECONNRESET" && !last && !this.over.aborted) return this.ask(url, { headers, body, most, long, loose, count }, true);     // closed in between
      throw new No("down", this.over.aborted ? "SLOW" : /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code) ? e.code : e.name);
    }
  }

  /** -> { status, d }: an answer of one of the two programs of the site */
  async json(url, what, how) {
    const r = await this.ask(url, how);
    try {
      const d = JSON.parse(r.body);
      if (d.meta.status) return { status: r.status, d, headers: r.headers };
    } catch { /* below */ }
    throw new No(r.status === 403 || r.status === 429 ? "busy" : r.status >= 500 ? "down" : "changed", `${what} ${r.status}`);
  }

  /** A list or a key: only a plain 200 will do */
  async get(url, what, how) {
    const r = await this.ask(url, { headers: { Cookie: this.cookie }, ...how });
    if (r.status !== 200) throw new No(r.status === 429 ? "busy" : r.status >= 500 ? "down" : "changed", `${what} ${r.status}`);
    return r.body;
  }

  /** What is still on its way is cut off, and nothing more is asked */
  close() { clearTimeout(this.timer); this.end.abort(); this.agent.destroy(); }
}

const attributes = line => Object.fromEntries([...line.slice(line.indexOf(":") + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,"]*)/g)].map(m => [m[1], m[2].replace(/^"|"$/g, "")]));
const height = v => Number(/-(\d{3,4})p\b/.exec(v.id)?.[1] ?? 0);         // 'video-h264-720p' -> 720
const best = (all, ...by) => all.reduce((a, b) => { for (const f of by) { const d = (f(b) || 0) - (f(a) || 0); if (d) return d > 0 ? b : a; } return a; });

function refused(status, d) {
  const code = String(d.meta.errorCode ?? ""), reason = String(d.data?.reasonCode ?? "");
  let why = REASONS[reason];
  if (why === "private" && d.data.publishScheduledAt) why = "later";
  why ??= code === "NOT_FOUND" ? "gone" : code === "INVALID_PARAMETER" ? "wrong" : status >= 500 || code === "MAINTENANCE" ? "down" : status === 429 ? "busy" : code === "FORBIDDEN" ? "refused" : "changed";
  return new No(why, `${code} ${reason}`.trim().replace(/[^A-Z0-9_ ]/g, "").slice(0, 60));
}

/** For whom is a video for which there is an answer? "" = there is nothing in it about people who pay */
function payers(d) {
  const pay = d.payment?.video ?? {};
  return pay.isPpv ? "paid" : pay.isAdmission || pay.isContinuationBenefit ? "member" : pay.isPremium ? "premium" : "";
}

/** One look at the site: everything that the player will ask for. ids: the number, or the few that it can be */
async function look(ids) {
  const at = Date.now(), site = new Site(), track = `AAAAAAAAAA_${at}`;
  const watch = async id => {
    const { status, d } = await site.json(`${WWW}/api/watch/v3_guest/${id}?_frontendId=6&_frontendVersion=0&actionTrackId=${track}`, "watch");
    return { id, d: d.data, no: status === 200 ? null : refused(status, d) };
  };
  try {
    let w = await watch(ids[0]);
    const none = x => /^NOT_FOUND\b/.test(x.no?.code);
    if (none(w) && ids.length > 1) { const more = await Promise.all(ids.slice(1).map(id => watch(id))); w = more.find(x => !x.no) ?? more.find(x => !none(x)) ?? w; }
    if (w.no) throw Object.assign(w.no, { id: none(w) && ids.length > 1 ? "#" + numberOf(w.id) : w.id });                // (none of them is there)
    const { video, media: m } = w.d, dm = m?.domand;
    const v = { id: /^(?:[a-z]{2})?\d{1,12}$/.test(video.id) ? video.id : w.id, title: String(video.title).replace(/\s+/g, " ").trim().slice(0, 300), seconds: Math.max(0, Math.round(Number(video.duration))) || 0, at };
    if (!dm) throw Object.assign(new No(payers(w.d) || "none"), { id: v.id });       // no picture for the one who asks: for whom is it?
    let pictures = dm.videos.filter(x => x.isAvailable && height(x) <= set.tall);
    const sounds = dm.audios.filter(x => x.isAvailable), plain = pictures.filter(x => /h264/.test(x.id));
    if (plain.length) pictures = plain;                                    // should there be others one day: every player knows this one
    if (!pictures.length) throw new No("none");
    const pair = [best(pictures, height, x => x.qualityLevel, x => x.bitRate).id, ...(sounds.length ? [best(sounds, x => x.qualityLevel, x => x.bitRate).id] : [])];
    const r = await site.json(`${API}/v1/watch/${w.id}/access-rights/hls?actionTrackId=${track}`, "rights",
      { headers: { "X-Access-Right-Key": dm.accessRightKey, "X-Request-With": WWW, "Content-Type": "application/json" }, body: JSON.stringify({ outputs: [pair] }) });
    if (r.status !== 200 && r.status !== 201) throw new No(r.status === 429 ? "busy" : r.status >= 500 ? "down" : "changed", `rights ${r.status}`);
    site.cookie = (r.headers["set-cookie"] ?? []).map(c => c.split(";")[0]).filter(c => c.startsWith("domand_bid=")).join("; ");      // the one for the lists, and no other
    v.until = Date.parse(r.d.data.expireTime);
    if (!(v.until > at)) throw new No("changed", "expireTime");
    const where = master((await site.get(r.d.data.contentUrl, "master")).toString(), v);
    v.files = {};
    for (const [k, url] of Object.entries(where)) await one.do(async () => {
      const { lines, spots: [key, ...pieces], seconds } = media((await site.get(url, "list", { most: set.list, long: "long" })).toString());
      if (k === "v" && (!v.seconds || Math.abs(seconds - v.seconds) > 3)) v.seconds = Math.max(1, Math.round(seconds));      // only a part of it is for everybody: it is as long as what plays
      // the beginning of the file, which is a piece of its own, and the first real one: as a player would ask for them
      const [bytes, ...open] = await Promise.all([site.get(key.url, "key"), ...pieces.slice(0, 2).map(p => site.ask(p.url, { headers: { Range: "bytes=0-0" }, most: set.piece }))]);
      if (bytes.length !== 16) throw new No("changed", "key");
      const odd = open.find(x => x.status !== 200 && x.status !== 206 && x.status !== 401 && x.status !== 403);
      if (odd) throw new No(odd.status >= 500 ? "down" : "changed", `piece ${odd.status}`);
      let name = k;
      if (open.some(x => x.status > 400)) {                                // not without the cookie: then they go through here, or not at all
        if (!set.relay) throw Object.assign(new No("relay"), { id: v.id });
        v.relay ??= { look: crypto.randomBytes(6).toString("hex"), cookie: site.cookie, pieces: {}, size: 0 };
        name = `${k}.${v.relay.look}`;
        v.relay.pieces[k] = pieces.map(p => p.url);
        for (const [n, p] of pieces.entries()) { v.relay.size += p.url.length; lines[p.line] = lines[p.line].replace(p.url, () => `${name}.${n}.cmf${k}`); }
      }
      lines[key.line] = lines[key.line].replace(key.url, () => name + ".key");
      const text = lines.join("\n") + "\n";
      v.files[name + ".m3u8"] = { packed: await gzip(text), size: Buffer.byteLength(text) };
      v.files[name + ".key"] = bytes;
      if (name !== k) v.main = v.main.replace(`%${k}.m3u8`, () => `%${name}.m3u8`);              // and all that this list names is next to it
    }, site.over);
    return v;
  } catch (e) {
    if (e instanceof No) throw e.code === "OURS" ? new No("down", "SLOW") : e;        // (no turn with the lists before the time was over: the site has been asked, so this is a failure)
    throw new No("changed", where(e));  // an answer without something that was always there
  } finally {
    site.close();
  }
}

/** The master list -> ours, with one picture and one sound (v.main), and where their lists are */
function master(text, v) {
  const lines = text.split(/\r?\n/);
  let pick = null;
  lines.forEach((line, i) => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return;
    const a = attributes(line), m = /^(\d{2,5})x(\d{2,5})$/.exec(a.RESOLUTION), url = lines.slice(i + 1).find(x => x && !x.startsWith("#"));
    if (m && /^\d{1,12}$/.test(a.BANDWIDTH) && (!pick || Number(a.BANDWIDTH) > Number(pick.a.BANDWIDTH))) pick = { a, url, tall: Math.min(m[1], m[2]) };      // shorts stand upright
  });
  if (lines[0] !== "#EXTM3U" || !pick) throw new No("changed", "master");
  const { a } = pick, urls = { v: pick.url };
  v.height = pick.tall;
  v.rate = Math.round(Number(a["FRAME-RATE"])) || 0;
  let sound = "";
  if (a.AUDIO) {
    const s = lines.filter(x => x.startsWith("#EXT-X-MEDIA:")).map(attributes).find(x => x.TYPE === "AUDIO" && x["GROUP-ID"] === a.AUDIO);
    if (!s) throw new No("changed", "sound");
    urls.a = s.URI;
    sound = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Main Audio",DEFAULT=YES,URI="%a.m3u8"\n';
  } else if (/mp4a/.test(a.CODECS)) throw new No("changed", "sound");      // picture and sound in one: that has never been so
  v.sound = Boolean(urls.a);
  const keep = [["BANDWIDTH", /^\d{1,12}$/], ["AVERAGE-BANDWIDTH", /^\d{1,12}$/], ["CODECS", /^[A-Za-z0-9.,]{1,80}$/], ["RESOLUTION", /^\d+x\d+$/], ["FRAME-RATE", /^[\d.]{1,10}$/]]
    .filter(([k, form]) => form.test(a[k])).map(([k]) => k + "=" + (k === "CODECS" ? `"${a[k]}"` : a[k]));
  v.main = `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n${sound}#EXT-X-STREAM-INF:${keep.join(",")}${sound ? ',AUDIO="sound"' : ""}\n%v.m3u8\n`;
  return urls;
}

/** One list -> its lines, those of them that lead somewhere: { line, url }, the key first, then the pieces; and how long it is, s */
function media(text) {
  const lines = [], pieces = [];
  let key = null, end = false, seconds = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!lines.length && line !== "#EXTM3U") throw new No("changed", "list");
    if (!line) continue;
    if (line.startsWith("#EXT-X-KEY:")) {
      const a = attributes(line);
      if (key || a.METHOD !== "AES-128" || (a.KEYFORMAT ?? "identity") !== "identity" || !ours(a.URI)) throw new No("changed", "key line");
      key = { line: lines.length, url: a.URI };
    } else if (line.startsWith("#EXTINF:")) {
      seconds += parseFloat(line.slice(8));
    } else if (line.startsWith("#EXT-X-MAP:") || !line.startsWith("#")) {
      const url = line.startsWith("#") ? attributes(line).URI : line;
      if (!ours(url)) throw new No("changed", "piece");
      pieces.push({ line: lines.length, url });
    } else if (/URI=|^#EXT-X-BYTERANGE/.test(line)) {
      throw new No("changed", "tag");  // it leads somewhere, and we do not know what for
    }
    end ||= line === "#EXT-X-ENDLIST";
    lines.push(line);
  }
  if (!key || !end || !pieces.length || !(seconds > 0)) throw new No("changed", "list");
  return { lines, spots: [key, ...pieces], seconds };
}

/** So many at the same time; the others wait for their turn, but not for ever */
class Turns {
  line = [];
  has = new Map();                     // whose -> how many turns
  constructor(free) { this.free = free; }

  count(whose, n) { n += this.has.get(whose) ?? 0; n ? this.has.set(whose, n) : this.has.delete(whose); }

  /** signal: when it is over, nobody waits any more */
  async take(signal, whose) {
    if (signal?.aborted) throw new No("busy", "OURS");
    if (this.free > 0) { this.free--; this.count(whose, 1); return; }
    await new Promise((ok, no) => {
      const leave = () => { clearTimeout(t); signal?.removeEventListener("abort", out); };
      const mine = { whose, go: () => { leave(); ok(); } };
      const out = () => { leave(); this.line.splice(this.line.indexOf(mine), 1); no(new No("busy", "OURS")); };
      const t = setTimeout(out, set.wait);
      signal?.addEventListener("abort", out);
      this.line.push(mine);
    });
  }

  /** The next one is the one who has the fewest turns now, and of those the first: nobody keeps the others waiting, however much he has asked for */
  give(whose) {
    this.count(whose, -1);
    if (!this.line.length) return void this.free++;
    const turns = x => this.has.get(x.whose) ?? 0, next = this.line.reduce((a, b) => (turns(b) < turns(a) ? b : a));
    this.line.splice(this.line.indexOf(next), 1);
    this.count(next.whose, 1);
    next.go();
  }

  async do(what, signal, whose = "") { await this.take(signal, whose); try { return await what(); } finally { this.give(whose); } }
}
const one = new Turns(1);              // a list is worked on, of all looks together: the one of a night takes some 20 MB for a moment

// ---- what has been done

const HERE = "127.0.0.1", COUNTS = ["plays", "world", "page", "no", "bad", "bytes", "old", "open"];
/** Counts for the one who runs this, by the day in Japan. Which video it was, or for whom, is in none of them.
 *    plays        a player has fetched the list of the picture: once for every viewer and every loading, however he goes back and forth in
 *                 it. What only looks up the address (a yt-dlp) does not count
 *    world, page  one of them has asked, and got a video
 *    no, bad      it got none: because of the video itself; or because of the site, or of us
 *    bytes        fetched and passed on, both, as in the limit (set.flow)
 *    old          a player or a world has asked under the name of the page, although there is another one for them (set.media): with an address,
 *                 or out of a world, from before that. As long as there are any, that name must not go behind a proxy that carries no films
 *  last: when (s) something was played, and asked for in that old way. All of it outlasts a restart. What this server itself asks
 *  (tv-video-install.sh check, class Health) does not count */
export class Tally {
  constructor() { this.clear(); }
  clear() { this.days = {}; this.all = this.none(); this.from = null; this.last = {}; this.news = false; }
  none() { return Object.fromEntries(COUNTS.map(k => [k, 0])); }

  add(what, n = 1) {
    const day = new Date(Date.now() + 9 * HOUR).toISOString().slice(0, 10);
    if (!this.days[day]) {
      this.days[day] = this.none();
      for (const old of Object.keys(this.days).sort().slice(0, -set.days)) delete this.days[old];
    }
    this.from ??= day;
    for (const x of [this.days[day], this.all]) x[what] += n;
    this.news = true;
  }

  note(what) { this.last[what] = Math.floor(Date.now() / 1000); this.news = true; }
  played(ip, open) { if (ip !== HERE) { this.add("plays"); if (open) this.add("open"); this.note("play"); } }
  /** host: the name under which a player or a world has asked */
  came(host, ip) { if (set.media && set.media !== "https://" + host && ip !== HERE) { this.add("old"); this.note("old"); } }
  /** by: world or page; for the worlds of others only what is played counts. why: there is no video, otherwise nothing */
  asked(by, ip, why) { if (ip !== HERE && (why || by !== "open")) this.add(!why ? by : PASSING.has(why) ? "bad" : "no"); }

  save(file) {
    if (!this.news) return;
    try {
      const { days, all, from, last } = this;
      fs.writeFileSync(file + ".new", JSON.stringify({ days, all, from, last }), { mode: 0o600 });
      fs.renameSync(file + ".new", file);
      this.news = false;
    } catch { /* the next time, perhaps */ }
  }

  load(file) {
    let x = null;
    try { x = JSON.parse(fs.readFileSync(file)); } catch { /* the first start, or no use */ }
    const DAY = /^\d{4}-\d\d-\d\d$/, counts = o => Object.fromEntries(COUNTS.map(k => [k, Number.isSafeInteger(o?.[k]) && o[k] >= 0 ? o[k] : 0]));
    this.clear();
    if (DAY.test(x?.from)) {
      Object.assign(this, { from: x.from, all: counts(x.all) });
      for (const [day, o] of Object.entries(x.days ?? {})) if (DAY.test(day)) this.days[day] = counts(o);
    }
    for (const k of ["play", "old"]) if (Number.isSafeInteger(x?.last?.[k])) this.last[k] = x.last[k];
  }

  tell({ flow }) {
    const { from, all, days, last: { play = null, old = null } } = this;
    return { version: VERSION, program: PROGRAM, from, all, days, played: play, old, flow: { bytes: Date.now() - flow.since > set.flow[1] ? 0 : flow.bytes, most: set.flow[0] } };
  }
}
export const tally = new Tally();

/** Is the site well? What somebody asks for says so when it works. When it does not, it may be that one video, so this program looks at one
 *  that has always been there (set.probe): only when that fails twice, the site counts as unwell, from the first time on. It also looks when
 *  nobody has asked for long, and so whoever wants to know gets an answer that is not old */
export class Health {
  constructor() { this.clear(); }
  clear() { Object.assign(this, { ok: null, at: 0, since: 0, why: "", failed: 0, first: 0, tried: 0, doubt: false }); }

  /** How a look has ended. why: without an answer that is known here, otherwise "". probe: it was one of ours */
  heard(why, probe) {
    const now = Date.now();
    if (!why) return void Object.assign(this, { since: this.ok ? this.since : now, ok: true, at: now, why, failed: 0, doubt: false });
    if (!probe) { this.doubt = true; return; }
    if (!this.failed++) this.first = now;
    if (this.failed > 1) Object.assign(this, { since: this.ok === false ? this.since : this.first, ok: false, at: now, why, doubt: false });
  }

  /** Is it time to look? */
  due(now = Date.now()) {
    const [quiet, doubt, unwell] = set.check, ago = now - this.tried;
    if (this.ok === false) return ago >= unwell;
    return ago >= doubt && (this.ok === null || this.doubt || this.failed > 0 || now - this.at >= quiet);
  }

  async look(videos) { this.tried = Date.now(); await videos.look(set.probe, "own"); }

  tell() { const s = ms => (ms ? Math.floor(ms / 1000) : null); return { ok: this.ok, at: s(this.at), since: s(this.since), why: this.why }; }
}
export const health = new Health();

/** How a look has ended, for all who want to know. no: without a video. probe: it was one of ours */
function heard(no, probe) {
  if (LIMIT.has(no?.code)) return;     // that was our own limit
  health.heard(PASSING.has(no?.why) ? no.why : "", probe);
}

// ---- the videos in memory

const numberOf = name => name.replace(/^\D+/, "");
/** Is it the same one? sm9 and so9 are two videos, and "#9" is whatever has that number */
const alike = (a, b) => a === b || ((a[0] === "#" || b[0] === "#") && numberOf(a) === numberOf(b));

export class Videos {
  known = new Map();                   // number -> what look() has brought, the one used last at the end
  nos = new Map();                     // number -> { began, until, no, firm }: which look it was, and what the site has said. firm: the same of before, when that
                                       // was for certain and this is only a failure
  looking = new Map();                 // number -> the look that is under way; "_" before it when it is for the worlds of others
  begun = { page: [], other: [], world: [], open: [], list: [], own: [] };           // the last looks, { at, ip, one }, and for whom: nobody can use up what the others need
  asking = new Set();                  // those of them that wait for their turn or are under way
  passed = new Map();                  // look -> a video whose pieces are passed on. Whoever has begun with a look goes on with it
  quiet = 0;
  turns = new Turns(set.looks);
  looked = 0;                          // how many looks have begun: their order, also of two in the same millisecond
  strangers = new Turns(Math.max(1, set.looks - 1));                       // the worlds of others never have all the turns at once
  count = {};

  add(what, n = 1) { this.count[what] = (this.count[what] ?? 0) + n; }

  /** Will the site's signatures last? To begin with: for the whole video, and some more */
  holds(v, now, start) { return v.until - now > (start ? Math.min(v.seconds * 1000 + set.spare, 20 * HOUR) : MIN); }

  /** What is here of a video, null when that is nothing, or not good enough. start: a viewing begins with it, so it must be fresh */
  here(name, now, start) {
    const v = this.known.get(name);
    return v && this.holds(v, now, start) && (!start || now - v.at < set.again) ? v : null;
  }

  /** Would the site have to be asked, if somebody wanted to begin with it now? */
  asks(name, now = Date.now()) { return !this.here(name, now, true) && !(this.nos.get(name)?.until > now); }

  /** What the site has said against it, null when it has not, or when that was too long ago for those who ask now */
  past(name, who, now) {
    const p = this.nos.get(name), more = OTHERS.has(who) ? set.calm : 0;
    if (p?.firm && p.firm.until + more > now) return p.firm.no;            // a failure since then says nothing about the video
    return p && p.until + (PASSING.has(p.no.why) ? 0 : more) > now ? p.no : null;
  }

  /** May one more look begin for them? Then it is counted: { at, ip, one }. Or a No: they have had so many already, or the site has just said "too many".
   *  one: what it is for. All that one question of a world can mean is looked for together, and is one thing that he waits for: three people in one house
   *  who paste in the same moment make nine numbers, and each of them is to get his own */
  may(who, ip, one = {}) {
    const now = Date.now(), [most, time, part = most] = who === "other" ? set.few : set.many, each = who === "world" ? most : part;          // there his questions are counted
    const begun = this.begun[who] = this.begun[who].filter(x => x.at > now - time), mine = { at: now, ip, one };
    const his = new Set([...this.asking].filter(x => ip && x.ip === ip).map(x => x.one));
    if (this.hushed(who)) return new No("busy", "QUIET");
    if (begun.length >= most || (ip && begun.filter(x => x.ip === ip).length >= each)) return new No("busy", "OURS");
    if (his.size >= set.atonce && !his.has(one)) return new No("busy", "OURS");
    begun.push(mine);
    this.asking.add(mine);
    return mine;
  }

  hushed(who) { return Date.now() < this.quiet + (OTHERS.has(who) ? set.calm : 0); }

  /** The lists of a video. start: a viewing begins with it, so they must be fresh; otherwise the ones that are there.
   *  name: "sm9", or "#9" when only the number is known (no two kinds share one). ip: who asks, when he gets only a part of the looks and of the turns. one: see may() */
  async get(name, start, who = "page", ip = "", one) {
    const now = Date.now(), v = this.here(name, now, start);
    if (v) return this.keep(name, v);
    let no = this.past(name, who, now);
    if (!no) {
      const key = (OTHERS.has(who) ? "_" : "") + name;                     // the others do not wait behind them
      let under = this.looking.get(key);
      if (!under) {
        const mine = this.may(who, ip, one);                               // before anybody waits for it: his limit is his alone, and he does not hold a turn for nothing
        if (mine instanceof No) this.add("no: " + (no = mine).why);
        else this.looking.set(key, under = this.look(name, who, mine).finally(() => this.looking.delete(key)));
      }
      if (under) {
        const over = new AbortController();
        const r = await Promise.race([under, sleep(set.wait, null, { ref: false, signal: over.signal }).catch(() => null)]);
        over.abort();
        if (r && !(r instanceof No)) return r;
        no = r ?? new No("down", "SLOW");
      }
    }
    // the site does not answer, but what is here by now still plays: good enough. If it says that the video is gone, it is gone, whoever was told so
    if (PASSING.has(no.why)) {
      const is = this.known.get(name), word = this.past(name, who, Date.now());
      if (word && !PASSING.has(word.why)) throw word;
      if (is && this.holds(is, Date.now(), start)) return this.keep(name, is);
    }
    throw no;
  }

  keep(name, v) {
    const last = this.known.get(v.id);
    if (last?.began > v.began) v = last;                                   // it has been looked at since, under its other name
    (v.names ??= new Set([v.id])).add(name);
    for (const k of new Set([name, v.id])) { this.known.delete(k); this.known.set(k, v); }
    while (this.known.size > set.known) this.known.delete(this.known.keys().next().value);
    if (v.relay) {
      this.passed.delete(v.relay.look);
      this.passed.set(v.relay.look, v);
      let size = 0;
      for (const [k, x] of [...this.passed].reverse()) if (x !== v && (x.until < Date.now() || size + x.relay.size > set.passed)) this.forget(y => y === x); else size += x.relay.size;
    }
    return v;
  }

  forget(which) { for (const all of [this.known, this.passed]) for (const [k, v] of all) if (which(v)) all.delete(k); }

  /** What is here of a video, null when there is nothing (any more): the site is not asked */
  rest(name) { const v = this.known.get(name); return v && this.holds(v, Date.now(), false) ? v : null; }

  /** The video whose files have this look in their names, null when it is not here any more (used by nobody for long, or a restart) */
  part(name, mark) {
    const v = this.passed.get(mark);
    return v && v.id === name && v.until > Date.now() ? this.keep_part(mark, v) : null;
  }

  keep_part(mark, v) { this.passed.delete(mark); this.passed.set(mark, v); return v; }

  /** What is over goes, also when nobody comes any more: who has asked, above all */
  tidy(now = Date.now()) {
    for (const who in this.begun) this.begun[who] = this.begun[who].filter(x => x.at > now - (who === "other" ? set.few : set.many)[1]);
    for (const [k, x] of this.nos) if (Math.max(x.until, x.firm?.until ?? 0) + set.calm < now) this.nos.delete(k);
    this.forget(v => v.until < now);
  }

  /** What looks that began after this one have said for certain about the same video, or to the same question: the video, or a No; of several the newest.
   *  An answer that has been under way for long does not undo that. id: which video this one is about ("#9": nothing with that number is there.
   *  That is an answer about sm9 as well, but a refusal of sm9 is none about the others) */
  since(began, name, id = name) {
    let found = null;
    const none = "#" + numberOf(id), take = (x, what) => { if (x.began > began) { began = x.began; found = what; } };
    for (const [k, v] of this.known) if (k === name || alike(v.id, id)) take(v, v);
    for (const [k, p] of this.nos) { const x = p.firm ?? p, of = x.no.id ?? k; if (!PASSING.has(x.no.why) && (k === name || of === id || of === none)) take(x, x.no); }
    return found;
  }

  /** -> what it has brought, or a No (never thrown: several may be waiting for it, or nobody any more). mine: how it has been counted */
  async look(name, who, mine = this.may(who, "")) {
    let no, began = 0;                 // which look it is. 0 = the site has not been asked: then it does not count either
    try {
      if (mine instanceof No) throw mine;
      const over = OTHERS.has(who) ? AbortSignal.timeout(Math.ceil(set.wait * 0.9)) : undefined;      // they wait twice, and not longer than the one who asks
      const go = () => this.turns.do(async () => {
        const now = Date.now();
        if (who !== "own") {           // (our own looks are there to see how the site is)
          const is = this.here(name, now, true), word = this.past(name, who, now);
          if (is) return this.keep(name, is);                              // somebody else has had it looked at while this one waited
          if (word) throw word;
        }
        if (this.hushed(who)) throw new No("busy", "QUIET");               // the site has said so meanwhile
        began = ++this.looked;
        const v = await look(name.startsWith("#") ? ["sm", "so", "ss", "nm", "nl"].map(k => k + name.slice(1)) : [name]);
        heard(null, who === "own");
        const later = this.since(began, name, v.id);                       // closed since? Then whoever has asked after this one has been told so, perhaps under its other name
        this.add(later instanceof No ? "no: " + later.why : "looks");
        if (later) return later instanceof No ? later : this.keep(name, later);
        for (const k of [name, v.id, "#" + numberOf(v.id)]) { const p = this.nos.get(k), x = p?.firm ?? p; if (x && (x.began < began || PASSING.has(x.no.why))) this.nos.delete(k); }
        return this.keep(name, Object.assign(v, { began }));
      }, over, mine.ip);
      return await (OTHERS.has(who) ? this.strangers.do(go, over, mine.ip) : go());
    } catch (e) {
      no = e instanceof No ? e : new No("changed", where(e));
    } finally {
      this.asking.delete(mine);
      if (!began) this.begun[who] = this.begun[who].filter(x => x !== mine);
    }
    const later = began && !PASSING.has(no.why) ? this.since(began, name, no.id) : null;         // it has come out since, or has been closed for another reason
    this.add(later && !(later instanceof No) ? "looks" : "no: " + (later ?? no).why);
    if (!began || LIMIT.has(no.code)) return no;                           // that is no news about the video: the others may still ask
    heard(no, who === "own");
    // nothing stays of what was found before, under whatever name, and whoever is in the middle of it does not get to its end
    if (!PASSING.has(no.why)) this.forget(v => v.began < began && (v.names.has(name) || v.names.has(no.id) || alike(v.id, no.id ?? name)));
    if (later) return later instanceof No ? later : this.keep(name, later);
    const now = Date.now(), word = this.past(name, who, now);
    if (no.why === "busy") this.quiet = now + set.quiet;
    for (const [k, x] of this.nos) if (x.until + set.calm < now || this.nos.size >= set.nos) this.nos.delete(k);
    if (PASSING.has(no.why)) say(`no look: ${no.why} ${no.code}`);
    if (PASSING.has(no.why) && word && !PASSING.has(word.why)) return word;                    // another look has been told more meanwhile
    const p = this.nos.get(name), passing = PASSING.has(no.why);
    this.nos.set(name, { began, until: now + (passing ? set.unsure : set.sure), no, firm: passing && p ? p.firm ?? (PASSING.has(p.no.why) ? undefined : p) : undefined });
    return no;
  }
}

// ---- pieces that only the holder of the cookie gets

/** Only with set.relay. The people in a world want the same piece within a few seconds: it is fetched once, and kept as long as there is
 *  room. A piece that is just being sent stays, and nothing new is fetched while such pieces fill the room: so there is an end to what this
 *  takes. Before a piece is fetched, room for the longest one is put aside, and as much of the day's traffic: how long it is, is not known
 *  before it is here. */
export class Relay {
  agent = new https.Agent({ keepAlive: true });
  turns = new Turns(set.fetches);
  pieces = new Map();                  // "<look> v 12" -> { coming, parts, size, users }, the one used last at the end
  size = 0;                            // of what is here, and of the room that is put aside
  flow = { since: 0, bytes: 0 };       // fetched and passed on
  quiet = 0;                           // the site has said "too many": until then nothing is fetched
  free = 0;                            // when everything that may leave has left

  /** Is there room for one more? What nobody is reading makes way, the oldest first */
  room() {
    const free = () => this.size + set.piece <= set.held;
    for (const [name, p] of this.pieces) {
      if (free()) return true;
      if (p.parts && !p.users) { this.pieces.delete(name); this.size -= p.size; }
    }
    return free();
  }

  /** All of it together leaves at set.speed. Resolves when it is the turn of so many bytes more */
  async turn(bytes, signal) {
    const now = Date.now();
    this.free = Math.max(this.free, now - 200) + bytes / set.speed * 1000;                    // what was not used for 0.2 s may be made up for
    if (this.free > now) await sleep(this.free - now, undefined, { signal });
  }

  /** -> { parts, size, users }, or a No is thrown. It is not given up before the answer s, for which it is, has been closed */
  async get({ relay }, k, n, s) {
    const name = `${relay.look} ${k} ${n}`, p = this.pieces.get(name) ?? { users: 0, parts: null, size: 0, coming: null };
    this.pieces.delete(name);
    this.pieces.set(name, p);
    p.users++;
    s.once("close", () => p.users--);
    if (p.parts) return p;
    p.coming ??= this.fetch(relay.pieces[k][n], relay.cookie).then(({ parts, size }) => Object.assign(p, { parts, size }), no => { this.pieces.delete(name); throw no; });
    return p.coming;
  }

  /** -> { parts, size }, and its size stays in this.size */
  async fetch(url, cookie) {
    await this.turns.take();
    let aside = 0, site;
    try {
      const may = () => Date.now() >= this.quiet && this.within(0);
      for (let i = 0; i < 20 && may() && !this.room(); i++) await sleep(250);                 // all of it is just being read: that does not take long
      if (!may() || !this.room()) throw new No("busy", "OURS");
      this.size += aside = set.piece;
      site = new Site(this.agent, set.budget);                             // both tries together
      for (let last = false; ; last = true) {
        if (!this.within(set.piece)) throw new No("busy", "OURS");
        const { flow } = this;
        let came = 0;                  // also of one that breaks off, or is too long
        try {
          const r = await site.ask(url, { headers: { Cookie: cookie, "Accept-Encoding": "identity" }, most: set.piece, loose: true, count: n => { came += n; } });
          if (r.status === 429) this.quiet = Date.now() + set.unsure;
          if (r.status !== 200) throw new No(r.status === 429 ? "busy" : r.status >= 500 ? "down" : "expired", `piece ${r.status}`);
          aside -= r.size;
          return r;
        } catch (no) { if (last || no.why !== "down") throw no; } finally { flow.bytes += came - set.piece; tally.add("bytes", came); }
      }
    } finally {
      clearTimeout(site?.timer);
      this.size -= aside;
      this.turns.give();
    }
  }

  /** So many bytes more: is that within what is allowed? Then they are counted. anyway: they are counted, and may leave, in any case */
  within(bytes, anyway) {
    const now = Date.now();
    if (now - this.flow.since > set.flow[1]) this.flow = { since: now, bytes: 0 };
    if (!anyway && this.flow.bytes + bytes >= set.flow[0]) return false;
    this.flow.bytes += bytes;
    return true;
  }
}

// ---- a world

/** A world cannot make an address, it can only use those that it has brought along. So it tells the number of the video in two halves,
 *  and is told which of its addresses plays it now:
 *    u<4 digits>.png    the upper half, as a picture: VRChat allows one text in 5 s and one picture in 5 s
 *    l<4 digits>.txt    the lower half, right after it -> one line for every number that it can be: what plays it, or why nothing does.
 *                       The world takes the line with its own number, so nobody gets the video of somebody else who has pasted at the
 *                       same moment, however the halves were put together here
 *    p<3 digits>.m3u8   one of the places: plays the video that it was given to, for everybody in the world
 *    n-<why>.m3u8       a clip that says why there is nothing to play
 *    sm9.m3u8           one video, by its number, for the list of a world: it cannot be made in there, but written before
 *  The key opens nothing else and is no secret for long: whoever takes the world apart has it.
 *  who: world, or open for those of other people. Their key is that word. They have places and looks of their own, and in our addresses there
 *  is a "_" before the number of their videos, or two when it stands in a list: so what is asked for later, with such an address, is known to
 *  be for them as well. */
export class World {
  halves = [];                         // { ip, upper, at, open: { n } }
  places = new Map();                  // number of the place -> { id, seconds, until }, the one used last at the end
  order = Array.from({ length: set.places }, (_, i) => i);                 // in which they are given out: one after the other, so that it takes long until
  next = 0;                            // an address from before plays another video, but nobody can tell from his own which ones the others have
  asks = [];                           // { ip, at }
  tries = [];                          // { ip, k, list, at }: who has asked for which place, or which video of a list

  constructor(videos, who = "world") {
    Object.assign(this, { videos, who });
    for (let i = set.places - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [this.order[i], this.order[j]] = [this.order[j], this.order[i]]; }
  }

  key() { return this.who === "open" ? "open" : mac(`world ${set.world}`, 12); }

  upper(ip, digits) {
    const now = Date.now();
    this.halves = this.halves.filter(h => h.at > now - set.half && (h.ip !== ip || h.upper !== digits)).slice(-200);
    const mine = this.halves.filter(h => h.ip === ip);
    if (mine.length > 4) this.halves.splice(this.halves.indexOf(mine[0]), 1);                 // five from one address: it cannot push out the others
    this.halves.push({ ip, upper: digits, at: now, open: { n: 1 } });      // for so many upper halves the lower one is still to come
  }

  /** The upper halves that can belong to a lower one, the newest first: those for which one is still to come, or else the others */
  fitting(ip, open) { return this.halves.filter(h => h.ip === ip && h.at > Date.now() - set.half && h.open.n > 0 === open).slice(-3).reverse(); }

  /** May so many more numbers be asked for from there? Then they are counted */
  may(ip, n) {
    const now = Date.now();
    this.asks = this.asks.filter(a => a.at > now - set.asks[1]);
    if (this.asks.filter(a => a.ip === ip).length + n > set.asks[0]) return false;
    for (let i = 0; i < n; i++) this.asks.push({ ip, at: now });
    return true;
  }

  async lower(ip, digits) {
    const busy = () => { tally.asked(this.who, ip, "busy"); return this.lines("busy"); };
    if (!this.may(ip, 1)) return busy();                                   // before it waits: many at once would all get through otherwise
    let all = this.fitting(ip, true);  // the picture may be a moment behind the text
    for (let i = 0; !all.length && i < 8; i++) { await sleep(250); all = this.fitting(ip, true); }
    if (!all.length) all = this.fitting(ip, false);
    if (!all.length) return this.lines("again");
    if (!this.may(ip, all.length - 1)) return busy();                      // each of them can lead to a look
    // to which of them it belongs is not known: so all of them stay open, until as many lower halves have come as there are upper ones
    const open = { n: Math.max(0, [...new Set(all.map(h => h.open))].reduce((n, o) => n + o.n, 0) - 1) };
    for (const h of all) h.open = open;
    const one = {};                    // one question, however many numbers it can mean
    let why;                           // of the newest one, when none of them is a video
    const rows = await Promise.all(all.map(async (h, i) => {
      const n = Number(h.upper + digits);
      try {
        const [v, id] = await this.find("#" + n, ip, false, one);
        why = "";
        return `v|${n}|${v.id}|${this.place(id, v.seconds)}|${v.seconds}|${v.title.replaceAll("|", "｜").replaceAll("<", "＜").replaceAll(">", "＞")}`;
      } catch (no) {
        if (!(no instanceof No)) throw no;
        if (!i) why ??= no.why;
        return `n|${n}|${no.why}`;
      }
    }));
    tally.asked(this.who, ip, why);
    return this.lines("ok", rows);
  }

  /** -> a video, and what it is called in our addresses. list: it stands in
   *  the list of a world. Those of others have their own looks, so that there are some left for what is pasted */
  async find(name, ip, list = false, one) {
    const who = list && this.who === "open" ? "list" : this.who, open = OTHERS.has(who), v = await this.videos.get(name, true, who, ip, one);
    if (open && v.relay) throw Object.assign(new No("relay"), { id: v.id });
    return [v, (who === "list" ? "__" : open ? "_" : "") + v.id];
  }

  /** Whoever asks for one place after the other wants to know what is played here: he gets the first few. So many of the lists, too, counted by themselves */
  tried(ip, k) {
    const now = Date.now(), list = !/^\d/.test(k);
    this.tries = this.tries.filter(t => t.at > now - set.asks[1]);
    const mine = this.tries.filter(t => t.ip === ip && t.list === list), again = mine.find(t => t.k === k);
    if (again) again.at = now;
    if (again) return true;
    if (mine.length >= set.asks[0]) return false;
    this.tries.push({ ip, k, list, at: now });
    return true;
  }

  tidy(now = Date.now()) {             // as in Videos
    this.halves = this.halves.filter(h => h.at > now - set.half);
    for (const k of ["asks", "tries"]) this[k] = this[k].filter(x => x.at > now - set.asks[1]);
    for (const [i, p] of this.places) if (p.until < now) this.places.delete(i);
  }

  lines(state, rows = []) { this.videos.add(`${this.who}: ${state}`); return ["TVVIDEO|1|" + state, ...rows, "end"].join("\n") + "\n"; }

  /** The place that plays a video: the one it has already, or else the next one that is free */
  place(id, seconds) {
    const now = Date.now();
    let k = -1;
    for (const [i, p] of this.places) if (p.until < now) this.places.delete(i); else if (p.id === id) k = i;
    if (k < 0 && this.places.size >= set.places) k = this.places.keys().next().value;
    for (; k < 0; this.next = (this.next + 1) % set.places) if (!this.places.has(this.order[this.next])) k = this.order[this.next];
    this.use(k, { id, seconds });
    return k;
  }

  use(k, p) {
    this.places.delete(k);
    this.places.set(k, { ...p, until: Date.now() + p.seconds * 1000 + set.stay });
  }

  /** -> what a place plays: { id, seconds }, null when that is nothing (any more) */
  plays(k) {
    const p = this.places.get(k);
    if (!p || p.until < Date.now()) return null;
    this.use(k, p);
    return p;
  }

  /** What the world is given when it is built: the addresses, in the order in which it counts them */
  list(site) {
    const at = `${site}/w/${this.key()}/`, all = (n, digits, a, b) => Array.from({ length: n }, (_, i) => at + a + String(i).padStart(digits, "0") + b);
    return [...all(6000, 4, "u", ".png"), ...all(10000, 4, "l", ".txt"), ...all(set.places, 3, "p", ".m3u8"), ...NOTICES.map(n => `${at}n-${n}.m3u8`)];
  }

  /** Over a restart the places, and what was passed on today, are kept in memory only (/run) */
  save(file, relay) {
    try {
      fs.writeFileSync(file + ".new", JSON.stringify({ places: [...this.places], flow: relay.flow }), { mode: 0o600 });
      fs.renameSync(file + ".new", file);
    } catch { /* then they are lost with the next restart */ }
  }

  load(file, relay) {
    let all = null;
    try { all = JSON.parse(fs.readFileSync(file)); } catch { /* the first start, or no use */ }
    for (const x of Array.isArray(all?.places) ? all.places : []) {
      const [k, p] = Array.isArray(x) ? x : [];
      if (Number.isInteger(k) && k >= 0 && k < set.places && /^_?(?:[a-z]{2})?\d{1,12}$/.test(p?.id) && Number.isFinite(p.seconds) && Number.isFinite(p.until)) this.places.set(k, p);
    }
    if (Number.isFinite(all?.flow?.since) && Number.isFinite(all.flow.bytes)) relay.flow = all.flow;
  }
}

const said = new Map();
export function say(text) {            // to the log, the same thing once a minute at most
  const now = Date.now();
  if (now - (said.get(text) ?? 0) < MIN) return;
  if (said.size > 100) said.clear();
  said.set(text, now);
  console.error(text);
}
const where = e => `${e?.name}${e?.code ? " " + e.code : ""} at line ${/tv-video\.mjs:(\d+)/.exec(e?.stack)?.[1] ?? "?"}`;       // without its words: they may hold an address

// ---- is it a person?

const VERIFY = new URL("https://challenges.cloudflare.com/turnstile/v0/siteverify");

/** On the page Cloudflare can have a look at who asks (Turnstile): his browser gets a token from there, good once and for five minutes, the page
 *  sends it along, and here Cloudflare is asked whether it is good. It is told the token and our key, and nothing else: not what was pasted, and not by whom.
 *  Nobody is turned away. Those without a good one have some looks of their own, so a program that asks again and again uses up these
 *  and not the ones of the people. For that there are two keys: one for the page, which finds it in /status.json, and a secret one.
 *  It has to be done in here: whoever knows the server can go past everything that stands before it */
export class Check {
  why = "";
  said = 0;
  constructor([site = "", key = ""] = []) { this.site = site; this.key = key; }

  /** -> true, false, or null when that cannot be said: Cloudflare does not answer, or does not take our key */
  async good(token) {
    if (typeof token !== "string" || !/^[\w.-]{1,2048}$/.test(token)) return false;
    const body = new URLSearchParams({ secret: this.key, response: token }).toString(), parts = [];
    let d, size = 0;
    try {
      const r = await new Promise((ok, no) => outside.request(VERIFY, { method: "POST", signal: AbortSignal.timeout(set.verify),
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) } }, ok).on("error", no).end(body));
      for await (const x of r) { size += x.length; if (size > 1e4) throw new Error(); parts.push(x); }
      d = JSON.parse(Buffer.concat(parts));
    } catch { /* below */ }
    if (d?.success === true) return true;
    const codes = Array.isArray(d?.["error-codes"]) ? d["error-codes"].filter(x => /^[a-z-]{1,40}$/.test(x)) : [];
    this.why = codes.join(" ") || "no answer";
    if (codes.length && !codes.some(x => /secret|internal/.test(x))) return false;
    if (Date.now() - this.said > HOUR) { this.said = Date.now(); say("the check: " + this.why); }
    return null;
  }

  /** Is the secret key good? Cloudflare has a token for tests, and it is good for nobody but the keys for tests. Whether the key for the page
   *  belongs to it, only a browser can find out */
  async tell() {
    if (!this.key) return "none";
    const good = await this.good("XXXX.DUMMY.TOKEN.XXXX"), test = /^\dx0{31}AA$/.test(this.key);         // these are in its documentation
    if (good || (good === false && test)) return `ONLY FOR TESTS: it lets ${good ? "everybody" : "nobody"} pass`;
    return good === false && this.why === "invalid-input-response" ? "good" : "NOT KNOWN: " + this.why;
  }
}

/** Whose looks does he use who asks for a new address? When it cannot be said whether he has passed, everything goes on as without a check */
async function side({ videos, check }, ip, name, token) {
  if (!check.key || ip === HERE || !videos.asks(name)) return "page";      // the last one: it is here already, so there is nothing to be used up
  const good = await check.good(token);
  videos.add("check: " + (good ? "good" : good === false ? "no" : "not known"));
  return good === false ? "other" : "page";
}

// ---- the answers

const WORLD = /^\/w\/([\w-]{16}|open)\/(?:u(\d{4})\.png|l(\d{4})\.txt|p(\d{3})\.m3u8|n-([a-z]{4,9})\.m3u8|((?:sm|so|ss|nm|nl)[1-9]\d{0,11})\.m3u8)$/;

/** open: for the worlds of other people, null = they get nothing here */
export function serve(videos = new Videos(), world = new World(videos), relay = new Relay(), check = new Check(), open = null) {
  const server = http.createServer({ requestTimeout: 15e3, headersTimeout: 10e3, keepAliveTimeout: 75e3 }, (q, s) => {       // longer than nginx keeps a connection to here
    s.on("error", () => {});           // the player has gone
    answer({ videos, world, relay, check, open }, q, s).catch(e => { say("error: " + where(e)); refuse(s, 500); });
  });
  server.maxConnections = 300;
  server.timeout = 60e3;               // a connection on which nothing moves
  return server;
}

const asker = q => who(q.headers["x-real-ip"] ?? "");
/** Is it a world that asks, as far as one can see? The worlds of others are given the name for the players, and no other. And what is for them is
 *  not for pages of other sites that show films: a browser says when it asks for one of those, and a player in VRChat says nothing of the kind */
const inside = q => (!set.media || set.media === "https://" + q.headers.host) && !(q.headers["sec-fetch-site"] === "cross-site" && q.headers["sec-fetch-dest"] !== "document");

async function answer(all, q, s) {
  const { videos, open } = all, file = q.url.split("?")[0], head = q.method === "HEAD";
  if (q.method === "POST") return file === "/make" ? make(all, q, s) : refuse(s, 404);
  if (q.method !== "GET" && !head) return refuse(s, 405);
  if (file === "/status") return send(s, head, status(all), JSON_TYPE);
  if (file === "/status.json") return send(s, head, well(all), JSON_TYPE);
  const w = WORLD.exec(file);
  if (w) {
    const world = w[1] === "open" ? open : all.world;
    if (!world || !same(w[1], world.key()) || (open === world && !inside(q))) return refuse(s, 403);
    tally.came(q.headers.host, asker(q));
    return play_in({ ...all, world }, q, s, w.slice(2));
  }
  const m = FILES.exec(file);
  if (!m) return refuse(s, 404);
  if (!same(m[3], sign(m[1], m[2]))) { videos.add("wrong signature"); return refuse(s, 403); }
  if (m[1][0] === "_" && !(open && inside(q))) return refuse(s, 403);
  tally.came(q.headers.host, asker(q));
  return play(all, q, s, m[1], parseInt(m[2], 36) * HOUR - Date.now(), file.slice(0, file.lastIndexOf("/") + 1), m.slice(4));
}

const BEGAN = Math.floor(Date.now() / 1000), spent = ({ flow }) => Date.now() - flow.since <= set.flow[1] && flow.bytes + set.piece >= set.flow[0];
/** For everybody: is this service well (it answers), and the site, and are films passed on (still, today)? Times in s. Nothing about its use.
 *  check: the key with which the page can ask for a token, or null */
const well = ({ relay, check }) => JSON.stringify({ v: 1, now: Math.floor(Date.now() / 1000), up: BEGAN, site: health.tell(), relay: set.relay && !spent(relay), check: check.site || null }) + "\n";

const status = ({ videos: v, relay, open }) => {
  const mb = n => Math.round(n / 1e5) / 10;
  return JSON.stringify({ known: v.known.size, begun: Object.values(v.begun).flat().length, passed: v.passed.size, ...v.count, "pieces in memory, MB": mb(relay.size), "fetched and passed on today, MB": mb(relay.flow.bytes), "worlds of others": open ? `on, ${open.places.size} places` : "off", up: BEGAN, site: health.tell(), tally: tally.tell(relay) }, null, 1) + "\n";
};

/** The two master lists, the lists and the keys. HEAD is answered as GET is, so it can lead to a look as well; only for a piece it cannot */
async function play({ videos, relay }, q, s, name, left, base, [what, k, mark, n], who = "page") {
  const head = q.method === "HEAD", ip = asker(q), open = name[0] === "_", id = name.replace(/^_+/, ""), list = name.startsWith("__");
  if (open) who = list ? "list" : "open";
  if (what === "play.m3u8") {
    if (!PLAYERS.test(q.headers["user-agent"] ?? "")) {
      if (left > 0) await videos.get(id, true, who, ip).catch(() => {});        // so that main.m3u8, which comes next, is ready, or says why not
      return send(s, head, `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n${set.media}${base}main.m3u8\n`, M3U8);
    }
    what = "main.m3u8";
  }
  const first = what === "main.m3u8";
  let v;
  try {
    const late = left < -set.grace && !mark;
    if (late && first) throw new No("expired");
    v = mark ? videos.part(id, mark) : late ? videos.rest(id) : await videos.get(id, first, who, ip);
    if (!v || (late && left < -set.grace - v.seconds * 1000)) throw new No("expired");        // whoever has begun in time gets to the end
    if (open && v.relay) throw new No("relay");
  } catch (no) {
    if (!(no instanceof No)) throw no;
    videos.add(first ? "clip: " + no.why : "refused");
    return first ? send(s, head, clip(no.why, list && PASSING.has(no.why) ? set.pause : 0), M3U8) : refuse(s, PASSING.has(no.why) ? 503 : 410);
  }
  if (first) {
    if (!head) videos.add("plays");
    return send(s, head, v.main.replaceAll("%", set.media + base), M3U8);
  }
  if (n) return mark ? pass(videos, relay, q, s, v, k, Number(n)) : refuse(s, 404);
  const f = v.files[what];
  if (!f) return refuse(s, 404);
  if (k === "v" && !head && !Buffer.isBuffer(f)) tally.played(ip, open);   // its list: a player asks for it once, and a yt-dlp does not
  if (Buffer.isBuffer(f)) return send(s, head, f, "application/octet-stream");
  if (/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/.test(q.headers["accept-encoding"] ?? "")) return send(s, head, f.packed, M3U8, { "Content-Encoding": "gzip" });
  const more = { "Content-Type": M3U8, "Content-Length": f.size, "Cache-Control": KEPT };
  if (head) { s.writeHead(200, more); return void s.end(); }
  // unpacked on the way out, bit by bit, and no faster than everything else that is passed on: the list of a night is some MB long, and many
  // may ask for it at once
  try {
    await unpacking.do(async () => {
      if (s.destroyed) return;
      const late = setTimeout(() => s.destroy(), set.slow);
      s.writeHead(200, more);
      await pipeline(Readable.from([f.packed]), zlib.createGunzip(), async function* (all) { for await (const x of all) { await relay.turn(x.length); yield x; } }, s).catch(() => {});       // the player has gone
      clearTimeout(late);
    });
  } catch { refuse(s, 503); }          // too many before this one
  return undefined;
}
const unpacking = new Turns(set.open);

/** One piece of picture (k = v) or sound (a), the whole or a part of it */
async function pass(videos, relay, q, s, v, k, n) {
  if (!v.relay.pieces[k]?.[n]) return refuse(s, 404);
  const more = { "Content-Type": k === "v" ? "video/mp4" : "audio/mp4", "Cache-Control": KEPT, "Accept-Ranges": "bytes" };
  if (q.method === "HEAD") { s.writeHead(200, more); return void s.end(); }                   // without its length: nothing is fetched for that
  if (s.destroyed) return undefined;
  let p, from = 0, to, part = false;
  try {
    p = await relay.get(v, k, n, s);
    if (s.destroyed) return undefined;                                     // gone in the meantime
    to = p.size - 1;
    const m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range ?? "");
    if (m && (m[1] || m[2])) {
      part = true;
      if (m[1]) { from = Number(m[1]); if (m[2]) to = Math.min(to, Number(m[2])); } else from = Math.max(0, p.size - Number(m[2]));
    }
    if (from <= to && !relay.within(0)) throw new No("busy", "OURS");
  } catch (no) {
    if (!(no instanceof No)) throw no;
    videos.add("piece: " + no.why);
    if (no.code !== "OURS") say(`no piece: ${no.why} ${no.code}`);
    return refuse(s, no.why === "expired" ? 410 : 503);
  }
  if (from > to) { s.writeHead(416, { ...more, "Content-Range": `bytes */${p.size}`, "Content-Length": 0 }); return void s.end(); }
  const gone = new AbortController(), late = setTimeout(() => s.destroy(), set.slow);
  s.once("close", () => { clearTimeout(late); gone.abort(); });
  s.writeHead(part ? 206 : 200, { ...more, ...(part ? { "Content-Range": `bytes ${from}-${to}/${p.size}` } : {}), "Content-Length": to - from + 1 });
  try {
    let at = 0;
    for (const all of p.parts) {
      const x = all.subarray(Math.max(0, from - at), Math.max(0, to + 1 - at));
      at += all.length;
      for (let i = 0; i < x.length; i += 64 << 10) {
        const some = x.subarray(i, i + (64 << 10));
        await relay.turn(some.length, gone.signal);
        relay.within(some.length, true);
        tally.add("bytes", some.length);
        if (!s.write(some)) await once(s, "drain", { signal: gone.signal });
      }
    }
    s.end();
  } catch { s.destroy(); }             // the player has gone
  return undefined;
}

async function play_in(all, q, s, [upper, lower, place, why, id]) {
  const { world } = all, head = q.method === "HEAD", ip = asker(q);
  if (upper) { if (!head) world.upper(ip, upper); return send(s, head, DOT, "image/png"); }
  if (lower) return send(s, head, head ? "" : await world.lower(ip, lower), "text/plain; charset=utf-8");
  if (why) return send(s, head, clip(why), M3U8);
  if (id) {
    // it leads on only when there is something to play. Otherwise anybody could have signed addresses made here, and with them use up looks
    try {
      if (!world.tried(ip, id)) throw new No("busy", "OURS");
      const [, name] = await world.find(id, ip, true);
      return play(all, q, s, name, HOUR, address(name).base, ["play.m3u8"], world.who);
    } catch (no) {
      if (!(no instanceof No)) throw no;
      world.videos.add("clip: " + no.why);
      return send(s, head, clip(no.why, PASSING.has(no.why) ? set.pause : 0), M3U8);
    }
  }
  const p = world.tried(ip, place) ? world.plays(Number(place)) : null;
  if (!p) { world.videos.add("clip: expired"); return send(s, head, clip("expired"), M3U8); }
  return play(all, q, s, p.id, HOUR, address(p.id).base, ["play.m3u8"], world.who);
}

async function make(all, q, s) {
  const { videos } = all;
  // this type of content cannot come from a page of another site without the browser asking first
  if ((q.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() !== "application/json") return refuse(s, 400);
  const parts = [];
  let size = 0, text, token;
  try { for await (const x of q) { size += x.length; if (size > 12288) return refuse(s, 400); parts.push(x); } } catch { return refuse(s, 400); }       // broken off
  try { ({ text, token } = JSON.parse(Buffer.concat(parts))); } catch { /* below */ }
  if (typeof text !== "string") return refuse(s, 400);
  const [kind, what] = find(text), ip = asker(q);
  let r, by;
  try {
    if (kind !== "video") throw new No(kind, what);
    by = await side(all, ip, what, token);
    const v = await videos.get(what, true, by, ip), { base, until } = address(v.id);
    videos.add("made");
    tally.asked("page", ip);
    r = { ok: true, id: v.id, title: v.title, seconds: v.seconds, height: v.height, rate: v.rate, sound: v.sound, path: set.media + base + "play.m3u8", until };
  } catch (no) {
    if (!(no instanceof No)) throw no;
    r = { ok: false, why: no.why, code: no.code };
    if (by === "other" && no.code === "OURS") r.check = true;              // with a good token it might work: the page tries once more, and that one counts
    else if (kind === "video") tally.asked("page", ip, no.why);
  }
  return send(s, false, JSON.stringify(r), JSON_TYPE);
}

function send(s, head, body, type, more = {}) {
  s.writeHead(200, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": KEPT, ...more });
  s.end(head ? undefined : body);
}

function refuse(s, code) {
  if (!s.headersSent) s.writeHead(code, { "Content-Length": 0, "Cache-Control": KEPT, Connection: "close" });
  s.end();
}

const lines = file => { try { return fs.readFileSync(file, "ascii").split(/\s+/).filter(Boolean); } catch { return []; } };
/** The two keys of Turnstile: the one for the page, and the secret one. Nothing when the file is empty or something else. The first one is shown to
 *  everybody, so it must not be the secret one: that is longer than 32 characters, and a key for a page is not */
export const readKeys = file => {
  const all = lines(file), [site, key] = all;
  return all.length === 2 && /^\dx[\w-]{16,30}$/.test(site) && /^\dx[\w-]{16,100}$/.test(key) && site !== key ? all : [];
};

export function readSecret(file) {
  const s = fs.readFileSync(file, "ascii").trim();
  if (!/^[0-9a-f]{64}$/i.test(s)) throw new Error("no secret (64 hex digits)");
  return Buffer.from(s, "hex");
}

/** What is done without being asked, every half minute: a look at the site, when it is time for one */
export async function round(videos) {
  if (health.due()) await health.look(videos);
}

/** What the unit says -> what is wrong with it, or "" */
export function settings({ TV_VIDEO_NAME: name = "", TV_VIDEO_MEDIA: media = "", TV_VIDEO_RELAY: relay = "", TV_VIDEO_OPEN: open = "" }) {
  if (name && !new RegExp(`^${HOST}$`).test(name)) return "TV_VIDEO_NAME has to be the name of the page";
  if (media && !new RegExp(`^https://${HOST}$`).test(media)) return "TV_VIDEO_MEDIA has to be https://<name>";
  if (!["on", "off", ""].includes(relay)) return "TV_VIDEO_RELAY has to be on or off";
  if (!["on", "off", ""].includes(open)) return "TV_VIDEO_OPEN has to be on or off";
  Object.assign(set, { name, media, relay: relay === "on", others: open === "on" });
  return "";
}

/** tv-video.mjs: as tv-video.service starts it. Its way in is the socket of tv-video.socket, a file, and not a port: what a player does not
 *  take would lie in the memory for connections otherwise, up to some MB each, and there is little of it for the whole machine
 *  tv-video.mjs <port> <folder>: for trying it out. In the folder: secret; turnstile may be empty, or not there.
 *  tv-video.mjs world https://<name> <folder>: the addresses for a world, one in a line. Not to be shown to anybody
 *  tv-video.mjs turnstile <folder>: are the keys good? */
async function main([what, ...more]) {
  const wrong = settings(process.env);
  if (wrong) { console.error("tv-video: " + wrong); process.exit(1); }
  const folder = more.pop() ?? process.env.CREDENTIALS_DIRECTORY ?? "", at = name => path.join(folder, name);
  const keys = at("turnstile"), check = new Check(readKeys(keys));
  if (what === "turnstile") return void console.log("turnstile: " + (!check.key && lines(keys).length ? "NOT USED: there have to be two, first the one for the page" : await check.tell()));
  const site = what === "world" && more.length === 1 && new RegExp(`^(https://${HOST})/?$`).exec(more[0])?.[1];
  if (what === "world" && !site) { console.error("tv-video: which name? tv-video.mjs world https://<name> <folder of the secret>"); process.exit(1); }
  try { use(readSecret(at("secret"))); }
  catch (e) { console.error("tv-video: " + (e.code === "EACCES" ? "the secret can only be read as root" : "no secret (64 hex digits), so there is nothing to sign with")); process.exit(1); }
  process.on("uncaughtException", e => { console.error("fatal: " + where(e)); process.exit(1); });
  const videos = new Videos(), world = new World(videos), relay = new Relay();
  const open = set.others ? new World(videos, "open") : null;
  if (what === "world") return void process.stdout.write(world.list(site).join("\n") + "\n");
  const { RUNTIME_DIRECTORY: memory, STATE_DIRECTORY: disk } = process.env, places = memory && path.join(memory, "places"), counts = disk && path.join(disk, "counts");
  const save = () => { if (places) world.save(places, relay); if (places && open) open.save(places + ".open", relay); if (counts) tally.save(counts); };
  if (places && open) open.load(places + ".open", relay);
  if (places) world.load(places, relay);
  if (counts) tally.load(counts);
  setInterval(() => { for (const x of [videos, world, open]) x?.tidy(); save(); }, MIN);            // saved for the day on which it falls over
  const look = () => round(videos).catch(e => say("error: " + where(e)));
  setInterval(look, MIN / 2);
  look();
  process.on("SIGTERM", () => { save(); process.exit(0); });
  if (!what && process.env.LISTEN_FDS !== "1") { console.error("tv-video: there is no way in: start tv-video.socket"); process.exit(1); }
  serve(videos, world, relay, check, open).listen(what ? { port: Number(what), host: "127.0.0.1" } : { fd: 3 });
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) main(process.argv.slice(2));
