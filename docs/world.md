# ワールドから使うための API

[English](#english)

VRChat のワールドの中から、ニコニコ動画の番号をサーバーに伝え、どの URL を再生すればよいかを教えてもらう方法です。プレイヤーに貼られたニコニコ動画の URL を、変換ページを開かずに再生する部品を、自分で作る方のために書いています。できあがった部品を使う方と、再生リストにニコニコ動画を入れたいだけの方は、[players.md](players.md) を見てください。

Udon は、実行中に URL を作れません。読み込めるのは、前もってワールドに入れた URL と、利用者が入力した URL だけです。そこで、動画の番号を上 4 桁と下 4 桁に分け、どの URL を読み込むかで伝えます。答えは文字で返ります。

## URL の一覧を作る

サーバーで実行します。プレイヤー用の 2 つ目のドメイン名があるときは、そちらを書きます。

```bash
sudo /usr/bin/node /usr/local/lib/tv-video/tv-video.mjs world https://nico.example.com /etc/tv-video > urls.txt
```

1 行に 1 つ、17,010 個の URL ができます。どれも `https://nico.example.com/w/<鍵>/` で始まり、そのあとは次のとおりです。順番は変わりません。

| 何番目（0 から） | ファイル | 使い道 |
|---|---|---|
| 0〜5999 | `u0000.png`〜`u5999.png` | 番号の上 4 桁を伝える |
| 6000〜15999 | `l0000.txt`〜`l9999.txt` | 番号の下 4 桁を伝え、答えを受け取る |
| 16000〜16999 | `p000.m3u8`〜`p999.m3u8` | 動画を再生する |
| 17000〜17009 | `n-gone`、`n-private`、`n-sensitive`、`n-member`、`n-premium`、`n-paid`、`n-region`、`n-site`、`n-expired`、`n-none`（どれも `.m3u8`） | 再生できない理由を知らせる映像（10 秒、音なし） |

文字列から `VRCUrl` を作れるのは、Unity のエディターの中だけです。エディターのスクリプトで、この一覧を `VRCUrl` の配列にして、ワールドに入れておきます。

このほかに、動画を 1 本だけ指す URL があります（[再生リストに書いておく URL](#再生リストに書いておく-url)）。

## 鍵のいらない入口

[`TV_VIDEO_OPEN` をオンにしたサーバー](../README.md#ほかの人のワールドから使えるようにする)では、鍵の代わりに `open` と書いた URL も使えます。一覧を作るのに、サーバーも鍵も要りません。上の表の名前を、同じ順に並べるだけなので、エディターのスクリプトの中でも作れます。コマンドで作るなら、次のとおりです（Linux、macOS、Git Bash）。

```bash
w=https://play.emerauda.com/w/open
{
  seq -f "$w/u%04g.png" 0 5999
  seq -f "$w/l%04g.txt" 0 9999
  seq -f "$w/p%03g.m3u8" 0 999
  for n in gone private sensitive member premium paid region site expired none; do echo "$w/n-$n.m3u8"; done
} > urls.txt
```

`https://play.emerauda.com/w/open/` は、https://video.emerauda.com/ のサーバーの入口です。だれのワールドでも使えますが、個人が動かしているもので、いつまでも使えるという約束はできません。

ファイルの名前、番号の伝え方、答えの形は、鍵のある入口と同じです。知らない人のワールドから使われるので、次の所が違います。

- 鍵のある入口とは別の枠で数えます。ワールドを全部合わせて 10 分に 40 本、1 つの IP アドレスからは 15 本までです。[再生リストに書いておく URL](#再生リストに書いておく-url) で調べる動画は、これとは別に、同じ本数まで数えます。同時に調べるのは 2 本までで、ほかの入口の分を 1 本空けておきます。`p` の番号も別です。
- 中継の要る動画は、サーバーの中継がオンでも断ります（理由は `relay`）。
- 使えるのは、プレイヤー用のドメイン名だけです（2 つ目のドメイン名がないときは、そのドメイン名）。ほかのサイトのページからの読み込みだと、ブラウザの送るヘッダーから分かるときは、403 を返します。
- 非公開や会員限定のように、ニコニコがはっきり断った動画は、11 分のあいだ調べ直しません。ニコニコが「多すぎる」と返したときは、11 分休みます。鍵のある入口では、どちらも 1 分です。

## 再生リストに書いておく URL

再生リストや、ワールドに入ったときに流す動画のように、ワールドを作るときに動画が決まっているなら、番号を伝える必要はありません。次の形の URL を、ワールドに書いておけます。

```text
https://nico.example.com/w/<鍵>/sm9.m3u8
https://play.emerauda.com/w/open/sm9.m3u8
```

- `sm`、`so`、`ss`、`nm`、`nl` のどれかと、数字を書きます。大文字は使えません。番号の前に 0 を足すこともできません。
- 開かれたときに、サーバーが動画を調べます。再生できないときは、その理由の映像になります。上限を超えたときや、ニコニコが「多すぎる」と返したとき、ニコニコにつながらないときのように、動画そのものに問題がないときは、10 秒でなく 1 分の映像です。10 秒だと再生リストが次々に進み、そのたびに調べることになるので、長くしています。
- 期限はありません。割り当ても要らないので、`p` の URL と違って、ワールドに保存しておけます。
- 1 つの IP アドレスから開けるのは、10 分に 20 種類です。`p` とは別に数えます。

## 番号を伝えて、再生する

1. 番号の前に 0 を足して 8 桁にし、上 4 桁と下 4 桁に分けます。`sm9` なら `0000` と `0009`、`sm12345678` なら `1234` と `5678` です。
2. `u<上 4 桁>.png` を、画像として読み込みます。画像の中身（4×4 ピクセル）に意味はありません。
3. `l<下 4 桁>.txt` を、文字として読み込みます。これが答えです。2 と同時に始めてかまいません。ただし、直前にほかの画像を読み込んでいると、2 の画像が待たされて間に合わず、`again` が返ることがあります。
4. 答えから、自分の番号の行を探します。`v` の行なら、そこに書いてある番号の `p` の URL を、AVPro のプレイヤーで開きます。`n` の行なら、理由に合う `n-` の URL を開くか、自分で用意した文を出します。

伝えられるのは 59,999,999 番までです。`/watch/1234567890` のように英字の付かない番号は、この方法では伝えられません。

画像と文字に分けるのは、VRChat では、画像も文字も、それぞれ 5 秒に 1 つずつしか読み込めないからです。どちらも、読み込む人の設定の「信頼されていないURLを許可する」（Allow Untrusted URLs）がオンのときだけ読み込めます。

### 例: sm9

curl で試した結果です。

```console
$ W=https://nico.example.com/w/<鍵>
$ curl -s -o /dev/null $W/u0000.png
$ curl -s $W/l0009.txt
TVVIDEO|1|ok
v|9|sm9|441|320|新・豪血寺一族 -煩悩解放 - レッツゴー！陰陽師
end
$ curl -s $W/p441.m3u8
#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
/v/sm9.<期限>.<署名>/main.m3u8
```

最後のリストに URL が 1 つしかないのは、VRChat の yt-dlp に、この URL をそのまま選ばせるためです。映像と音のリストは、その先の `main.m3u8` にあります。2 つ目のドメイン名があるときは、`https://play.example.com/` から始まる URL になります。

一覧の中では、0 番目、6009 番目、16441 番目の URL です。`441` は、このときサーバーが割り当てた番号で、いつも同じではありません。

## 答えの形

文字コードは UTF-8、改行は LF です。1 行目は `TVVIDEO|1|<状態>` で、`1` はこの形式の版です。版が `1` のまま、行の終わりに `|` と新しい項目が付くことがあるので、知らない項目は無視してください。次に、番号ごとの行が 0〜3 行入ります。最後の行は `end` です。

```text
v|<番号>|<動画 ID>|<p の番号>|<再生される長さ（秒）>|<題名>
n|<番号>|<理由>
```

番号には、前の 0 が付きません。`p` の番号は、URL にするときに 3 桁にします（`7` なら `p007.m3u8`）。題名は 300 文字までで、`|`、`<`、`>` は全角に替えてあります。

サーバーに伝わるのは数字だけです。まず `sm` を調べ、ニコニコにないときだけ、`so`、`ss`、`nm`、`nl` を調べます。`sm` が削除されていると、同じ番号の `so` があっても `gone` が返ります。動画 ID が、貼られたものと違うときは、再生しないでください。

| 状態 | 意味 | すること |
|---|---|---|
| `ok` | 調べた | 自分の番号の行を使う。その行がなければ、`again` と同じにする |
| `again` | 上 4 桁が届いていない | 手順 2 からやり直す。続けて 2 回までにする |
| `busy` | この IP アドレスから聞いた数が多すぎる | 待つ（長くて 10 分） |

| 理由 | 意味 | 映像 |
|---|---|---|
| `gone` | 削除されたか、見つからない | `n-gone` |
| `wrong` | その番号の動画はない | `n-none` |
| `private` | 公開されていない | `n-private` |
| `later` | まだ公開されていない | `n-private` |
| `sensitive` | センシティブな動画 | `n-sensitive` |
| `member` | チャンネル会員限定 | `n-member` |
| `premium` | プレミアム会員限定 | `n-premium` |
| `paid` | 有料 | `n-paid` |
| `region` | 見られる国が限られている | `n-region` |
| `busy` | 問い合わせが多すぎて、いまは調べられない | `n-site` |
| `down` | ニコニコから返事がない | `n-site` |
| `changed` | ニコニコの返事を読めない | `n-site` |
| `relay` | サーバーの中継が必要で、オフになっている | `n-none` |
| `long` | 長すぎる | `n-none` |
| `refused` | そのほかの理由で、ニコニコに断られた | `n-none` |
| `none` | 再生できる映像がない | `n-none` |

ここにない理由が返ったときも、`n-none` を使います。

## p の URL

- だれが開いても、同じ動画が再生されます。聞くのは 1 人で足りるので、答えの番号をインスタンスの全員に同期して、同じ URL を開きます。
- 同じ動画には、同じ番号が返ります。割り当ては、最後に開かれてから、動画の長さに 6 時間を足したあいだ残ります。1,000 個がすべて埋まっているときは、いちばん長く開かれていないものが、別の動画に替わります。マシンを再起動すると、すべて消えます。
- このため、`p` の番号は保存しないでください。動画の番号を保存しておき、再生するときに聞き直します。
- 割り当てのないものを開くと、`n-expired` と同じ映像になります。

Public と Group Public のインスタンスでは、変換ページの URL と同じように、「Video Player Allowed Domains」に、`p` の URL のドメインを加える必要があります。

## 時間と上限

| 何を | どれだけ |
|---|---|
| 画像と文字の読み込み（VRChat の決まり） | それぞれ 5 秒に 1 つ |
| 動画プレイヤーの URL（VRChat の決まり） | 1 人 5 秒に 1 つ |
| 画像を読み込んだあと、文字を読み込むまで | 60 秒以内 |
| 文字が先に届いたとき、サーバーが画像を待つ時間 | 2 秒 |
| サーバーが答えるまで | 長くて 14 秒 |
| 1 つの IP アドレスから聞ける数 | 10 分に 20 本。`again` も数えます。超えると `busy` が返ります |
| 1 つの IP アドレスから開ける `p` | 10 分に 20 種類。超えると、`n-expired` と同じ映像になります |
| 1 つの IP アドレスから開ける、動画を 1 本だけ指す URL | 10 分に 20 種類。超えると、混み合っていることを伝える 1 分の映像になります |
| 1 つの IP アドレスからの `/w/` への通信 | 1 分に 60 回（続けて 41 回まで）。超えると 429 が返ります |
| 1 つの IP アドレスから、同時に調べてもらえる数 | 4 件（順番を待つ分も入れて。1 回の質問は、番号の組み合わせがいくつあっても 1 件）。超えた番号は、理由が `busy` の行になります |
| すべてのワールドを合わせて、ニコニコで調べる数 | 10 分に 40 本。ワールドで 1 時間以内に調べた動画は数えません。`open` の分は、別に 40 本（1 つの IP アドレスから 15 本）で、動画を 1 本だけ指す URL の分は、さらに別に同じ数です |

## 同じ IP アドレスから、ほかの人も聞くとき

サーバーは、上 4 桁と下 4 桁を、IP アドレスで結び付けます。同じ家の 2 人が同時に聞くと、どれとどれが組なのかは分かりません。そこで、新しいものから 3 つまでの上 4 桁と組み合わせ、できた番号をすべて調べて返します。`sm9` と `sm12345678` が同時なら、`l0009.txt` の答えには、`9` の行のほかに `12340009` の行が入ることがあります。

自分の番号の行だけを使えば、ほかの人の動画を再生することはありません。4 人以上が同時に聞くと、自分の行がないことがあります。そのときは、手順 2 からやり直します。余分に調べた組み合わせも、10 分に 20 本の上限に数えます。

## 鍵で守れるもの、守れないもの

鍵は、サーバーの秘密から作る 16 文字で、そのサーバーを使うすべてのワールドで同じです。鍵が違うと、403 が返ります（[`open`](#鍵のいらない入口) を使えるサーバーでは、`open` だけは鍵でなくても通ります）。

ただし、鍵はワールドのデータから取り出せるので、秘密にはできません。取り出した人は、ワールドと同じことができます。`p` の URL を順に開いて、いま割り当てられている動画を見ることも（1 つの IP アドレスから 10 分に 20 種類まで）、すべてのワールドで分け合っている、10 分に 40 本の枠を使い切ることもできます。変換ページの枠は別に数えます。ただし、ニコニコが「多すぎる」と返したときの 1 分の休みは、変換ページにもかかります。鍵から、サーバーの秘密や、変換した URL の署名は分かりません。

鍵の入った一覧は、公開のリポジトリなどに置かないでください。鍵を替えるには、`server/tv-video.mjs` の `world` の数を変えて（`1` なら `2` に）入れ直し、一覧を作り直します。前の一覧を入れたワールドは、新しい一覧に替えるまで使えなくなります。変換ページで作った URL には影響しません。

---

## English

For those who write their own client in a world: how to tell the server the number of a Niconico video and learn which address plays it. For a finished part, or if you only want Niconico videos in a playlist, see [players.en.md](players.en.md). Udon cannot build an address at runtime: it can only load those that were put into the world beforehand, or typed in by a player.

**The list.** The command [above](#url-の一覧を作る) prints 17,010 addresses, always in the same order. Counted from 0: 0–5999 are `u0000.png`–`u5999.png`, 6000–15999 `l0000.txt`–`l9999.txt`, 16000–16999 `p000.m3u8`–`p999.m3u8`, and 17000–17009 the clips `n-gone`, `n-private`, `n-sensitive`, `n-member`, `n-premium`, `n-paid`, `n-region`, `n-site`, `n-expired`, `n-none` (`.m3u8`, 10 seconds, silent). If players have a second name, use that one. A `VRCUrl` can be made from a string only in the editor, so an editor script has to put the list into the world.

**Without a key.** On a server with [`TV_VIDEO_OPEN=on`](../README.md#ほかの人のワールドから使えるようにする), the word `open` can stand in place of the key. The list can be made without a server and without a key: the same names in the same order, written by the editor script itself or with the commands [above](#鍵のいらない入口). `https://play.emerauda.com/w/open/` belongs to the server behind https://video.emerauda.com/en/: any world may use it, but it is run by one person, without a promise for how long. File names and answers are the same. What differs: its 40 videos in 10 minutes are counted separately (15 for each IP address), those opened with an address for a playlist apart from these (as many again), and so are its `p` numbers; it looks up two at the same time at most, so that one turn is always left for the others; videos that need the relay are always refused (`relay`); it answers only under the name for the players, and not to pages of other sites, as far as the headers of the browser show it (403); a video that Niconico has clearly refused (private, members only ...) is not looked up again for 11 minutes, and after Niconico has said “too many” it rests for 11 minutes (1 minute each with a key).

**An address for a playlist.** When the video is known while the world is made, nothing has to be asked: `https://nico.example.com/w/<key>/sm9.m3u8`, or `https://play.emerauda.com/w/open/sm9.m3u8`. Use `sm`, `so`, `ss`, `nm` or `nl` in small letters, and the digits, with no zeros before them. The server looks the video up when the address is opened, and plays the clip with the reason if there is nothing to play. When nothing is wrong with the video itself (a limit is reached, Niconico has said “too many”, or gives no answer), the clip lasts one minute: with 10 seconds a playlist would run on, and ask for every one of its videos. The address does not expire and needs no `p`, so it can stay in the world.

**Asking.** Pad the number with zeros to eight digits: `sm9` gives `0000` and `0009`. Load `u<first four>.png` as an image (its content means nothing) and `l<last four>.txt` as a string; both may start at the same time. When another image has been loaded just before, yours has to wait, and the answer may be `again`. The string is the answer. Look for the line with your own number. Numbers above 59,999,999, and addresses whose number has no letters, cannot be asked for. The [example](#例-sm9) shows this for `sm9`. The last list in it has a single address, so that VRChat's yt-dlp picks that one; the lists of picture and sound come after it, in `main.m3u8`.

**The answer.** UTF-8 with LF. The first line is `TVVIDEO|1|<state>`, the last one `end`. More fields may come at the end of a line one day, with a `|` before each, while the version stays `1`: ignore those that you do not know. Between them are up to three lines:

- `v|<number>|<video ID>|<number of p>|<seconds>|<title>`: open `p<three digits>.m3u8` in an AVPro player. In the title `|`, `<` and `>` are full-width. `sm` is looked up first, and `so`, `ss`, `nm` and `nl` only when Niconico has no such `sm`; where the `sm` was deleted, the answer is `gone` even if there is a `so` with that number. If the ID is not the one that was pasted, do not play it.
- `n|<number>|<why>`: it cannot be played. `gone`, `private`, `sensitive`, `member`, `premium`, `paid` and `region` have a clip of the same name. `later` (not released yet) goes with `n-private`; `busy`, `down` and `changed` (trouble with Niconico) with `n-site`; `relay`, `long`, `refused`, `none` and `wrong` (there is no such number) with `n-none`. Treat any other word like `none`.

When the state is `again`, or `ok` without a line for your number, start again with the image, but not more than twice in a row. When it is `busy`, this IP address has asked too often: wait, ten minutes at most.

**The `p` addresses.** Whoever opens one gets the same video, so one person asks and the number is synced to everybody. It stays assigned until the length of the video plus six hours have passed since it was last opened. When all 1,000 are taken, the one that has not been opened for the longest time goes to another video, and after a reboot of the machine none is left. So keep the number of the video, not the number of `p`. An unassigned one shows the same clip as `n-expired`. Public and Group Public instances also need the domain of these addresses in “Video Player Allowed Domains”.

**Times and limits.** VRChat loads one image and one string every five seconds, and one video address every five seconds for each user. The string has to come within 60 seconds after the image, or at most 2 seconds before it. The server answers within 14 seconds. Each IP address can ask for 20 videos in 10 minutes (`again` counts as well), after that the answer is `busy`. It can open 20 different `p` in 10 minutes, after that they play the same clip as `n-expired`; and 20 different playlist addresses, after that they play the clip of one minute. Requests to `/w/` are limited to 60 a minute (41 at once), after that the status is 429. One IP address can have four of them waiting or being looked up at a time (a question counts as one, however many numbers it can mean); for a fifth one the reason in its line is `busy`. All worlds together can have 40 videos looked up in 10 minutes, not counting those that a world has asked for within the last hour. Those that use `open` have another 40 (15 for each IP address), and as many again for playlist addresses.

**Several people at one IP address.** Only the IP address tells the server which halves belong together. So it combines the string with up to three of the latest images and returns a line for every number that this gives. Use only the line with your own number, and you never play what somebody else has asked for. Every further combination counts as a question.

**The key.** The 16 characters after `/w/` come from the server's secret and are the same for all its worlds. Without them the answer is 403 (but for the word `open`, on a server that has it switched on). They can be taken out of a world, so they are no secret. Whoever has them can do what a world can, which includes seeing which videos are assigned (20 in 10 minutes for each IP address) and using up the 40 videos that all worlds share. The page has a limit of its own, but when Niconico says “too many”, the pause of a minute is for both. The key says nothing about the secret or the signatures. Do not publish a list with the key in it. For a new key, change the number `world` in `server/tv-video.mjs` (from `1` to `2`), install again and make a new list; worlds with the old one stop working until they have it. Addresses from the page are not affected.
