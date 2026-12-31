// Tests of tv-video.mjs: node --test server/tv-video.test.mjs
// Nothing goes out to the net: the site is played by a small server in here, which can also be slow, busy, gone or strange.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { address, Check, find, health, NOTICES, outside, readKeys, readSecret, Relay, round, serve, set, settings, sign, tally, use, Videos, who, World } from "./tv-video.mjs";

const HOUR = 3600e3, usual = structuredClone(set);
use(Buffer.from("11".repeat(32), "hex"));

// ---- the site

const KEY = { v: Buffer.from("picture key 1234"), a: Buffer.from("sound key 567890") };
let films, hits, asked;                // number -> what is different about it; how often each kind was asked; every request
const film = (id, more = {}) => { films[id] = { title: "The film " + id, seconds: 320, tall: 720, sound: true, ...more }; };
const k_ = file => file[0];
const piece = (id, k, file, n) => Buffer.from(`${id} ${k} ${file} ${n} `.repeat(200));
const list = (id, k, f, n = "s") => f.list?.(k) ?? (f.bound ? list(id, k, {}).replaceAll(f.bound === "late" ? /asset\.domand(?!.*init)/g : "asset.domand", "delivery.domand").replaceAll(/\?Policy=a_[^"\n]*/g, "?sh=x&session=" + n).replace("session=s", "session=" + n) : null) ?? ["#EXTM3U", "#EXT-X-VERSION:6", "#EXT-X-TARGETDURATION:6", "#EXT-X-MEDIA-SEQUENCE:1", "#EXT-X-PLAYLIST-TYPE:VOD",
  `#EXT-X-MAP:URI="https://asset.domand.nicovideo.jp/${id}/${k}/init?Policy=a_&Signature=b~"`,
  `#EXT-X-KEY:METHOD=AES-128,URI="https://delivery.domand.nicovideo.jp/${id}/${k}.key?session=s",IV=0x0123`,
  "#EXTINF:6.0,", `https://asset.domand.nicovideo.jp/${id}/${k}/01?Policy=a_`, "#EXTINF:5.5,", `https://asset.domand.nicovideo.jp/${id}/${k}/02?Policy=a_`, "#EXT-X-ENDLIST"].join("\n");

const site = http.createServer(async (q, s) => {
  const host = q.headers["x-host"], u = new URL("https://" + host + q.url), parts = [];
  for await (const x of q) parts.push(x);
  if (host === "challenges.cloudflare.com") return cloudflare(q, s, u.pathname, Buffer.concat(parts).toString());
  asked.push({ host, path: u.pathname, method: q.method, headers: q.headers, body: Buffer.concat(parts).toString() });
  const end = (status, body, headers = {}) => { s.writeHead(status, headers); s.end(typeof body === "object" && !Buffer.isBuffer(body) ? JSON.stringify(body) : body); };
  const no = (status, errorCode, data) => end(status, { meta: { status, errorCode }, ...(data ? { data } : {}) });
  let m;
  if ((m = /^\/api\/watch\/v3_guest\/([a-z0-9]+)$/.exec(u.pathname)) && host === "www.nicovideo.jp") {
    hits.watch = (hits.watch ?? 0) + 1;
    const f = films[m[1]];
    if (!f) return no(404, "NOT_FOUND");
    if (f.wait) await sleep(f.wait);
    if (f.no) return no(...f.no);
    if (f.raw) return end(...f.raw);
    const videos = f.videos ?? [["video-h264-1440p", 5, 9e6], ["video-h264-720p", 3, 2e6], ["video-h264-360p", 1, 5e5]].map(([id, qualityLevel, bitRate]) => ({ id, isAvailable: true, qualityLevel, bitRate }));
    const audios = f.sound ? [["audio-aac-64kbps", 0], ["audio-aac-192kbps", 1]].map(([id, qualityLevel]) => ({ id, isAvailable: true, qualityLevel, bitRate: 1 })) : [];
    return end(200, { meta: { status: 200 }, data: { video: { id: f.id ?? m[1], title: f.title, duration: f.seconds }, payment: { video: { ...f.payment } },
      media: f.closed ? null : { domand: { accessRightKey: "right " + m[1], videos, audios } } } });
  }
  if ((m = /^\/v1\/watch\/([a-z0-9]+)\/access-rights\/hls$/.exec(u.pathname)) && host === "nvapi.nicovideo.jp") {
    hits.rights = (hits.rights ?? 0) + 1;
    const f = films[m[1]];
    if (f.rights) return no(...f.rights);
    if (q.method !== "POST" || q.headers["x-access-right-key"] !== "right " + m[1]) return no(400, "INVALID_PARAMETER");
    return end(201, { meta: { status: 201 }, data: { contentUrl: f.content ?? `https://delivery.domand.nicovideo.jp/${m[1]}/master.m3u8?session=${f.bound ? hits.rights : "s"}`, createTime: new Date().toISOString(), expireTime: new Date(Date.now() + (f.lasts ?? 24 * HOUR)).toISOString() } },
      { "Set-Cookie": ["nicosid=1.2; path=/", "domand_bid=ours; Max-Age=86400; path=/; domain=nicovideo.jp; secure; HttpOnly"] });
  }
  if ((m = /^\/([a-z0-9]+)\/(.+)$/.exec(u.pathname)) && films[m[1]]) {
    const f = films[m[1]], w = f.sound ? ',AUDIO="audio-aac-192kbps"' : "", n = u.searchParams.get("session");
    if (host === "asset.domand.nicovideo.jp") return end(f.piece ?? 206, "x");
    if (m[2].endsWith("init") && f.bound === "late") { hits.pieces = (hits.pieces ?? 0) + 1; return end(200, piece(m[1], k_(m[2]), "init", n)); }
    if (q.headers.cookie !== "domand_bid=ours") return end(403, "");
    if (m[2] === "master.m3u8") {
      return end(200, f.master ?? `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n${f.sound ? `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-aac-192kbps",NAME="Main Audio",DEFAULT=YES,URI="https://delivery.domand.nicovideo.jp/${m[1]}/a.m3u8?session=${n}"\n` : ""}` +
        `#EXT-X-STREAM-INF:BANDWIDTH=2400000,AVERAGE-BANDWIDTH=2000000,CODECS="avc1.64001f${f.sound ? ",mp4a.40.2" : ""}",RESOLUTION=${f.size ?? "1280x720"},FRAME-RATE=29.970${w}\nhttps://delivery.domand.nicovideo.jp/${m[1]}/v.m3u8?session=${n}\n`);
    }
    const k = m[2][0];
    if (m[2].endsWith(".m3u8")) { hits.lists = (hits.lists ?? 0) + 1; if (f.hangs) await sleep(f.hangs); return end(200, list(m[1], k, f, n), {}); }
    if (m[2].endsWith(".key")) return end(200, f.key?.(k) ?? (f.bound ? Buffer.from(`${k} ${n}`.padEnd(16)) : KEY[k]));
    if (f.bound) { hits.pieces = (hits.pieces ?? 0) + 1; if (f.slow) await sleep(f.slow); if (f.cut) { s.writeHead(200); s.write(Buffer.alloc(f.cut)); return void setTimeout(() => s.destroy(), 20); } return end(f.piece ?? 200, f.big ? Buffer.alloc(f.big) : piece(m[1], k, m[2].slice(2), n)); }
  }
  end(404, "");
});

// ---- Cloudflare: a token is good once

const KEYS = ["0x4AAAAAAA_the_one_for_the_page", "0x4AAAAAAA_the_secret_one_123456789"];            // as long as the real ones: the secret one is longer
let checked, cloud;                      // what it was told, and what it says instead of the truth
function cloudflare(q, s, file, body) {
  const said = Object.fromEntries(new URLSearchParams(body)), before = checked.some(x => x.response === said.response), end = (d, status = 200) => { s.writeHead(status); s.end(typeof d === "string" ? d : JSON.stringify(d)); };
  checked.push(said);
  assert.deepEqual([q.method, file, q.headers["content-type"], q.headers.cookie], ["POST", "/turnstile/v0/siteverify", "application/x-www-form-urlencoded", undefined]);
  if (cloud) return cloud(end, s);
  if (said.secret !== KEYS[1]) return end({ success: false, "error-codes": ["invalid-input-secret"] });
  if (!said.response.startsWith("0.good")) return end({ success: false, "error-codes": ["invalid-input-response"] });
  end(before ? { success: false, "error-codes": ["timeout-or-duplicate"] } : { success: true, challenge_ts: new Date().toISOString(), hostname: "nico.example.com", "error-codes": [], action: "make", cdata: "" });
}

// ---- ours

let server, videos, world, relay, base, log;
const get = async (file, headers = {}, how = {}) => {
  const r = await fetch(base + file, { ...how, headers: { "accept-encoding": "identity", ...headers } });
  const body = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get("content-type"), length: Number(r.headers.get("content-length")), cache: r.headers.get("cache-control"), body, text: body.toString() };
};
const make = async (text, token, from = {}) => JSON.parse((await get("/make", { "content-type": "application/json", ...from }, { method: "POST", body: JSON.stringify({ text, token }) })).text);
/** Ten seconds that say why */
const clip = (r, why) => {
  assert.equal(r.status, 200);
  const one = `#EXTINF:10.0,\n/notice/${why}.ts\n`, [head, ...rest] = r.text.split("#EXT-X-PLAYLIST-TYPE:VOD\n");
  assert.ok(head.startsWith("#EXTM3U\n") && rest.length === 1);
  assert.equal(rest[0], one + "#EXT-X-ENDLIST\n");
};
const start = async (check = new Check()) => {
  videos = new Videos(); relay = new Relay(); world = new World(videos); server = serve(videos, world, relay, check);
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
};

before(async () => {
  await new Promise(ok => site.listen(0, "127.0.0.1", ok));
  outside.request = (u, how, then) => http.request({ host: "127.0.0.1", port: site.address().port, path: u.pathname + u.search, method: how.method, signal: how.signal, headers: { ...how.headers, "x-host": u.hostname } }, then);
});
after(() => { site.closeAllConnections(); site.close(); });
beforeEach(async t => { Object.assign(set, structuredClone(usual), { relay: true }); tally.clear(); health.clear(); films = {}; hits = {}; asked = []; checked = []; cloud = null; log = []; t.mock.method(console, "error", x => log.push(x)); await start(); });
afterEach(() => {
  server.closeAllConnections(); server.close();
  for (const x of asked) assert.equal(x.headers["user-agent"], set.name ? `tv-video/1.0 (+https://${set.name}/)` : "tv-video/1.0");         // in every test: the site can see who asks
  for (const line of log) assert.doesNotMatch(line, /https?:|nicovideo|session|\/v\/|\/w\/|\b(?:sm|so|nm|nl|ss)\d|\d+\.\d+\.\d+\.\d+|film/i, "the log says too much");
});

test("what can be pasted", () => {
  for (const [text, id] of Object.entries({
    "https://www.nicovideo.jp/watch/sm9": "sm9", "https://www.nicovideo.jp/watch/sm9?ref=search&from=10": "sm9", "http://nicovideo.jp/watch/SM9#x": "sm9", "sp.nicovideo.jp/watch/so58123456": "so58123456",
    "https://nico.ms/sm9": "sm9", "https://nico.ms/sm9?from=30": "sm9", "https://www.nicovideo.jp/shorts/ss58123457": "ss58123457", "https://www.nicovideo.jp/watch/1234567890": "1234567890",
    "https://www.nicovideo.life/watch?v=sm9": "sm9", "https://www.nicovideo.life/watch?a=1&v=sm9": "sm9", "見て！ https://www.nicovideo.jp/watch/sm9 おすすめ": "sm9", "https%3A%2F%2Fwww.nicovideo.jp%2Fwatch%2Fsm9": "sm9",
    "ｈｔｔｐｓ：／／ｗｗｗ．ｎｉｃｏｖｉｄｅｏ．ｊｐ／ｗａｔｃｈ／ｓｍ９": "sm9", "sm9": "sm9", " nm58123458\n": "nm58123458", "100% sm9": "sm9", [address("sm9").base + "play.m3u8"]: "sm9",
  })) assert.deepEqual(find(text), ["video", id], text);
  for (const [text, kind, what = ""] of [
    ["https://live.nicovideo.jp/watch/lv123", "live"], ["lv345678", "live"], ["https://nico.ms/lv123", "live"], ["https://www.nicovideo.jp/user/1/mylist/2", "page"], ["https://ch.nicovideo.jp/abc", "page"],
    ["https://www.youtube.com/watch?v=sm9", "direct", "YouTube"], ["https://youtu.be/abc", "direct", "YouTube"], ["https://x.com/a/status/1", "direct", "X"], ["https://example.com/sm9", "site"],
    ["https://nicovideo.jp.example.com/", "site"], ["https://notyoutube.com/", "site"], ["https://a@example.com/", "site"], ["", "nothing"], ["おはよう", "nothing"], ["asm9", "nothing"], ["sm9x", "nothing"], ["sm1234567890123", "nothing"], ["12345", "nothing"],
  ]) assert.deepEqual(find(text), [kind, what], text);
});

test("a video from the paste to the keys", async () => {
  film("sm9", { title: "  A <b>title</b>\n| of it  ", id: "sm9" });
  const r = await make("https://www.nicovideo.jp/watch/sm9");
  assert.equal(r.ok, true);
  assert.deepEqual([r.id, r.title, r.seconds, r.height, r.rate, r.sound], ["sm9", "A <b>title</b> | of it", 320, 720, 30, true]);
  assert.ok(r.until - Date.now() > 24 * HOUR && r.until - Date.now() <= 25 * HOUR);
  const dir = r.path.slice(0, -"play.m3u8".length), first = await get(r.path);
  assert.equal(first.type, "application/vnd.apple.mpegurl");
  assert.equal(first.cache, "no-store, no-transform");
  assert.deepEqual(first.text.split("\n").filter(x => x && !x.startsWith("#")), [dir + "main.m3u8"]);       // one address, for every yt-dlp
  const main = await get(dir + "main.m3u8");
  assert.equal(main.text, `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Main Audio",DEFAULT=YES,URI="${dir}a.m3u8"\n` +
    `#EXT-X-STREAM-INF:BANDWIDTH=2400000,AVERAGE-BANDWIDTH=2000000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=29.970,AUDIO="sound"\n${dir}v.m3u8\n`);
  assert.equal((await get(r.path, { "user-agent": "NSPlayer/12.00.26100.1 WMFSDK/12.00" })).text, main.text);    // a player that opens it without a yt-dlp
  for (const k of "va") {
    const l = await get(`${dir}${k}.m3u8`);
    assert.equal(l.text, list("sm9", k, films.sm9).replace(/URI="https:[^"]+\.key[^"]*"/, `URI="${k}.key"`) + "\n");
    assert.equal(l.length, l.body.length);
    const packed = await fetch(base + `${dir}${k}.m3u8`, { headers: { "accept-encoding": "gzip" } });
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.equal(await packed.text(), l.text);
    assert.deepEqual((await get(`${dir}${k}.key`)).body, KEY[k]);
  }
  assert.deepEqual(hits, { watch: 1, rights: 1, lists: 2 });               // the site was asked once for all this
  const rights = asked.find(x => x.path.endsWith("/hls"));
  assert.deepEqual(JSON.parse(rights.body), { outputs: [["video-h264-720p", "audio-aac-192kbps"]] });       // not the 1440p
  assert.ok(asked.filter(x => x.host.startsWith("asset")).every(x => !x.headers.cookie && x.headers.range === "bytes=0-0"));      // a piece is tried as a player would
  assert.deepEqual(log, []);
});

test("the site is told whose page it is that asks", async () => {
  set.name = "nico.example.com";
  film("sm9", { bound: true });
  await make("sm9");
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8"));
  for (const x of names(await get(v))) await get(dir + x);
  assert.deepEqual([new Set(asked.map(x => x.headers["user-agent"])), hits], [new Set(["tv-video/1.0 (+https://nico.example.com/)"]), { watch: 1, rights: 1, lists: 2, pieces: 3 }]);
});

test("ten at once, one look", async () => {
  film("sm9", { wait: 60 });
  const dir = address("sm9").base, all = await Promise.all(Array.from({ length: 10 }, () => get(dir + "main.m3u8")));
  assert.ok(all.every(r => r.text === all[0].text && r.text.includes("v.m3u8")));
  assert.deepEqual(hits, { watch: 1, rights: 1, lists: 2 });
});

test("without a sound, upright, 1080p", async () => {
  film("sm1", { sound: false }); film("ss2", { size: "720x1280" });
  film("sm3", { videos: [["video-h264-720p", true], ["video-h264-1080p", true], ["video-h264-1080p-low", false]].map(([id, isAvailable]) => ({ id, isAvailable, qualityLevel: 1, bitRate: 1 })) });
  const r = await make("sm1");
  assert.equal(r.sound, false);
  assert.doesNotMatch((await get(address("sm1").base + "main.m3u8")).text, /AUDIO|a\.m3u8|mp4a/);
  assert.equal((await get(address("sm1").base + "a.m3u8")).status, 404);
  assert.equal((await make("ss2")).height, 720);
  await make("sm3");
  assert.match(asked.findLast(x => x.path.endsWith("/hls")).body, /"video-h264-1080p"/);
});

test("why there is nothing to play", async () => {
  const no = (reasonCode, more) => [403, "FORBIDDEN", { reasonCode, ...more }];
  for (const [id, more, why, what = why] of [
    ["sm1", { no: [400, "FORBIDDEN", { reasonCode: "DELETE_VIDEO" }] }, "refused", "none"], ["sm2", { no: no("DELETED_VIDEO") }, "gone"], ["sm3", { no: no("HIDDEN_VIDEO") }, "private"],
    ["sm4", { no: no("HIDDEN_VIDEO", { publishScheduledAt: "2027-01-01T00:00:00+09:00" }) }, "later", "private"], ["sm5", { no: no("HARMFUL_VIDEO") }, "sensitive"], ["sm6", { no: no("CHANNEL_MEMBER_ONLY") }, "member"],
    ["sm7", { no: no("PREMIUM_ONLY") }, "premium"], ["sm8", { no: no("DOMESTIC_VIDEO") }, "region"], ["sm10", { closed: true, payment: { isPpv: true, isPremium: true } }, "paid"], ["sm11", { closed: true, payment: { isAdmission: true } }, "member"],
    ["sm12", { closed: true, payment: { isContinuationBenefit: true } }, "member"], ["sm13", { closed: true, payment: { isPremium: true } }, "premium"], ["sm14", { closed: true }, "none"], ["sm15", { videos: [] }, "none"],
    ["sm16", { videos: [{ id: "video-h264-1440p", isAvailable: true }] }, "none"],
  ]) {
    film(id, more);
    const r = await make(id), n = hits.watch;
    assert.deepEqual([r.ok, r.why], [false, why], id);
    clip(await get(address(id).base + "main.m3u8"), what);
    assert.equal((await get(address(id).base + "v.m3u8")).status, 410);
    assert.equal(hits.watch, n);       // a clear no is remembered
  }
  assert.equal((await make("sm404")).why, "gone");
  assert.deepEqual(log, []);
});

test("the site is busy, down or has changed", async () => {
  Object.assign(set, { unsure: 0, many: [1000, 60e3] });
  const other = "https://example.com/x", line = (k, f) => ["#EXTM3U", ...f, "#EXTINF:6,", "https://asset.domand.nicovideo.jp/1", "#EXT-X-ENDLIST"].join("\n"), key = u => `#EXT-X-KEY:METHOD=AES-128,URI="${u}"`, good = key("https://delivery.domand.nicovideo.jp/sm9/v.key");
  for (const [more, why, code] of [
    [{ raw: [503, "<html>"] }, "down", "watch 503"], [{ raw: [200, "<html>"] }, "changed", "watch 200"], [{ raw: [302, "", { location: "https://www.nicovideo.jp/api/watch/v3_guest/sm1" }] }, "changed", "watch 302"],
    [{ raw: [200, { meta: { status: 200 }, data: {} }] }, "changed"], [{ rights: [500, "X"] }, "down", "rights 500"], [{ content: other }, "changed", "address"], [{ content: "https://delivery.domand.nicovideo.jp.example.com/sm9/master.m3u8" }, "changed", "address"],
    [{ content: "http://delivery.domand.nicovideo.jp/sm9/master.m3u8" }, "changed", "address"], [{ content: "https://delivery.domand.nicovideo.jp:444/sm9/master.m3u8" }, "changed", "address"], [{ content: "https://a@delivery.domand.nicovideo.jp/sm9/master.m3u8" }, "changed", "address"],
    [{ master: "hello" }, "changed", "master"], [{ master: "#EXTM3U\n" }, "changed", "master"], [{ lasts: -60e3 }, "changed", "expireTime"], [{ key: () => "short" }, "changed", "key"], [{ piece: 500 }, "down", "piece 500"], [{ piece: 404 }, "changed", "piece 404"],
    [{ list: k => line(k, [good, good]) }, "changed", "key line"], [{ list: k => line(k, [key(other)]) }, "changed", "key line"], [{ list: k => line(k, []) }, "changed", "list"], [{ list: k => line(k, [good, `#EXT-X-MAP:URI="${other}"`]) }, "changed", "piece"],
    [{ list: k => line(k, [good, `#EXT-X-SOMETHING:URI="${other}"`]) }, "changed", "tag"], [{ list: k => line(k, [good]).replace("#EXT-X-ENDLIST", "") }, "changed", "list"], [{ list: k => line(k, [good]).replace("asset.domand.nicovideo.jp", "example.com") }, "changed", "piece"],
    [{ list: k => line(k, [good.replace("AES-128", "SAMPLE-AES")]) }, "changed", "key line"],
  ]) {
    film("sm9", more);
    const r = await make("sm9");
    assert.deepEqual([r.ok, r.why], [false, why], JSON.stringify(more));
    if (code) assert.equal(r.code, code);
    clip(await get(address("sm9").base + "main.m3u8"), "site");
    assert.equal((await get(address("sm9").base + "v.key")).status, 503);
  }
  assert.ok(asked.every(x => /(^|\.)nicovideo\.jp$/.test(x.host)));        // never was anybody else asked
  film("sm9");
  assert.equal((await make("sm9")).ok, true);                              // and it all works again
  film("sm10", { raw: [429, "<html>"] });
  assert.equal((await make("sm10")).why, "busy");
  const n = asked.length;
  film("sm11");
  assert.deepEqual([(await make("sm11")).why, asked.length], ["busy", n]);  // the site has said "too many": then it is left alone
  const { quiet } = videos;
  assert.deepEqual([await make("sm11"), videos.quiet], [{ ok: false, why: "busy", code: "QUIET" }, quiet]);     // that is no limit of ours, and the pause does not grow by it
  assert.equal((await make("sm9")).ok, true);                              // what is known goes on
});

test("a look that has failed asks for nothing more", async () => {
  film("sm9", { list: k => k === "v" ? "#EXTM3U\nsomething else" : null });
  assert.equal((await make("sm9")).why, "changed");
  await sleep(150);
  assert.deepEqual(asked.filter(x => x.path.startsWith("/sm9/a")).map(x => x.path), []);
  film("sm10");                                                             // and the next one has its turn
  assert.equal((await make("sm10")).ok, true);
});

test("the site is slow", async () => {
  Object.assign(set, { budget: 300, step: 150, wait: 200, unsure: 0 });
  film("sm9", { wait: 1000 });
  let t = Date.now();
  assert.equal((await make("sm9")).why, "down");
  assert.ok(Date.now() - t < 400);
  await sleep(200);
  film("sm9");
  assert.equal((await make("sm9")).ok, true);
  Object.assign(set, { looks: 1 });
  videos.turns.free = 1;
  film("sm1", { wait: 120 }); film("sm2", { wait: 120 }); film("sm3", { wait: 120 });
  Object.assign(set, { budget: 1000, step: 500, wait: 1000 });
  assert.deepEqual((await Promise.all([make("sm1"), make("sm2"), make("sm3")])).map(r => r.ok), [true, true, true]);                  // one after the other
  assert.deepEqual([videos.turns.free, videos.turns.line.length, videos.looking.size], [1, 0, 0]);
  Object.assign(set, { wait: 60 });
  film("sm4", { wait: 200 }); film("sm5");
  const [a, b] = await Promise.all([make("sm4"), make("sm5")]);
  assert.deepEqual([a.why, b.why], ["down", "busy"]);
  await sleep(250);
  assert.deepEqual([videos.turns.free, videos.turns.line.length, videos.looking.size], [1, 0, 0]);
  assert.equal((await make("sm4")).ok, true);                              // the look went on, and its result was kept
});

test("the site is slow with the list of the picture: that is what is said, not that we are busy", async () => {
  set.budget = 200;
  film("sm9", { hangs: 1000 });
  assert.deepEqual(await make("sm9"), { ok: false, why: "down", code: "SLOW" });
});

test("not more looks than allowed", async () => {
  Object.assign(set, { many: [3, 60e3] });
  for (const n of [1, 2, 3, 4]) film("sm" + n);
  assert.deepEqual([(await make("sm1")).ok, (await make("sm2")).ok, (await make("sm3")).ok, (await make("sm4")).why, (await make("sm1")).ok], [true, true, true, "busy", true]);
  assert.equal(hits.watch, 3);
  await upper(4);
  assert.equal(row(await lower(4), 4)[2], "sm4");                          // the page has not used up what the worlds have, not even for the same video
  Object.assign(set, { many: [1000, 60e3], nos: 3 });
  for (let i = 0; i < 9; i++) assert.equal((await make("sm" + (500 + i))).why, "gone");
  assert.equal(videos.nos.size, 3);    // refusals do not pile up
});

test("one address of the net does not get all the looks of the page", async () => {
  Object.assign(set, { many: [5, 60e3, 2] });
  for (let n = 1; n < 12; n++) film("sm" + n);
  const [a, b, c] = ["198.51.100.1", "2001:db8:1:2::3", "198.51.100.3"].map(x => ({ "x-real-ip": x })), ask = async (n, ip) => (await make("sm" + n, undefined, ip)).why;
  assert.deepEqual([await ask(1, a), await ask(2, a), await ask(3, a), await ask(1, a)], [undefined, undefined, "busy", undefined]);     // what is here already costs nothing
  assert.deepEqual([await ask(3, b), await ask(4, { "x-real-ip": "2001:db8:1:2:ffff::9" }), await ask(5, b)], [undefined, undefined, "busy"]);         // a house with IPv6 is one
  // whoever plays the addresses that he has collected is counted in the same way
  const main = async (n, ip) => /notice/.test((await get(address("sm" + n).base + "main.m3u8", ip)).text);
  assert.deepEqual([await main(5, a), await main(5, c), await main(5, a), await main(6, c)], [true, false, false, true]);      // the last one: all five are used up
  // the worlds have a limit of their own for that (set.asks)
  for (const n of [7, 8, 9]) { await upper(n, a); assert.equal(row(await lower(n, a), n)[2], "sm" + n); }
});

test("whoever waits for his turn does not wait longer than he has time", async () => {
  film("sm1", { hangs: 600, sound: false }); film("sm2", { sound: false });
  const one = make("sm1");
  await sleep(100);                    // its list does not come yet, and only one is worked on at a time
  set.budget = 150;
  const t = Date.now(), two = await make("sm2");
  assert.deepEqual([two.why, two.code, videos.nos.size], ["busy", "OURS", 0]);       // that says nothing about the video
  assert.ok(Date.now() - t < 350);
  set.budget = 5000;
  const again = make("sm2");
  assert.deepEqual([(await one).ok, (await again).ok], [true, true]);      // and nobody's turn is lost
});

test("a long list is not taken", async () => {
  set.list = 5000;
  film("sm9", { list: k => list("sm9", k, {}).replace("#EXTINF:6.0,", "#x\n".repeat(3000) + "#EXTINF:6.0,") });
  assert.equal((await make("sm9")).why, "long");
  film("sm10", { raw: [200, zlib.gzipSync(Buffer.alloc(3 << 20)), { "content-encoding": "gzip" }] });
  assert.deepEqual((({ why, code }) => [why, code])(await make("sm10")), ["changed", "size"]);
});

test("when the site is asked again", async t => {
  const t0 = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: t0 });
  const dir = address("sm9").base;
  film("sm9", { lasts: 24 * HOUR });
  await get(dir + "main.m3u8");
  t.mock.timers.setTime(t0 + 50 * 60e3);
  await get(dir + "main.m3u8");
  assert.equal(hits.watch, 1);
  t.mock.timers.setTime(t0 + 61 * 60e3);
  await get(dir + "v.m3u8"); await get(dir + "v.key");                     // in the middle of a viewing: what is there
  assert.equal(hits.watch, 1);
  await get(dir + "main.m3u8");
  assert.equal(hits.watch, 2);
  t.mock.timers.setTime(t0 + 122 * 60e3);
  films.sm9.raw = [503, ""];
  assert.match((await get(dir + "main.m3u8")).text, /v\.m3u8/);            // the site is down, what is there still plays
  t.mock.timers.setTime(t0 + 123 * 60e3);
  delete films.sm9.raw; films.sm9.no = [403, "FORBIDDEN", { reasonCode: "DELETED_VIDEO" }];
  clip(await get(dir + "main.m3u8"), "gone");                              // it is gone, then it is gone here, too
  assert.equal((await get(dir + "v.m3u8")).status, 410);
  assert.equal(videos.known.size, 0);
  t.mock.timers.setTime(t0 + 200 * 60e3);
  delete films.sm9.no; films.sm9.lasts = 70 * 60e3; films.sm9.seconds = 1800;          // its signatures will not last to the end
  await get(dir + "main.m3u8"); await get(dir + "main.m3u8");
  assert.equal(hits.watch, 6);
});

test("the picture that every player knows, and no cookie but the one for the lists", async () => {
  film("sm9", { videos: [["video-av1-1080p", 9], ["video-h264-720p", 3]].map(([id, qualityLevel]) => ({ id, isAvailable: true, qualityLevel, bitRate: 1 })) });
  await make("sm9");
  assert.match(asked.find(x => x.path.endsWith("/hls")).body, /"video-h264-720p"/);
  assert.deepEqual([...new Set(asked.filter(x => x.host.startsWith("delivery")).map(x => x.headers.cookie))], ["domand_bid=ours"]);
});

test("a very long list, for a player that does not unpack", async () => {
  film("sm9", { seconds: 36000, list: k => list("sm9", k, {}).replace("#EXTINF:6.0,", "#EXTINF:6.0,\nhttps://asset.domand.nicovideo.jp/sm9/v/00?Policy=a_\n".repeat(30000) + "#EXTINF:6.0,") });
  const dir = address("sm9").base, all = await Promise.all(Array.from({ length: 8 }, () => get(dir + "v.m3u8")));
  assert.ok(all[0].body.length > 1.9e6 && all.every(r => r.length === r.body.length && r.body.equals(all[0].body)));
  assert.ok(videos.known.get("sm9").files["v.m3u8"].packed.length < 20e3);
  set.slow = 100;
  const { port } = server.address(), r = await new Promise(ok => http.get({ host: "127.0.0.1", port, path: dir + "v.m3u8", highWaterMark: 1024 }, ok));
  let over = false;
  r.on("error", () => {}); r.on("close", () => { over = true; });
  await sleep(300);
  r.resume();
  await sleep(200);
  assert.ok(over);                     // whoever does not read is cut off
});

test("an address is for one video, until an hour", async t => {
  film("sm9"); film("sm10");
  const { base: dir, until } = address("sm9"), [, , rest] = dir.split("/"), [, hour, mark] = rest.split(".");
  for (const bad of [`/v/sm10.${hour}.${mark}/`, `/v/sm9.${(parseInt(hour, 36) + 1).toString(36)}.${mark}/`, `/v/sm9.${hour}.${mark.slice(0, -1)}${mark.endsWith("A") ? "B" : "A"}/`]) {
    for (const f of ["play.m3u8", "main.m3u8", "v.m3u8", "v.key"]) assert.equal((await get(bad + f)).status, 403);
  }
  for (const bad of [`${dir}x.m3u8`, `/v/sm9/main.m3u8`, `/v/../make`, `/v/sm9.${hour}.${mark}`, "/", "/make", "/v/", `/V/sm9.${hour}.${mark}/play.m3u8`]) assert.equal((await get(bad)).status, 404);
  assert.deepEqual(asked, []);
  assert.equal(address("sm9").base, dir);
  t.mock.timers.enable({ apis: ["Date"], now: until - 1000 });
  assert.match((await get(dir + "main.m3u8")).text, /v\.m3u8/);
  t.mock.timers.setTime(until + set.grace - 1000);
  assert.equal((await get(dir + "v.key")).status, 200);
  assert.match((await get(dir + "play.m3u8")).text, /main\.m3u8/);
  t.mock.timers.setTime(until + set.grace + 1000);
  clip(await get(dir + "main.m3u8"), "expired");
  assert.match((await get(dir + "play.m3u8")).text, /main\.m3u8/);
  assert.deepEqual([(await get(dir + "v.m3u8")).status, (await get(dir + "v.key")).status], [200, 200]);     // whoever has begun in time gets to the end
  t.mock.timers.setTime(until + set.grace + 319e3);
  assert.equal((await get(dir + "v.key")).status, 200);
  t.mock.timers.setTime(until + set.grace + 321e3);
  assert.deepEqual([(await get(dir + "v.m3u8")).status, (await get(dir + "v.key")).status], [410, 410]);
  assert.equal(hits.watch, 1);
  videos.known.clear();
  t.mock.timers.setTime(until + 25 * HOUR);
  assert.deepEqual([(await get(dir + "v.m3u8")).status, hits.watch], [410, 1]);      // for one so old the site is not even asked
  use(Buffer.from("22".repeat(32), "hex"));
  try { assert.equal((await get(dir + "play.m3u8")).status, 403); assert.notEqual(sign("sm9", hour), mark); } finally { use(Buffer.from("11".repeat(32), "hex")); }
});

test("only what is meant to be asked", async () => {
  film("sm9");
  const dir = address("sm9").base, post = (file, body, type = "application/json") => get(file, { "content-type": type }, { method: "POST", body });
  for (const [r, code] of [[await post("/make", "{"), 400], [await post("/make", '{"text":5}'), 400], [await post("/make", '"sm9"'), 400], [await post("/make", "null"), 400], [await post("/make", '{"text":"sm9"}', "text/plain"), 400],
    [await post("/make", JSON.stringify({ text: "x".repeat(13000) })), 400], [await post(dir + "play.m3u8", ""), 404], [await get(dir + "play.m3u8", {}, { method: "PUT" }), 405], [await get(dir + "play.m3u8", {}, { method: "DELETE" }), 405]]) assert.deepEqual([r.status, r.body.length], [code, 0]);
  assert.deepEqual(asked, []);
  const h = await get(dir + "main.m3u8", {}, { method: "HEAD" }), g = await get(dir + "main.m3u8");
  assert.deepEqual([h.status, h.body.length, h.length], [200, 0, g.length]);
  assert.equal((await get(dir + "v.m3u8", {}, { method: "HEAD" })).status, 200);
  const s = JSON.parse((await get("/status")).text);
  assert.deepEqual([s.known, s.looks, s.plays], [1, 1, 1]);
});

test("Cloudflare looks at who asks: whoever has not passed has a few looks of his own", async () => {
  server.closeAllConnections(); server.close();
  await start(new Check(KEYS));
  Object.assign(set, { many: [3, 60e3], few: [2, 60e3] });
  for (let n = 1; n < 20; n++) film("sm" + n);
  assert.equal(JSON.parse((await get("/status.json")).text).check, KEYS[0]);                      // the page gets its key, and never the other one
  assert.doesNotMatch((await get("/status")).text + (await get("/status.json")).text, /secret_one/);
  assert.equal((await make("sm1", "0.good-1")).ok, true);
  assert.deepEqual(checked, [{ secret: KEYS[1], response: "0.good-1" }]);                         // the token, and nothing about the visitor or the video
  // no token, one that has been used, one that is made up, and things that cannot be one (they are not even sent there)
  assert.equal((await make("sm2", "0.good-1")).ok, true);
  assert.equal((await make("sm3")).ok, true);
  assert.deepEqual(await make("sm4", "0.bad"), { ok: false, why: "busy", code: "OURS", check: true });
  const n = checked.length;
  for (const odd of [5, null, "", {}, "a b", "é", "x".repeat(2049), ["0.good-8"]]) assert.equal((await make("sm4", odd)).check, true, JSON.stringify(odd));
  assert.equal(checked.length, n);
  assert.deepEqual(tally.all, { ...NONE, page: 3 });                     // the page tries once more, and only that one counts
  // whoever has passed is not touched by all that, and what is here already is for everybody: then nobody is asked, and the token stays good
  assert.equal((await make("sm4", "0.good-2")).ok, true);
  assert.equal((await make("sm4", "0.good-3")).ok, true);
  assert.equal((await make("sm4")).ok, true);
  assert.equal(checked.length, n + 1);
  assert.equal((await make("sm404", "0.good-4")).why, "gone");
  assert.equal((await make("sm404", "0.good-5")).why, "gone");
  assert.equal(checked.length, n + 2);
  assert.deepEqual(await make("sm5", "0.good-6"), { ok: false, why: "busy", code: "OURS" });       // his own looks are used up as well: another token would not help
  assert.deepEqual([(await make("https://example.com/")).why, (await make("lv1", "0.good-7")).why, checked.length], ["site", "live", n + 3]);     // no video: no question
  // this machine itself (the one that installs it tries a video)
  assert.equal((await make("sm7", undefined, { "x-real-ip": "127.0.0.1" })).why, "busy");
  set.many = [4, 60e3];
  assert.equal((await make("sm7", undefined, { "x-real-ip": "127.0.0.1" })).ok, true);
  assert.equal(checked.length, n + 3);
  // what the players and the worlds ask for has nothing to do with it
  await upper(8);
  assert.equal(row(await lower(8), 8)[2], "sm8");
  assert.equal(checked.length, n + 3);
  const s = JSON.parse((await get("/status")).text);
  assert.deepEqual([s["check: good"], s["check: no"], s["check: not known"]], [4, 11, undefined]);
  videos.quiet = Date.now() + 60e3;                                        // a pause that the site wants: there no token helps
  assert.deepEqual(await make("sm9"), { ok: false, why: "busy", code: "QUIET" });
  assert.deepEqual(log, []);
});

test("Cloudflare says nothing, or nothing of use: it goes on as without the check", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T12:00:00Z") });
  server.closeAllConnections(); server.close();
  const check = new Check(KEYS);
  await start(check);
  Object.assign(set, { few: [0, 60e3], verify: 150 });
  let n = 0;
  const tried = async answer => { cloud = answer; film("sm" + ++n); return (await make("sm" + n, "0.good-" + n)).ok; };
  for (const answer of [(end, s) => s.destroy(), () => {}, end => end("", 500), end => end("<html>"), end => end("null"), end => end("[]"), end => end({}), end => end({ success: false }), end => end({ success: "true", "error-codes": [] }), end => end({ success: false, "error-codes": "x" }),
    end => end({ success: false, "error-codes": ["internal-error"] }), end => end({ success: false, "error-codes": ["invalid-input-secret"] }), end => end("x".repeat(20000)), (end, s) => { s.writeHead(200); s.write('{"success":true'); }]) assert.equal(await tried(answer), true, String(answer));
  assert.deepEqual(log, ["the check: no answer"]);                        // once an hour
  t.mock.timers.tick(61 * 60e3);
  assert.equal(await tried(end => end({ success: false, "error-codes": ["invalid-input-secret", "Something <else>"] })), true);
  assert.deepEqual(log, ["the check: no answer", "the check: invalid-input-secret"]);
  for (const code of ["invalid-input-response", "timeout-or-duplicate", "missing-input-response", "bad-request", "something-new"]) assert.equal(await tried(end => end({ success: false, "error-codes": [code] })), false, code);      // with these the token is what is wrong
  assert.equal(JSON.parse((await get("/status")).text)["check: not known"], 15);
});

test("the keys for that: are they good?", async () => {
  assert.equal(await new Check().tell(), "none");
  assert.equal(await new Check(KEYS).tell(), "good");                      // it takes the key, and the token for tests is not good for it
  assert.equal(await new Check([KEYS[0], "0x4AAAAAAA_another_one"]).tell(), "NOT KNOWN: invalid-input-secret");
  for (const code of ["timeout-or-duplicate", "bad-request", "something-new"]) {        // that does not say that the key is good
    cloud = end => end({ success: false, "error-codes": [code] });
    assert.equal(await new Check(KEYS).tell(), "NOT KNOWN: " + code);
  }
  for (const [n, code, who] of [[1, null, "everybody"], [2, "invalid-input-response", "nobody"], [3, "timeout-or-duplicate", "nobody"]]) {
    cloud = end => end(code ? { success: false, "error-codes": [code] } : { success: true });
    assert.equal(await new Check([n + "x00000000000000000000AA", n + "x0000000000000000000000000000000AA"]).tell(), `ONLY FOR TESTS: it lets ${who} pass`);
  }
  cloud = end => end({ success: false, "error-codes": ["internal-error"] });
  assert.equal(await new Check(["2x00000000000000000000AB", "2x0000000000000000000000000000000AA"]).tell(), "NOT KNOWN: internal-error");
  assert.ok(checked.every(x => x.response === "XXXX.DUMMY.TOKEN.XXXX"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-")), file = path.join(dir, "x"), put = s => { fs.writeFileSync(file, s); return file; };
  assert.deepEqual(readKeys(put(KEYS.join("\n") + "\n")), KEYS);
  assert.deepEqual(readKeys(put(KEYS.join(" "))), KEYS);
  for (const odd of ["", "off", KEYS[0], KEYS.join("\n") + "\nmore", "a b", KEYS[0] + " <b>", KEYS.toReversed().join("\n"), KEYS[0] + "\n" + KEYS[0]]) assert.deepEqual(readKeys(put(odd)), [], odd);
  assert.deepEqual(readKeys(path.join(dir, "none")), []);
  fs.rmSync(dir, { recursive: true });
});

// ---- pieces that only the holder of the cookie gets

const names = l => l.text.split("\n").flatMap(x => (x.startsWith("#") ? [...x.matchAll(/URI="([^"]+)"/g)].map(m => m[1]) : x ? [x] : []));

test("pieces for the holder of the cookie are passed on", async () => {
  film("sm9", { bound: true });
  assert.equal((await make("sm9")).ok, true);
  const dir = address("sm9").base, main = await get(dir + "main.m3u8"), [a, v] = names(main), [, look] = /\/v\.([0-9a-f]{12})\.m3u8$/.exec(v);
  assert.equal(a, `${dir}a.${look}.m3u8`);
  const l = await get(v);
  assert.deepEqual(names(l), [`v.${look}.0.cmfv`, `v.${look}.key`, `v.${look}.1.cmfv`, `v.${look}.2.cmfv`]);
  assert.doesNotMatch(l.text + main.text, /nicovideo/);
  assert.equal((await get(`${dir}v.${look}.key`)).text, "v 1".padEnd(16));
  for (const k of "va") for (const [i, file] of ["init", "01", "02"].entries()) assert.deepEqual((await get(`${dir}${k}.${look}.${i}.cmf${k}`)).body, piece("sm9", k, file, 1));
  const one = `${dir}v.${look}.1.cmfv`, whole = piece("sm9", "v", "01", 1);
  for (const [range, status, part, says] of [["bytes=0-", 206, whole, `bytes 0-${whole.length - 1}/${whole.length}`], ["bytes=5-9", 206, whole.subarray(5, 10), `bytes 5-9/${whole.length}`], ["bytes=-3", 206, whole.subarray(-3), `bytes ${whole.length - 3}-${whole.length - 1}/${whole.length}`],
    ["bytes=5-99999", 206, whole.subarray(5), `bytes 5-${whole.length - 1}/${whole.length}`], [`bytes=${whole.length}-`, 416, Buffer.alloc(0), `bytes */${whole.length}`], ["bytes=0-1,5-6", 200, whole, null], ["bytes=-", 200, whole, null]]) {
    const r = await fetch(base + one, { headers: { range } });
    assert.deepEqual([r.status, r.headers.get("content-range"), Buffer.from(await r.arrayBuffer()).equals(part)], [status, says, true], range);
  }
  assert.equal(hits.pieces, 6);        // however often they were asked for
  relay.pieces.clear();
  assert.deepEqual((({ status, type, body }) => [status, type, body.length])(await get(one, { range: "bytes=0-4" }, { method: "HEAD" })), [200, "video/mp4", 0]);
  assert.equal(hits.pieces, 6);        // nothing is fetched to say how long it is
  assert.deepEqual(asked.filter(x => x.host.startsWith("delivery")).map(x => x.headers.cookie).filter(x => x !== "domand_bid=ours"), Array(4).fill(undefined));        // the ones that were tried as a player would
  for (const [f, code] of [[`v.${look}.3.cmfv`, 404], ["v.1.cmfv", 404], ["v.m3u8", 404], ["v.key", 404], [`v.${"0".repeat(12)}.1.cmfv`, 410], [`v.${"0".repeat(12)}.m3u8`, 410]]) assert.equal((await get(dir + f)).status, code, f);
  film("sm10");
  await make("sm10");
  assert.equal((await get(`${address("sm10").base}v.${look}.1.cmfv`)).status, 410);       // not with the address of another video
  film("sm11", { bound: "late" });     // the beginning of the file is for everybody, the rest is not
  await make("sm11");
  const later = names(await get(address("sm11").base + "main.m3u8"));
  assert.match(later[1], /v\.[0-9a-f]{12}\.m3u8$/);
  assert.equal(names(await get(later[1])).filter(x => x.endsWith(".cmfv")).length, 3);
});

test("where nothing is passed on, such a video is refused, and nothing of it is kept", async () => {
  set.relay = false;
  film("sm9", { bound: true }); film("sm10", { bound: "late" }); film("sm11"); film("sm10001", { bound: true });
  for (const id of ["sm9", "sm10"]) {
    assert.deepEqual(await make(id), { ok: false, why: "relay", code: "" });
    const dir = address(id).base;
    clip(await get(dir + "main.m3u8"), "none");
    for (const f of ["v.m3u8", "v.key", `v.${"0".repeat(12)}.m3u8`, `v.${"0".repeat(12)}.1.cmfv`]) assert.equal((await get(dir + f)).status, 410, f);
  }
  await upper(10001);
  assert.deepEqual(row(await lower(10001), 10001), ["n", "10001", "relay"]);
  assert.deepEqual([videos.known.size, videos.passed.size, world.places.size, relay.pieces.size, relay.flow.bytes], [0, 0, 0, 0, 0]);
  assert.deepEqual([hits.rights, hits.lists], [3, 3]);                     // once for each of them, and no further than to the first list
  assert.equal((await make("sm11")).ok, true);
  const { site, relay: on } = JSON.parse((await get("/status.json")).text);
  assert.deepEqual([site.ok, on, log], [true, false, []]);                 // that is no fault of the site
});

test("a viewing that is passed on goes on after the address has expired", async t => {
  const t0 = Date.now();
  film("sm9", { bound: true, seconds: 3600, lasts: 30 * HOUR });
  t.mock.timers.enable({ apis: ["Date"], now: t0 });
  const { base: dir, until } = address("sm9");
  t.mock.timers.setTime(until - 1000);
  const [, v] = names(await get(dir + "main.m3u8")), [zero, key, one] = names(await get(v)).map(x => dir + x);
  t.mock.timers.setTime(until + 55 * 60e3);
  clip(await get(dir + "main.m3u8"), "expired");
  for (const f of [v, zero, key, one]) assert.equal((await get(f)).status, 200, f);
});

test("long after its time an address does not lead to the site", async t => {
  const t0 = Date.now();
  film("sm9", { seconds: 7200, lasts: 60 * HOUR });
  t.mock.timers.enable({ apis: ["Date"], now: t0 });
  const { base: dir, until } = address("sm9");
  await get(dir + "main.m3u8");
  t.mock.timers.setTime(until + 60 * 60e3);
  assert.deepEqual([(await get(dir + "v.m3u8")).status, (await get(dir + "v.key")).status, hits.watch], [200, 200, 1]);      // from memory
  t.mock.timers.setTime(until + 131 * 60e3);
  assert.deepEqual([(await get(dir + "v.m3u8")).status, hits.watch], [410, 1]);
  t.mock.timers.setTime(until + 60 * 60e3);
  videos.known.clear();
  assert.deepEqual([(await get(dir + "v.m3u8")).status, (await get(dir + "v.key")).status, hits.watch], [410, 410, 1]);      // nothing is here any more
});

test("what is gone at the site is not passed on any more", async t => {
  film("sm9", { bound: true });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60e3 });
  films.sm9.no = [403, "FORBIDDEN", { reasonCode: "DELETED_VIDEO" }];
  clip(await get(dir + "main.m3u8"), "gone");
  assert.deepEqual([(await get(v)).status, videos.passed.size, videos.known.size], [410, 0, 0]);
});

test("what is gone is not passed on any more, however it was asked for", async t => {
  set.known = 2;
  film("so9", { bound: true }); film("so10", { bound: true }); film("1234567890", { bound: true, id: "so11" }); film("sm1"); film("sm2");
  const ways = [];
  for (const [id, asked] of [["so9", "so9"], ["so10", "so10"], ["so11", "https://nico.ms/1234567890"]]) { await make(asked); ways.push(names(await get(address(id).base + "main.m3u8"))[1]); }
  await make("sm1"); await make("sm2");
  assert.deepEqual([[...videos.known.keys()], videos.passed.size], [["sm1", "sm2"], 3]);                   // only the pieces are remembered
  const no = [403, "FORBIDDEN", { reasonCode: "DELETED_VIDEO" }], all = async () => { const r = []; for (const f of ways) r.push((await get(f)).status); return r; };
  assert.deepEqual(await all(), [200, 200, 200]);
  films.so9.no = no;
  await assert.rejects(videos.get("#9", true));
  assert.deepEqual(await all(), [410, 200, 200]);
  delete films.so10;                   // the site does not know it any more, under none of its names
  await assert.rejects(videos.get("#10", true));
  assert.deepEqual(await all(), [410, 410, 200]);
  films["1234567890"].no = no;
  await assert.rejects(videos.get("1234567890", true));
  assert.deepEqual(await all(), [410, 410, 410]);
});

test("all of it together leaves no faster than allowed", async () => {
  film("sm9", { bound: true, big: 1 << 20 });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , one, two] = names(await get(v)).map(x => dir + x);
  await Promise.all([get(one), get(two)]);
  set.speed = 5 << 20;
  relay.free = 0;
  const t = Date.now(), all = await Promise.all([one, two, one, two].map(f => get(f)));
  const took = Date.now() - t;
  assert.ok(all.every(r => r.body.length === 1 << 20));
  assert.ok(took > 550 && took < 1500, took + " ms for 4 MB at 5 MB/s, of which 0.2 s at once");
});

test("ten want the same piece at once", async () => {
  film("sm9", { bound: true, slow: 60 });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , , two] = names(await get(v)), all = await Promise.all(Array.from({ length: 10 }, () => get(dir + two)));
  assert.ok(all.every(r => r.body.equals(piece("sm9", "v", "02", 1))) && all.length === 10 && two.endsWith(".2.cmfv"));
  assert.equal(hits.pieces, 1);
});

test("who has begun with a look goes on with it", async t => {
  const t0 = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: t0 });
  film("sm9", { bound: true });
  const dir = address("sm9").base, [, v1] = names(await get(dir + "main.m3u8")), [i1, k1] = names(await get(v1));
  t.mock.timers.setTime(t0 + 61 * 60e3);
  const [, v2] = names(await get(dir + "main.m3u8")), [i2, k2] = names(await get(v2));
  assert.notEqual(v1, v2);
  assert.deepEqual([(await get(dir + k1)).text.trim(), (await get(dir + k2)).text.trim()], ["v 1", "v 2"]);
  assert.deepEqual([(await get(dir + i1)).body, (await get(dir + i2)).body], [piece("sm9", "v", "init", 1), piece("sm9", "v", "init", 2)]);
  set.passed = 1;                      // no room for two: the one used last stays
  await get(dir + "main.m3u8");
  assert.deepEqual([(await get(v1)).status, (await get(v2)).status], [410, 200]);
  t.mock.timers.setTime(t0 + 26 * HOUR);                                   // the site's signature is over
  assert.equal(videos.part("sm9", /v\.([0-9a-f]{12})/.exec(v2)[1]), null);
});

test("there is an end to the room for pieces", async () => {
  film("sm9", { bound: true });
  const size = set.piece = piece("sm9", "v", "init", 1).length;            // the longest of the three
  set.held = 2 * size + 100;           // room for two
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [zero, , one, two] = names(await get(v)).map(x => dir + x);
  await get(one); await get(two); await get(two);
  assert.equal(hits.pieces, 2);
  await get(zero); await get(one);     // the first one had to make way
  assert.equal(hits.pieces, 4);
  const there = () => [...relay.pieces.values()].reduce((s, p) => s + p.size, 0);
  assert.ok(relay.size <= set.held && relay.size === there());
  for (const p of relay.pieces.values()) p.users++;                        // all of them are just being read
  assert.deepEqual([(await get(one)).status, (await get(two)).status], [200, 503]);
  for (const p of relay.pieces.values()) p.users--;
  assert.equal((await get(two)).status, 200);
  assert.ok([...relay.pieces.values()].every(p => p.users === 0));
  assert.deepEqual([relay.turns.free, relay.turns.line.length, relay.size], [set.fetches, 0, there()]);
});

test("four at once do not take more room than there is", async () => {
  for (const id of ["sm1", "sm2", "sm3", "sm4"]) film(id, { bound: true, slow: 60 });
  const size = set.piece = piece("sm1", "v", "init", 1).length, ways = [];
  for (const id of Object.keys(films)) { const dir = address(id).base; ways.push(dir + names(await get(names(await get(dir + "main.m3u8"))[1]))[2]); }
  set.held = 2 * size + 10;
  let most = 0;
  const look = setInterval(() => { most = Math.max(most, relay.size); }, 2);
  const all = await Promise.all(ways.map(f => get(f)));
  clearInterval(look);
  assert.deepEqual(all.map(r => r.status), [200, 200, 200, 200]);          // two of them have waited
  assert.ok(most > size && most <= set.held, `${most} of ${set.held}`);
  assert.equal(relay.size, [...relay.pieces.values()].reduce((s, p) => s + p.size, 0));
});

test("not more is passed on than allowed", async t => {
  const t0 = Date.now(), whole = piece("sm9", "v", "01", 1).length;
  t.mock.timers.enable({ apis: ["Date"], now: t0 });
  film("sm9", { bound: true });
  set.piece = whole;
  set.flow = [3 * whole + 6, 24 * HOUR];                                   // once fetched, twice passed on, and 5 bytes; what is over by then goes on to its end
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , one, two] = names(await get(v)).map(x => dir + x);
  assert.deepEqual([(await get(one)).status, (await get(one)).status, (await get(one, { range: "bytes=0-4" })).status, (await get(one, { range: "bytes=0-0" })).status, relay.flow.bytes, (await get(one)).status, (await get(one, { range: "bytes=0-0" })).status, (await get(one, {}, { method: "HEAD" })).status],
    [200, 200, 206, 206, 3 * whole + 6, 503, 503, 200]);
  assert.deepEqual([(await get(two)).status, (await get(two, { range: "bytes=0-0" })).status, hits.pieces], [503, 503, 1]);     // then nothing is fetched either
  relay.pieces.clear(); relay.size = 0;
  t.mock.timers.setTime(t0 + 12 * HOUR);
  assert.equal((await get(one)).status, 503);
  relay.flow.since -= 13 * HOUR;
  assert.equal((await get(one)).status, 200);
  assert.ok([...relay.pieces.values()].every(p => p.users === 0));
});

test("nobody waits for room when nothing may be fetched anyway", async () => {
  film("sm9", { bound: true });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [zero, , one, two] = names(await get(v)).map(x => dir + x);
  await get(zero); await get(one);
  for (const p of relay.pieces.values()) p.users++;
  set.held = 1;
  for (const stop of [() => { relay.quiet = Date.now() + 5e3; }, () => { relay.quiet = 0; relay.flow = { since: Date.now(), bytes: set.flow[0] }; }]) {
    stop();
    const t = Date.now();
    assert.equal((await get(two)).status, 503);
    assert.ok(Date.now() - t < 200);
  }
  assert.equal(hits.pieces, 2);
});

test("whatever has come counts, and nothing begins that might be too much", async () => {
  film("sm9", { bound: true });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [zero, , one, two] = names(await get(v)).map(x => dir + x);
  const now = () => ({ since: Date.now(), bytes: 0 }), rest = () => [relay.size, relay.pieces.size, relay.turns.free];
  films.sm9.big = set.piece + 1;       // too long: it is not kept, but it has come
  relay.flow = now();
  assert.deepEqual([(await get(one)).status, relay.flow.bytes, hits.pieces, ...rest()], [503, set.piece + 1, 1, 0, 0, set.fetches]);
  films.sm9.big = 0;
  films.sm9.cut = 5000;                // broken off, both times
  relay.flow = now();
  assert.equal((await get(one)).status, 503);
  assert.deepEqual([relay.flow.bytes, ...rest()], [5000 * (hits.pieces - 1), 0, 0, set.fetches]);
  assert.ok(hits.pieces >= 3);
  delete films.sm9.cut;
  Object.assign(films.sm9, { big: 6 << 20, slow: 40 });
  const before = hits.pieces;
  set.flow[0] = 3 * set.piece + 1;     // enough for three on their way, and for the first of them that is passed on
  relay.flow = now();
  const all = await Promise.all([zero, one, two, dir + names(await get(names(await get(dir + "main.m3u8"))[0]))[2]].map(f => get(f)));
  assert.deepEqual([all.map(r => r.status).sort(), hits.pieces - before, relay.flow.bytes], [[200, 503, 503, 503], 3, 4 * set.piece]);
  assert.deepEqual([(await get(two)).status, hits.pieces - before], [503, 3]);
});

test("whoever goes away in the middle, or reads too slowly, holds nothing", async () => {
  film("sm9", { bound: true, slow: 80, big: 6 << 20 });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , one] = names(await get(v)).map(x => dir + x), { port } = server.address();
  const ask = () => new Promise(ok => { const q = http.get({ host: "127.0.0.1", port, path: one }, r => { r.pause(); ok([q, r]); }); q.on("error", () => ok([q, null])); });
  const early = http.get({ host: "127.0.0.1", port, path: one });
  early.on("error", () => {});
  await sleep(30);
  early.destroy();                     // before the piece is there
  await sleep(150);
  assert.deepEqual([...relay.pieces.values()].map(p => [p.users, p.size]), [[0, 6 << 20]]);
  const users = () => [...relay.pieces.values()].map(p => p.users), taken = 1;
  const [q, r1] = await ask();
  r1.on("error", () => {});
  await sleep(50);
  assert.deepEqual(users(), [taken]);
  q.destroy();
  await sleep(50);
  assert.deepEqual(users(), [0]);
  set.slow = 150;
  const [, r2] = await ask();
  r2.on("error", () => {});
  await sleep(50);
  assert.deepEqual(users(), [taken]);
  await sleep(200);
  assert.deepEqual(users(), [0]);
});

test("only what has gone out is counted", async () => {
  film("sm9", { bound: true, big: 6 << 20 });
  set.speed = 20 << 20;
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , one] = names(await get(v)).map(x => dir + x), { port } = server.address();
  await new Promise(ok => { const q = http.get({ host: "127.0.0.1", port, path: one }, r => { r.once("data", () => { q.destroy(); ok(); }); r.on("error", () => {}); }); q.on("error", () => {}); });
  await sleep(300);
  assert.ok(relay.flow.bytes > 6 << 20 && relay.flow.bytes < 12 << 20, relay.flow.bytes);       // fetched as a whole, and passed on up to where he has gone
  assert.deepEqual([...relay.pieces.values()].map(p => p.users), [0]);
});

test("a piece that does not come", async () => {
  film("sm9", { bound: true });
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), [, , one] = names(await get(v)).map(x => dir + x);
  films.sm9.piece = 500;
  assert.deepEqual([(await get(one)).status, hits.pieces], [503, 2]);      // tried twice
  films.sm9.piece = 403;
  assert.deepEqual([(await get(one)).status, hits.pieces], [410, 3]);
  films.sm9.piece = 429;
  assert.deepEqual([(await get(one)).status, hits.pieces], [503, 4]);
  delete films.sm9.piece;
  assert.deepEqual([(await get(one)).status, hits.pieces], [503, 4]);      // "too many": then it is left alone for a moment
  relay.quiet = 0;
  assert.equal((await get(one)).status, 200);
  assert.deepEqual(log, ["no piece: down piece 500", "no piece: expired piece 403", "no piece: busy piece 429"]);
});

// ---- a world

const IP = { "x-real-ip": "203.0.113.5" }, IP2 = { "x-real-ip": "2001:db8::1" };
const upper = (n, ip = IP) => get(`/w/${world.key()}/u${String(Math.floor(n / 1e4)).padStart(4, "0")}.png`, ip), lower = async (n, ip = IP) => (await get(`/w/${world.key()}/l${String(n % 1e4).padStart(4, "0")}.txt`, ip)).text.split("\n");
const row = (lines, n) => lines.slice(1).find(x => x.split("|")[1] === String(n))?.split("|"), at = k => `/w/${world.key()}/p${String(k).padStart(3, "0")}.m3u8`;

test("a world: two halves, a place", async () => {
  film("so58123456", { title: "A|B <i>" });
  const u = await upper(58123456);
  assert.deepEqual([u.status, u.type, u.body.subarray(1, 4).toString()], [200, "image/png", "PNG"]);
  const l = await lower(58123456);
  assert.deepEqual([l[0], l.at(-2), l.at(-1)], ["TVVIDEO|1|ok", "end", ""]);
  const [v, n, id, place, seconds, title, ...rest] = row(l, 58123456);
  assert.deepEqual([v, n, id, seconds, title, rest], ["v", "58123456", "so58123456", "320", "A｜B ＜i＞", []]);
  assert.equal(hits.watch, 5);         // sm first, then the four others
  const main = address("so58123456").base + "main.m3u8";
  assert.match((await get(at(place))).text, new RegExp(`\n${main.replaceAll(".", "\\.")}\n$`));
  assert.match((await get(at(place), { "user-agent": "NSPlayer/12" })).text, /\/v\.m3u8/);
  assert.match((await get(main)).text, /\/v\.m3u8/);
  assert.deepEqual([(await make("so58123456")).ok, hits.watch], [true, 5]);          // known under its own number as well
  await upper(58123456);
  assert.equal(row(await lower(58123456), 58123456)[3], place);            // the same video has the same place
  clip(await get(at((Number(place) + 1) % 1000)), "expired");
  for (const n of NOTICES) clip(await get(`/w/${world.key()}/n-${n}.m3u8`), n);
  clip(await get(`/w/${world.key()}/n-whatever.m3u8`), "none");
});

test("a world: only with its key", async () => {
  film("sm9");
  const k = world.key(), other = k.slice(0, -1) + (k.endsWith("A") ? "B" : "A");
  for (const f of ["u0000.png", "l0009.txt", "p000.m3u8", "n-gone.m3u8"]) { assert.equal((await get(`/w/${other}/${f}`, IP)).status, 403); assert.equal((await get(`/w/${k.slice(1)}/${f}`, IP)).status, 404); }
  for (const f of ["u000.png", "u00000.png", "l0009.png", "p1000.m3u8", "n-GONE.m3u8", ""]) assert.equal((await get(`/w/${k}/${f}`, IP)).status, 404);
  assert.deepEqual([world.halves.length, asked.length], [0, 0]);
  set.world = 2;
  assert.notEqual(world.key(), k);
});

test("a world: the halves of two people", async () => {
  film("sm10001"); film("sm20002"); film("sm10002", { title: "the wrong one" }); film("sm30003");
  await Promise.all([upper(10001), upper(20002)]);
  const [a, b] = await Promise.all([lower(10001), lower(20002)]);
  assert.equal(row(a, 10001)[2], "sm10001");
  assert.equal(row(b, 20002)[2], "sm20002");
  const p = [row(a, 10001)[3], row(b, 20002)[3]];
  assert.notEqual(p[0], p[1]);
  assert.match((await get(at(p[0]))).text, /\/v\/sm10001\./);
  await upper(30003, IP);
  assert.deepEqual(await lower(30003, IP2), ["TVVIDEO|1|again", "end", ""]);         // nobody is told what somebody else has pasted
  assert.equal(row(await lower(30003, IP), 30003)[2], "sm30003");
  for (let i = 1; i < 9; i++) await upper(i * 1e4, IP2);
  assert.deepEqual([world.halves.filter(h => h.ip === who(IP2["x-real-ip"])).map(h => h.upper), world.halves.some(h => h.upper === "0003")], [["0004", "0005", "0006", "0007", "0008"], true]);
});

test("a world: three people at the same address of the net, one after the other", async () => {
  for (const n of [10001, 20002, 30003]) film("sm" + n);
  await upper(10001); await upper(20002);
  assert.equal(row(await lower(10001), 10001)[2], "sm10001");
  const b = lower(20002);
  await upper(30003);                  // the third one comes in between
  assert.equal(row(await b, 20002)[2], "sm20002");
  const c = await lower(30003);
  assert.equal(row(c, 30003)[2], "sm30003");
  assert.ok(world.halves.every(h => h.open.n === 0));
  await upper(10001);
  assert.equal((await lower(10001)).length, 4);                            // whoever comes next is asked about his own number only
});

test("a world: of the videos with a number, the one that plays", async () => {
  film("so10001", { no: [403, "FORBIDDEN", { reasonCode: "DELETED_VIDEO" }] }); film("nm10001");
  await upper(10001);
  assert.equal(row(await lower(10001), 10001)[2], "nm10001");
});

test("a world: the second video of somebody, its text before its picture", async () => {
  film("sm10001"); film("sm20002");
  await upper(10001);
  assert.equal(row(await lower(10001), 10001)[2], "sm10001");
  const l = lower(20002);
  await sleep(300);
  await upper(20002);
  assert.equal(row(await l, 20002)[2], "sm20002");                         // it has waited for the new one, and not taken the old one
  const t = Date.now();
  assert.equal(row(await lower(20002), 20002)[2], "sm20002");              // the same question once more, without the picture: a little later
  assert.ok(Date.now() - t > 1500);
});

test("a world: nobody can tell from his own place which ones the others have", async () => {
  const given = [];
  for (let i = 0; i < set.places; i++) given.push(world.place("sm" + i, 10));
  assert.equal(new Set(given).size, set.places);                           // each of them once
  assert.ok(given.filter((k, i) => i && Math.abs(k - given[i - 1]) === 1).length < 20);
  assert.equal(world.place("sm7", 10), given[7]);
  world.places.delete(given[500]);
  assert.equal(world.place("sm5000", 10), given[500]);                     // the free one,
  assert.equal(world.place("sm5001", 10), given[0]);                       // and when there is none, the one that was used longest ago
});

test("a world: whoever tries one place after the other gets the first few", async () => {
  set.asks = [3, 60e3];
  for (const n of [1, 2, 3, 4, 5]) { film("sm" + n); await upper(n, { "x-real-ip": "198.51.100." + n }); }
  const k = [];
  for (const n of [1, 2, 3, 4, 5]) k.push(row(await lower(n, { "x-real-ip": "198.51.100." + n }), n)[3]);
  for (const i of [0, 1, 2, 0, 1, 2]) assert.match((await get(at(k[i]), IP)).text, /main\.m3u8/);
  clip(await get(at(k[3]), IP), "expired");
  assert.match((await get(at(k[2]), IP)).text, /main\.m3u8/);
  assert.match((await get(at(k[3]), IP2)).text, /main\.m3u8/);
});

test("a world: whoever has several numbers looked for with one question has asked several times", async () => {
  set.asks = [7, 60e3];
  const ask = async (n, more) => { for (const x of more) await upper(x); return (await lower(n))[0]; };
  assert.deepEqual([await ask(1, [1, 20001, 30001]), await ask(1, []), await ask(1, [])], ["TVVIDEO|1|ok", "TVVIDEO|1|ok", "TVVIDEO|1|busy"]);
});

test("a world: many questions at once, before their pictures", async () => {
  set.asks = [4, 60e3];
  const all = [1, 20001, 30001, 40001, 50001, 60001].map(n => lower(n));
  await sleep(300);
  await upper(1);
  assert.deepEqual((await Promise.all(all)).map(l => l[0].split("|")[2]).sort(), ["busy", "busy", "ok", "ok", "ok", "ok"]);
  assert.equal(world.asks.length, 4);
});

test("a world: the text is there before the picture, or alone", async () => {
  film("sm10001");
  const l = lower(10001);
  await sleep(300);
  await upper(10001);
  assert.equal(row(await l, 10001)[2], "sm10001");
  const t = Date.now();
  world.halves = [];
  assert.deepEqual(await lower(10001), ["TVVIDEO|1|again", "end", ""]);
  assert.ok(Date.now() - t < 2500);
});

test("a world: refusals, and too many questions", async () => {
  film("so10001", { closed: true, payment: { isPpv: true } });
  await upper(10001);
  assert.deepEqual(row(await lower(10001), 10001), ["n", "10001", "paid"]);
  await upper(10002);
  assert.deepEqual(row(await lower(10002), 10002), ["n", "10002", "gone"]);
  set.asks = [3, 60e3];
  await upper(10002);
  assert.match((await lower(10002))[0], /ok/);
  await upper(10002);
  assert.deepEqual(await lower(10002), ["TVVIDEO|1|busy", "end", ""]);
  await upper(10002, IP2);
  assert.match((await lower(10002, IP2))[0], /ok/);
});

test("a world: places are given back, and outlast a restart", async t => {
  set.places = 3; world.order = [0, 1, 2];
  for (const n of [1, 2, 3, 4]) film("sm" + n, { seconds: 100 });
  const give = async n => { await upper(n); return Number(row(await lower(n), n)[3]); };
  assert.deepEqual([await give(1), await give(2), await give(3)], [0, 1, 2]);
  await get(at(0));                    // the first one is still in use
  assert.equal(await give(4), 1);      // so the one that was used longest ago is taken
  clip(await get(at(3)), "expired");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-")), "places");
  relay.flow = { since: Date.now(), bytes: 7 };
  world.save(file, relay);
  server.closeAllConnections(); server.close();
  await start();
  clip(await get(at(1)), "expired");
  world.load(file, relay);
  assert.equal(relay.flow.bytes, 7);   // a restart does not give it another day's worth
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["places"]);        // it stays, for the case that this one falls over before it has written its own
  assert.match((await get(at(1))).text, /\/v\/sm4\./);
  fs.rmSync(file);
  world.load(file, relay);             // not there: nothing happens
  world.save(path.join(file, "no", "such", "folder"), relay);              // nor when it cannot be written
  world.places.clear();
  for (const odd of ['{"places":[[0,{"id":"../x","seconds":1,"until":9e15}],[7,{"id":"sm1","seconds":1,"until":9e15}],["a",{"id":"sm1"}],[1,null],[2,{"id":"sm1","seconds":"1","until":9e15}]],"flow":{"since":"x"}}', "[]", "null", "", "{", '{"flow":null}', '{"places":5}', '{"places":{"0":1}}', '{"places":[5,null,[]]}']) {
    fs.writeFileSync(file, odd);
    world.load(file, relay);
    assert.deepEqual([world.places.size, relay.flow.bytes], [0, 7]);
  }
  fs.rmSync(path.dirname(file), { recursive: true });
  await give(1);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 100e3 + set.stay + 1000 });
  for (const k of [0, 1, 2]) clip(await get(at(k)), "expired");
});

// ---- what has been done

const HERE = { "x-real-ip": "127.0.0.1" }, NONE = { plays: 0, world: 0, page: 0, no: 0, bad: 0, bytes: 0, old: 0 }, YT = { "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130" }, NS = { "user-agent": "NSPlayer/12.00.26100.1 WMFSDK/12.00" };
const told = async () => { const r = await get("/status"); return { ...JSON.parse(r.text).tally, text: r.text }; };
/** One viewing as VRChat has it: its yt-dlp, twice, and then the player of Windows */
const watch = async (dir, ip, v = "v.m3u8") => { for (const [f, who] of [["play.m3u8", YT], ["play.m3u8", YT], ["main.m3u8", YT], ["main.m3u8", NS], [v, NS], ["a.m3u8", NS], ["v.key", NS], ["a.key", NS]]) await get(dir + f, { ...who, ...ip }); };

test("what has been done is counted by the day, and nothing more is kept", async t => {
  const start = Date.parse("2026-12-31T14:50:00Z");                        // ten minutes to midnight in Japan
  t.mock.timers.enable({ apis: ["Date"], now: start });
  assert.deepEqual((({ from, all, days, played, flow }) => [from, all, days, played, flow])(await told()), [null, NONE, {}, null, { bytes: 0, most: 50e9 }]);
  film("sm9"); film("sm10", { no: [403, "FORBIDDEN", { reasonCode: "HARMFUL_VIDEO" }] }); film("sm11", { raw: [500, "x"] });
  const { base: dir } = address("sm9");
  await make("sm9");
  await watch(dir, IP); await watch(dir, IP2);
  await get(dir + "v.m3u8", IP, { method: "HEAD" });
  assert.deepEqual((await told()).days, { "2026-12-31": { ...NONE, page: 1, plays: 2 } });
  assert.equal((await told()).played, start / 1000);
  t.mock.timers.setTime(start + 5e3);
  assert.deepEqual([(await make("sm10")).why, (await make("sm11")).why, (await make("https://example.com/")).why, (await make("")).why], ["sensitive", "down", "site", "nothing"]);       // the last two are no videos
  assert.equal((await told()).played, start / 1000);
  await upper(9);
  assert.equal(row(await lower(9), 9)[2], "sm9");
  await upper(10);
  assert.equal(row(await lower(10), 10)[2], "sensitive");
  await upper(11);
  assert.equal(row(await lower(11), 11)[2], "down");
  assert.equal((await lower(12, IP2))[0], "TVVIDEO|1|again");              // half a question is none
  const day = { plays: 2, world: 1, page: 1, no: 2, bad: 2, bytes: 0, old: 0 };
  assert.deepEqual((await told()).days, { "2026-12-31": day });
  // this server itself, when it is looked after
  await get("/make", { "content-type": "application/json", ...HERE }, { method: "POST", body: '{"text":"sm9"}' }); await get("/make", { "content-type": "application/json", ...HERE }, { method: "POST", body: '{"text":"sm10"}' });
  await watch(dir, HERE); await upper(9, HERE); await lower(9, HERE);
  assert.deepEqual((await told()).days, { "2026-12-31": day });
  t.mock.timers.setTime(start + 10 * 60e3);                                // midnight in Japan
  await watch(dir, IP);
  let s = await told();
  assert.deepEqual([s.from, s.days, s.all], ["2026-12-31", { "2026-12-31": day, "2027-01-01": { ...NONE, plays: 1 } }, { ...day, plays: 3 }]);
  for (let i = 1; i <= 9; i++) { t.mock.timers.setTime(start + i * 24 * HOUR); await get(address("sm9").base + "v.m3u8", IP); }
  s = await told();
  assert.deepEqual([Object.keys(s.days).length, Object.keys(s.days)[0], Object.keys(s.days).at(-1), s.from, s.all.plays], [8, "2027-01-02", "2027-01-09", "2026-12-31", 12]);
  assert.match(s.version, /^\d+\.\d+\.\d+$/); assert.match(s.program, /^[0-9a-f]{8}$/);
  assert.doesNotMatch(s.text, /sm9|sm10|The film|203\.0\.113|2001:db8|NSPlayer|\/v\//);
});

test("of the halves of several numbers one is asked about, and that one counts", async () => {
  film("sm10001"); film("sm20002"); film("sm20001", { no: [403, "FORBIDDEN", { reasonCode: "HARMFUL_VIDEO" }] });
  await upper(10001); await upper(20001);
  assert.equal(row(await lower(10001), 10001)[2], "sm10001");              // the newest one is no video, the older one is
  assert.deepEqual(tally.all, { ...NONE, world: 1 });
  await upper(20001, IP2); await upper(30001, IP2);
  await lower(20001, IP2);
  assert.deepEqual(tally.all, { ...NONE, world: 1, no: 1 });
  set.asks = [1, 60e3];
  const ip = { "x-real-ip": "198.51.100.7" };
  await upper(10001, ip); await lower(10001, ip); await upper(10001, ip);
  assert.equal((await lower(10001, ip))[0], "TVVIDEO|1|busy");
  assert.deepEqual(tally.all, { ...NONE, world: 2, no: 1, bad: 1 });
});

test("what is passed on is counted, both ways", async () => {
  film("sm9", { bound: true });
  await make("sm9");
  const dir = address("sm9").base, [, v] = names(await get(dir + "main.m3u8")), one = v.replace("m3u8", "1.cmfv"), size = piece("sm9", "v", "01", 1).length;
  await get(v, IP);
  await get(one, IP); await get(one, IP2); await get(one, { ...IP, range: "bytes=0-9" });
  assert.deepEqual([tally.all, (await told()).flow.bytes], [{ ...NONE, page: 1, plays: 1, bytes: 3 * size + 10 }, 3 * size + 10]);
});

test("the site: well, in doubt, unwell and well again", async t => {
  const start = Date.parse("2026-12-31T12:00:00Z"), at = s => t.mock.timers.setTime(start + s * 1000), site = async () => (({ up, now, v, ...x }) => x)(JSON.parse((await get("/status.json")).text)), n = start / 1000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  set.probe = "sm7";
  film("sm1", { raw: [200, { meta: { status: 200 }, data: {} }] }); film("sm2"); film("sm4"); film("sm7");
  assert.deepEqual([await site(), health.due()], [{ site: { ok: null, at: null, since: null, why: "" }, relay: true, check: null }, true]);
  await round(videos);                 // nobody has asked for anything yet: it looks by itself
  assert.deepEqual([(await site()).site, hits.watch, health.due()], [{ ok: true, at: n, since: n, why: "" }, 1, false]);
  at(60);
  await make("sm2");
  assert.deepEqual((await site()).site, { ok: true, at: n + 60, since: n, why: "" });
  at(120);
  assert.equal((await make("sm1")).why, "changed");                        // one video that is strange: that may be this one video
  assert.deepEqual([(await site()).site.ok, health.due()], [true, true]);
  await round(videos);
  assert.deepEqual([(await site()).site, health.due()], [{ ok: true, at: n + 120, since: n, why: "" }, false]);
  at(130);
  set.many = [0, 60e3];
  assert.equal((await make("sm3")).code, "OURS");                          // our own limit says nothing about the site
  assert.deepEqual([(await site()).site.at, health.due()], [n + 120, false]);
  set.many = [40, 60e3];
  at(120 + 1799);
  assert.equal(health.due(), false);
  at(120 + 1800);
  assert.equal(health.due(), true);    // nothing was asked for half an hour
  films.sm7.raw = [500, "x"];
  await round(videos);
  assert.deepEqual([(await site()).site, health.due()], [{ ok: true, at: n + 120, since: n, why: "" }, false]);        // once is not enough
  at(1920 + 60);
  await round(videos);
  assert.deepEqual((await site()).site, { ok: false, at: n + 1980, since: n + 1920, why: "down" });
  at(1980 + 299);
  assert.equal(health.due(), false);
  at(1980 + 300);
  await round(videos);
  assert.deepEqual((await site()).site, { ok: false, at: n + 2280, since: n + 1920, why: "down" });
  at(2290);
  await make("sm4");                   // somebody has got one
  assert.deepEqual([(await site()).site, health.due()], [{ ok: true, at: n + 2290, since: n + 2290, why: "" }, false]);
  relay.flow = { since: start, bytes: 50e9 - 1e6 };
  assert.equal((await site()).relay, false);
  const { text, cache } = await get("/status.json");
  assert.deepEqual(Object.keys(JSON.parse(text)), ["v", "now", "up", "site", "relay", "check"]);
  assert.equal(cache, "no-store, no-transform");
  assert.deepEqual(tally.all, { ...NONE, page: 2, bad: 2 });               // its own looks are in no count
});

test("who is meant by an address of the net", () => {
  for (const [ip, one] of [["203.0.113.5", "203.0.113.5"], ["2001:db8::1", "2001:db8:0:0::/64"], ["2001:0DB8:0:0:12:34:56:78", "2001:db8:0:0::/64"], ["2001:db8:0:1::1", "2001:db8:0:1::/64"], ["2001:db8:a:b::", "2001:db8:a:b::/64"],
    ["::1", "0:0:0:0::/64"], ["fe80::1:2:3:4", "fe80:0:0:0::/64"], ["1:2:3:4:5:6:7::", "1:2:3:4::/64"], ["::ffff:203.0.113.5", "0:0:0:0::/64"], ["", ""], ["what", "what"]]) assert.equal(who(ip), one, ip);
  assert.equal(who("2001:db8::1"), who("2001:db8:0:0:ffff::9"));
});

test("a world: the two halves from one house, by two addresses of the net", async () => {
  film("sm10001");
  await upper(10001, { "x-real-ip": "2001:db8:7:7:1:2:3:4" });
  assert.equal(row(await lower(10001, { "x-real-ip": "2001:db8:7:7:aaaa::9" }), 10001)[2], "sm10001");
  await upper(10001, { "x-real-ip": "2001:db8:7:7:1:2:3:4" });
  assert.deepEqual(await lower(10001, { "x-real-ip": "2001:db8:7:8::1" }), ["TVVIDEO|1|again", "end", ""]);
});

test("players are given another name than the page, where there is one", async () => {
  const OTHER = "https://play.example.com";
  set.media = OTHER;
  film("sm9"); film("sm10", { bound: true }); film("sm10001");
  const { base } = address("sm9"), made = await make("sm9");
  assert.equal(made.path, OTHER + base + "play.m3u8");
  // every address in every list is a whole one there, wherever it was asked for
  assert.deepEqual((await get(base + "play.m3u8", { "user-agent": YT })).text.split("\n").filter(x => x && !x.startsWith("#")), [OTHER + base + "main.m3u8"]);
  const main = names(await get(base + "main.m3u8"));
  assert.deepEqual(main, ["a", "v"].map(k => `${OTHER}${base}${k}.m3u8`));
  for (const f of main) {                // but what is next to a list has no name: the key; and the pieces are at the site itself
    const l = names(await get(f.slice(OTHER.length)));
    assert.ok(l.length > 2 && l.filter(x => !x.startsWith("https://")).every(x => /^[av]\.key$/.test(x)) && !l.some(x => x.startsWith(OTHER)), l.slice(0, 3));
  }
  const dir = address("sm10").base, [sound, picture] = names(await get(dir + "main.m3u8"));
  for (const [k, f] of [["a", sound], ["v", picture]]) {
    assert.ok(f.startsWith(OTHER + dir + k + "."), f);
    for (const x of names(await get(f.slice(OTHER.length), IP))) assert.match(x, new RegExp(`^${k}\\.[0-9a-f]{12}\\.(?:key|\\d+\\.cmf${k})$`));
  }
  for (const f of [address("sm404").base + "main.m3u8", at("n-gone").replace(/p[^/]*$/, "n-gone.m3u8")]) assert.ok((await get(f)).text.includes(`\n${OTHER}/notice/gone.ts\n`), f);
  await upper(10001);
  const [, , , place] = row(await lower(10001), 10001);
  assert.deepEqual(names(await get(at(place), { ...IP, "user-agent": YT })), [OTHER + address("sm10001").base + "main.m3u8"]);
  // what was pasted may be such an address again
  assert.equal((await make(made.path)).id, "sm9");
});

test("what still comes under the name of the page is counted, until nothing does", async t => {
  film("sm9");
  const dir = address("sm9").base, now = 1798700000, play = { host: "play.example.com" }, page = { host: "nico.example.com" }, old = async () => { const s = await told(); return [s.all.old, s.old]; };
  const ask = (file, headers) => new Promise((ok, no) => http.get(base + file, { headers }, r => r.resume().once("end", ok)).once("error", no));       // fetch does not take another name
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  await ask(dir + "play.m3u8", { ...IP, ...page });                        // there is only one name
  assert.deepEqual(await old(), [0, null]);
  set.media = "https://play.example.com";
  for (const how of [play, HERE]) { await ask(dir + "play.m3u8", { ...IP, ...page, ...how }); await ask(`/w/${world.key()}/u0000.png`, { ...IP, ...page, ...how }); }
  for (const f of ["/status.json", dir.replace(/[^.]+\/$/, "AAAAAAAAAAAAAAAAAAAAAA/") + "play.m3u8", "/w/AAAAAAAAAAAAAAAA/u0000.png"]) await ask(f, { ...IP, ...page });
  assert.deepEqual(await old(), [0, null]);
  await ask(dir + "play.m3u8", { ...IP, ...page });
  t.mock.timers.setTime((now + 60) * 1000);
  await ask(`/w/${world.key()}/u0000.png`, { ...IP2, ...page });
  assert.deepEqual(await old(), [2, now + 60]);
});

test("what the unit says", () => {
  const is = () => [set.name, set.media, set.relay];
  assert.deepEqual([settings({}), ...is()], ["", "", "", false]);          // nothing is passed on when nobody has said so
  const unit = fs.readFileSync(path.join(import.meta.dirname, "tv-video.service"), "utf8").replaceAll("\r", "").replace("@NAME@", "nico.example.com").replace("@MEDIA@", "https://play.example.com");
  const env = Object.fromEntries([...unit.matchAll(/^Environment=(\w+)=(.*)$/gm)].map(m => m.slice(1)));
  assert.deepEqual(env, { TV_VIDEO_NAME: "nico.example.com", TV_VIDEO_MEDIA: "https://play.example.com", TV_VIDEO_RELAY: "off" });
  for (const TV_VIDEO_RELAY of ["on", "off", ""]) assert.deepEqual([settings({ ...env, TV_VIDEO_RELAY }), ...is()], ["", "nico.example.com", "https://play.example.com", TV_VIDEO_RELAY === "on"]);
  assert.deepEqual([settings({ TV_VIDEO_NAME: "", TV_VIDEO_MEDIA: "", TV_VIDEO_RELAY: "off" }), ...is()], ["", "", "", false]);
  for (const [what, all] of Object.entries({
    TV_VIDEO_NAME: ["@NAME@", "localhost", "https://nico.example.com", "nico.example.com/", "nico.example.com:443", "Nico.example.com", "a b.example.com", "nico.example.com)", "nico.example.com\n", ".example.com", "nico..example.com", "-nico.example.com", "nico-.example.com", "nico.example.1"],
    TV_VIDEO_MEDIA: ["@MEDIA@", "http://play.example.com", "play.example.com", "https://play.example.com/", "https://a b", "https://localhost", "https://play.example.com-"], TV_VIDEO_RELAY: ["ON", "1", "true", " on", "@RELAY@"],
  })) for (const wrong of all) assert.deepEqual([settings({ ...env, [what]: wrong }).split(" ")[0], ...is()], [what, "", "", false], wrong);
});

test("with a wrong setting it does not start", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-"));
  fs.writeFileSync(path.join(dir, "secret"), "11".repeat(32));
  const say = env => spawnSync(process.execPath, [path.join(import.meta.dirname, "tv-video.mjs"), "world", "https://nico.example.com", dir], { env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(say({ TV_VIDEO_NAME: "nico.example.com", TV_VIDEO_MEDIA: "https://play.example.com", TV_VIDEO_RELAY: "off" }).status, 0);
  for (const what of ["TV_VIDEO_NAME", "TV_VIDEO_MEDIA", "TV_VIDEO_RELAY"]) { const r = say({ [what]: "http://nico.example.com" }); assert.deepEqual([r.status, r.stdout], [1, ""], what); assert.match(r.stderr, new RegExp(`^tv-video: ${what} has to be .+\n$`)); }
  fs.rmSync(dir, { recursive: true });
});

test("the counts outlast a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-")), file = path.join(dir, "counts");
  tally.save(file);
  assert.deepEqual(fs.readdirSync(dir), []);                               // there is nothing new
  tally.load(file);                    // the first start
  tally.add("plays"); tally.add("bytes", 5e10); tally.note("play"); tally.note("old");
  const was = structuredClone([tally.days, tally.all, tally.from, tally.last]), now = () => [tally.days, tally.all, tally.from, tally.last];
  tally.save(file);
  assert.deepEqual([fs.readdirSync(dir), tally.news], [["counts"], false]);
  tally.clear();
  tally.load(file);
  assert.deepEqual(now(), was);
  tally.add("no");
  tally.save(path.join(dir, "no", "such", "folder"));
  assert.equal(tally.news, true);      // then it is tried again
  for (const odd of ["", "{", "null", "[]", '{"from":5,"days":5,"all":null,"last":7}', '{"from":"2026-12-31","days":{"x":{"plays":1},"2026-12-31":{"plays":-1,"no":"7","page":1.5,"world":1e99}},"all":[],"last":{"play":"5","bad":5}}']) {
    fs.writeFileSync(file, odd);
    tally.load(file);
    assert.deepEqual([tally.all, tally.last, Object.values(tally.days)], [NONE, {}, odd.includes("2026") ? [NONE] : []], odd);
    tally.add("plays");
    assert.equal(tally.all.plays, 1);
  }
  fs.rmSync(dir, { recursive: true });
});

test("a world: the command for the list takes a name and nothing else", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "secret"), "ab".repeat(32) + "\n");
  const list = site => spawnSync(process.execPath, [path.join(import.meta.dirname, "tv-video.mjs"), "world", ...site, dir], { encoding: "utf8" });
  const good = list(["https://nico.example.com"]), all = good.stdout.trimEnd().split("\n");
  assert.deepEqual([good.status, good.stderr, all.length], [0, "", 17010]);
  assert.ok(all.every(x => /^https:\/\/nico\.example\.com\/w\/[\w-]{16}\/[\w.-]+$/.test(x)));
  assert.equal(list(["https://nico.example.com/"]).stdout, good.stdout);   // as a browser gives it
  for (const wrong of [[], ["nico.example.com"], ["http://nico.example.com"], ["https://nico.example.com//"], ["https://nico.example.com/w"], ["https://nico.example.com:443"], ["https://localhost"], ["https://a b.example.com"], ["https://-nico.example.com"], ["https://nico-.example.com"], ["https://nico.example.1"],
    ["https://nico.example.com", "https://play.example.com"], ["https://nico.example.com", "new"]]) {
    const r = list(wrong);
    assert.deepEqual([r.status, r.stdout, r.stderr.split("?")[0]], [1, "", "tv-video: which name"], String(wrong));
  }
  fs.rmSync(path.join(dir, "secret"));
  assert.match(list(["https://nico.example.com"]).stderr, /^tv-video: no secret/);
});

test("a world: the list", () => {
  const l = world.list("https://nico.example.com"), k = `https://nico.example.com/w/${world.key()}/`;
  assert.equal(l.length, 17010);
  assert.deepEqual([l[0], l[5812], l[5999], l[6000], l[9456], l[15999], l[16000], l[16999], l[17000]], ["u0000.png", "u5812.png", "u5999.png", "l0000.txt", "l3456.txt", "l9999.txt", "p000.m3u8", "p999.m3u8", "n-gone.m3u8"].map(x => k + x));
  assert.equal(new Set(l).size, l.length);
});

test("the secret", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tv-video-")), file = path.join(dir, "secret");
  for (const bad of ["", "12", "zz".repeat(32), "11".repeat(33)]) { fs.writeFileSync(file, bad); assert.throws(() => readSecret(file), /no secret/); }
  fs.writeFileSync(file, "ab".repeat(32) + "\n");
  assert.equal(readSecret(file).length, 32);
  fs.rmSync(dir, { recursive: true });
});
