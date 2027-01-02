# nico-hls-gateway

[English](#english)

ニコニコ動画の URL を、VRChat の動画プレイヤーで再生できる URL に変えるサーバーです。変換ページのほかに、ワールドの動画プレイヤーに貼られた URL をその場で変換する Unity の部品と、そのための API があります。

**ワールドを作る方へ**: iwaSync3、VizVid、YamaPlayer、KineL式(りら式)VideoPlayer でニコニコ動画を再生できるようにする方法は、[docs/players.md](docs/players.md) にあります。サーバーを用意しなくても使えます。

非公式のものです。株式会社ドワンゴ（ニコニコ）、VRChat Inc.、各プレイヤーの作者とは関係がなく、承認も受けていません。

https://video.emerauda.com/ は、このプログラムで動かしているサービスです（ページのデザインは別のものです）。

## しくみ

ニコニコは、アカウントのない視聴者にも、再生用のリスト（HLS のプレイリスト）と鍵を、クッキーと一緒に渡します。リストと鍵を読み込むには、このクッキーが要ります。VRChat のプレイヤーに渡せるのは URL だけなので、ニコニコ動画の URL は、そのままでは再生できません。

このサーバーは、アカウントのない視聴者としてニコニコに問い合わせ、受け取ったリストと鍵を、署名の付いた URL で渡します。映像と音は、見る人のプレイヤーがニコニコから直接受け取ります（[中継](#中継)をオンにした場合の、一部のチャンネル動画を除く）。サーバーは暗号を解きません。動画も保存しません。

```mermaid
flowchart LR
    server["このサーバー"] -->|"問い合わせ"| nico["ニコニコ動画"]
    server -->|"リストと鍵"| player["VRChat の<br/>プレイヤー"]
    nico -->|"映像と音"| player
```

## 再生できないもの

- ニコニコが、アカウントのない人に見せていない動画（センシティブ、チャンネル会員限定、プレミアム会員限定、有料）
- 見られる国の制限で断られた動画
- 映像と音にもクッキーが要る、一部のチャンネル動画（[中継](#中継)をオンにすると再生できます）
- DRM の付いた動画
- およそ 12 時間を超える動画
- 生放送、マイリスト、シリーズのページ

画質は、ニコニコにログインしないで見たときと同じです。コメントは表示されません。YouTube と X の URL は、たいてい VRChat がそのまま再生できるので変換しません。Quest とスマートフォンの VRChat では確かめていません。

## VRChat での使い方

1. VRChat の設定の「信頼されていないURLを許可する」（Allow Untrusted URLs）をオンにします。見る人それぞれに必要です。
2. ワールドのプレイヤーで、iwaSync3 なら「Live」、ほかのプレイヤーなら「AVPro」（「Live」や「Stream」という名前のこともあります）を選びます。
3. 変換ページで作った URL を、プレイヤーの URL の欄に貼ります。URL は 24 時間使えます。それまでに見始めた人は、最後まで見られます。

[部品](docs/players.md#部品を入れる)の入ったワールドでは、2 と 3 の代わりに、ニコニコ動画の URL をそのまま貼れます。

Public と Group Public のインスタンスでは、ワールドの作者の許可も要ります。VRChat の Web サイトにある「Edit World Info」の「Video Player Allowed Domains」に、変換した URL のドメインを加えてもらってください。

## 必要なもの

- Debian 13 のサーバー。ほかの OS では確かめていません。nginx、Node.js、curl、openssl は、Debian のパッケージを使います。nginx.org の nginx が入っているサーバーには、設定ファイルの置き方が違うのでインストールできません。ほかのサイトの設定に `listen 203.0.113.5:443` のような IP アドレス付きの行があるときも使えません（`installed` と出ても、外からはそのサイトにつながります）。npm のパッケージは使いません
- 外から TCP の 80 番と 443 番につながる IPv4 アドレス
- 自分のドメイン名。A レコードだけを置き、AAAA レコードは置きません

メモリーは 50〜70 MB ほど使います（上限は 200 MB）。映像と音が通らないので、通信はリストと鍵の分だけです。

## インストール

`nico.example.com` は、自分のドメイン名に読み替えてください。

1. DNS の A レコードを、サーバーの IPv4 アドレスに向けます。

2. パッケージと、Let's Encrypt の証明書を用意します。

   ```bash
   sudo apt update
   sudo apt install nginx nodejs curl openssl git certbot python3-certbot-nginx
   sudo certbot certonly --nginx -d nico.example.com --deploy-hook "systemctl reload nginx"
   ```

   証明書は、certbot が自動で更新します。`certonly` を付けないと、同じ名前の設定が nginx に残り、次の手順で断られます。

3. インストールします。

   ```bash
   git clone https://github.com/emerauda/nico-hls-gateway
   cd nico-hls-gateway
   sudo bash server/tv-video-install.sh install server nico.example.com new
   ```

`tv-video: installed` と出れば完了です。`https://nico.example.com/` で変換ページが開きます。tv-video は、このリポジトリのプログラムの名前、コマンドの中の `server` は、入れるファイルのあるフォルダーです。

スクリプトは最後に sm9 を変換して、リストと鍵を受け取れることまで確かめます。ニコニコが混んでいるか、返事がなかったときは、`A VIDEO COULD NOT BE TRIED` とも出ますが、インストールは済んでいます。あとで[動作を確認](#動作の確認)してください。ほかの理由で失敗したときは、変えたものを元に戻して終わります。

証明書を更新できるかどうかは、`sudo certbot renew --dry-run` で確かめられます。`install` を `ready` に変えると、何も変えずに、インストールできるかどうかを調べます。何をどこに置くかは [server/tv-video-install.sh](server/tv-video-install.sh) の先頭に書いてあります。

末尾の `new` は、URL の署名に使う秘密を新しく作る指定です。秘密がすでにあるときは、付けても変わりません。

## 更新

```bash
cd nico-hls-gateway
git pull
sudo bash server/tv-video-install.sh install server nico.example.com
```

新しい版が動かないときは、スクリプトが前の版に戻します。変換ページの文や色は `server/video/` にあります。直したら、同じコマンドで入れ直します。直したファイルがあるときは、`git pull` の前に `git stash`、後に `git stash pop` を実行します。

## 動作の確認

```bash
sudo /usr/local/lib/tv-video/install.sh check
sudo journalctl -u tv-video
sudo curl --unix-socket /run/tv-video.sock http://localhost/status
```

- `check` は、インストールの最後と同じことを確かめます。
- `journalctl` に出るのは、起動と停止、エラーの種類です。`no look: changed` が続き、下の `site.ok` も `false` のときは、ニコニコの返事の形が変わっています。プログラムを直すまで使えません。暗号の形がほかと違う動画（DRM の付いたものなど）を調べたときにも、`no look: changed` が出ます。
- `/status` は、再生や変換の回数です。サーバーの中からだけ見られます。

外から監視するときは `https://nico.example.com/status.json` を使えます。`site.ok` が `true` なら、最後に調べたとき（`site.at`、Unix 時間）に、ニコニコから正しい返事が来ています。

変換した URL を VRChat の外のプレイヤーで確かめるときは、`play.m3u8` を `main.m3u8` に変えます。`play.m3u8` は VRChat に合わせた形なので、そのままでは開けないことがあります。

## アンインストール

```bash
sudo /usr/local/lib/tv-video/install.sh remove
```

`/etc/tv-video/secret` の秘密が残ります。秘密も消すときは、`remove` の代わりに `remove all` とします。`remove` のあとなら、クローンしたフォルダーで `sudo bash server/tv-video-install.sh remove all` を実行します。[中継](#中継)や、[ほかの人のワールドから使えるようにする](#ほかの人のワールドから使えるようにする)設定をしていたときは、それも残ります。秘密が変わると、それまでに変換した URL と、[ワールドに入れた URL](docs/world.md) は使えなくなります。パッケージと証明書は、そのまま残ります。

## 必要なときだけ使う設定

### 変換ページを Cloudflare のプロキシの後ろに置く

[Cloudflare の規約](https://www.cloudflare.com/service-specific-terms-application-services/)では、プロキシを通して動画を配るには、別の有料サービスが要ります（Enterprise プランを除く）。そのため、プレイヤーには、サーバーへ直接つながる 2 つ目のドメイン名を使います。

1. `play.example.com` の A レコードを、サーバーの IPv4 アドレスに向けます。プロキシは、どちらの名前もまだオフにしておきます。
2. 2 つの名前が入った証明書を 1 枚用意します。

   ```bash
   sudo certbot certonly --nginx --cert-name nico.example.com \
     -d nico.example.com -d play.example.com --deploy-hook "systemctl reload nginx"
   ```

3. 両方の名前でインストールします。初めてのときは、末尾に `new` も付けます。

   ```bash
   sudo bash server/tv-video-install.sh install server nico.example.com play.example.com
   ```

   これで、変換した URL は `play.example.com` になります。前に変換した URL も、期限まで使えます。`https://play.example.com/` を開いた人は、変換ページに移ります。

4. ワールドの「Video Player Allowed Domains」に、`play.example.com` を加えます。[ワールドに入れた URL](docs/world.md) は、`play.example.com` で作り直してください。プロキシをオンにした名前には Cloudflare が IPv6 のアドレスも付けるので、前のままでは、IPv6 を使える人が再生できないことがあります。

5. Cloudflare の SSL/TLS のモードを「Full (strict)」にして、`nico.example.com` だけプロキシをオンにします。前から使っているサーバーでは、`nico.example.com` の URL が再生に使われなくなってからにします。最後に使われた時刻（Unix 時間）は、[`/status`](#動作の確認) の `tally.old` に出ます。オンにしたあと、`sudo certbot renew --dry-run` で、証明書を更新できることを確かめます。

このあとの更新でも、両方の名前を書きます。

### Turnstile で、プログラムからの変換を分ける

変換ページで調べられる動画は、全員で 10 分に 40 本までです。Cloudflare Turnstile を使うと、確認を通っていない人の分は、この 40 本とは別の、10 分に 10 本（1 人 5 本まで）の枠になります。プログラムに全部を使い切られにくくなります。

Cloudflare の Turnstile で `nico.example.com` のウィジェットを作り、サイトキーとシークレットキーを、この順に 1 行ずつ書いたファイルを渡します。

```bash
sudo /usr/local/lib/tv-video/install.sh turnstile < keys.txt
rm keys.txt
```

`turnstile: good` と出れば使えます。シークレットキーが正しいと Cloudflare が答えるまで、何も変えません。`NOT KNOWN` と出て断られたときは、少し待ってから、もう一度渡してください。

サイトキーと合っているかどうかは、ここでは分かりません。変換ページで動画を 1 本変換して、[`/status`](#動作の確認) の `check: good` が増えることを確かめてください。直近の 1 時間に調べた動画では、確認をしないので増えません。sm9 はスクリプトも調べるので、ほかの動画を使ってください。

やめるときは、`echo off | sudo /usr/local/lib/tv-video/install.sh turnstile` を実行します。

### 中継

一部のチャンネル動画は、映像と音も、クッキーを持つ相手にしか送られません。初期設定では、そのような動画は断ります。次のようにすると、再生できるようになります。

```bash
sudo systemctl edit --drop-in=relay.conf --stdin tv-video <<'EOF'
[Service]
Environment=TV_VIDEO_RELAY=on
EOF
sudo systemctl restart tv-video
```

オンにすると、その動画の映像と音はサーバーが受け取り、URL を持っている人に送ります。その動画については、運営する人が送信していることになります。通信も増えます（合わせて毎秒 12.5 MB、受け取る分と送る分を足して 24 時間に 50 GB まで。1 か月では最大 1.5 TB ほど）。ほかの動画は、オンにしても中継しません。

この設定は、更新しても、アンインストールしても残ります。やめるときは、次のようにします（アンインストールしたあとなら、最後の行は要りません）。

```bash
sudo rm /etc/systemd/system/tv-video.service.d/relay.conf
sudo systemctl daemon-reload
sudo systemctl restart tv-video
```

### ほかの人のワールドから使えるようにする

ワールドからの入口（[API](docs/world.md)）は、初期設定では、サーバーごとの鍵がないと使えません。次のようにすると、鍵の代わりに `open` と書いた URL でも使えるようになります。1.1.0 からの機能なので、それより前の版では、先に[更新](#更新)してください。

```bash
sudo systemctl edit --drop-in=open.conf --stdin tv-video <<'EOF'
[Service]
Environment=TV_VIDEO_OPEN=on
EOF
sudo systemctl restart tv-video
sudo curl -s --unix-socket /run/tv-video.sock http://localhost/status | grep worlds
```

最後の行で `"worlds of others": "on, 0 places"` と出れば、使えるようになっています。

`https://nico.example.com/w/open`（2 つ目のドメイン名があるときは、そちら）を、[部品](docs/players.md#自分のサーバーを使う)の「変換サーバー」に入れれば、だれのワールドでも使えます。再生リストに書ける `https://nico.example.com/w/open/sm9.m3u8` の形の URL も、だれでも作れます。

知らない人が使うので、自分のワールドや変換ページとは別の枠で数えます（[上限](#上限)）。ただし、ニコニコが「多すぎる」と返したときの 1 分の休みは、自分のワールドと変換ページにもかかります。中継の要る動画は、この入口では再生できません。中継をオンにしていても同じです。

この設定は、更新しても、アンインストールしても残ります。やめるときは、次のようにします。使っていたワールドでは、ニコニコ動画が再生できなくなります。

```bash
sudo rm /etc/systemd/system/tv-video.service.d/open.conf
sudo systemctl daemon-reload
sudo systemctl restart tv-video
```

## 上限

「1 人」は、接続元の IP アドレスで数えます（IPv6 は先頭の 64 ビット）。同じ回線を使う人は、合わせて 1 人になります。

| 何を | どれだけ | 決めている所 |
|---|---|---|
| ニコニコで調べる動画 | 変換ページとワールドで、それぞれ 10 分に 40 本（変換ページは 1 人 15 本まで）。同時に 3 本で、1 人が待てるのは、調べている分も入れて 4 本。ニコニコが「多すぎる」と返したら 1 分休む | `tv-video.mjs` の `many`、`looks`、`atonce`、`quiet` |
| Turnstile の確認を通っていない人の動画 | 上の 40 本とは別に、10 分に 10 本（1 人 5 本まで） | `tv-video.mjs` の `few` |
| [`open`](#ほかの人のワールドから使えるようにする) を使うワールド | 上の 40 本とは別に、全部を合わせて 10 分に 40 本（1 人 15 本まで）。再生リストに書いた URL の分は、さらに別に同じ数。同時に 2 本。ニコニコが「多すぎる」と返したら 11 分休む | `tv-video.mjs` の `many`、`calm` |
| 変換ページ | 1 人 1 分に 2 回（続けて 16 回まで） | `tv-video.conf` の `tvv_make` |
| ワールド | 1 人 10 分に 20 本 | `tv-video.mjs` の `asks` |
| 変換した URL | 24 時間（ちょうどの時刻に切り上げ） | `tv-video.mjs` の `life` |
| 調べた動画を、調べ直さずに使う時間 | 1 時間。全部を合わせて 120 本まで（ワールドのプレイヤーに貼られた動画は、2 本に数えます） | `tv-video.mjs` の `again`、`known` |
| 中継 | 全員で毎秒 12.5 MB、24 時間に 50 GB | `tv-video.mjs` の `speed`、`flow` |
| メモリーと CPU | 200 MB、CPU 1 つの半分 | `tv-video.service` |

動画を 1 本調べるのに、ニコニコとおよそ 11 回通信します。だれも使っていないときも、ニコニコの様子を見るために、30 分に 1 回 sm9 を調べます。

変えるときは、`server/` のファイルを直して入れ直します。1 人ごとの上限は、nginx が渡すアドレスで数えます。プログラムは、必ず `server/tv-video.conf` の設定の nginx の後ろで動かしてください。

## 記録するもの、しないもの

どの動画が変換・再生されたか、だれが使ったかは、ディスクに書きません。このドメイン名では、nginx のアクセスログとエラーログも切ってあります。

残るのは、次のものです。

- 再生、変換、断った数と、最後に再生された時刻（`/var/lib/private/tv-video/`、日ごとの数は 8 日分）
- エラーの種類（journal）
- ワールドの URL に割り当てた動画の番号と長さ（`/run/tv-video/`。だれが使ったかは入りません。メモリーの上なので、マシンを再起動すると消えます）

メモリーの中だけに置くものもあります。

- 接続元の IP アドレス。上限を数えるためと、[ワールドから届いた番号](docs/world.md)を組み合わせるために使い、10 分ほどで消します。ワールドから開かれた URL（どの動画かが分かります）も、そのあいだは一緒に置きます
- 最近調べた 120 本までの、番号と題名。ニコニコから受け取った URL の期限（1 日ほど）まで置きます

ニコニコには、調べた動画と、`tv-video/1.1 (+https://nico.example.com/)` という User-Agent が伝わります。映像と音を受け取る人の IP アドレスも、ニコニコのサイトで見るときと同じように伝わります（中継した動画を除く）。Turnstile を使うと、変換する人のブラウザーは Cloudflare にもつながります。

## 規約と責任

[ニコニコ規約](https://account.nicovideo.jp/rules/account)の第 2 項は、明示的に許可された場合を除いて、ソフトウェアや第三者のサイトを使って動画データをダウンロードすることを禁じています（2026 年 12 月 31 日に確認）。このようなサービスが許可されていることは、確認できていません。運営する場合は、自分で規約を読み、自分の責任で判断してください。

使っているのは、ニコニコが公開していない API です。いつ変わっても、使えなくなってもおかしくありません。

- 上限を上げないでください。増えた分の負荷は、ニコニコにかかります。
- 動画を保存したり、配ったりするために使わないでください。
- 国の制限を避けるために使わないでください。

権利者の方のご連絡は、[Issue](https://github.com/emerauda/nico-hls-gateway/issues) にお願いします。公開したくない内容は、X の [@Aoi_Emerauda](https://x.com/Aoi_Emerauda) へお送りください。

## ワールドの中から使う

- プレイヤーに貼られたニコニコ動画の URL を、変換ページを開かずに再生する部品（試験版）が [unity/](unity/com.emerauda.nico-hls-gateway) にあります。入れ方、プレイヤーごとの違い、再生リストへの書き方は [docs/players.md](docs/players.md) にまとめました。
- 自分でスクリプトを書く方のために、API の説明が [docs/world.md](docs/world.md) にあります。

## テスト

```bash
node --test
```

ニコニコの代わりになるサーバーをテストの中で動かすので、外にはつながりません。

Unity の部品のテストは、この中にはありません。

再生できない理由を知らせる映像（`server/video/notice/`）は、`tools/notices.mjs` で作ったものです。文とコマンドは、このファイルの先頭にあります。作り直すには Chrome と ffmpeg が要り、文字の書体が今のものと少し変わります。

## スペシャルサンクス

- 茅野ななみさん（[nicovrc.net](https://nicovrc.net/)）。ニコニコ動画の URL を変換して VRChat で再生するという考えと、1 行だけのリストを先に渡す工夫は、nicovrc.net から来ています。
- [yt-dlp](https://github.com/yt-dlp/yt-dlp)。ニコニコの API について、ここから学びました。

どちらのコードも使っていません。

## ライセンス

[MIT](LICENSE)。このプログラムのライセンスで、動画や音の権利は含みません。

---

## English

A server that turns the address of a Niconico video into one that the video players in VRChat can play. It has a page for converting, a Unity package that does it right in the video player of a world, and an API for worlds.

**If you make worlds**: [docs/players.en.md](docs/players.en.md) tells how to play Niconico videos in iwaSync3, VizVid, YamaPlayer and KineLVideoPlayer. You do not need a server for that.

Unofficial: not affiliated with or approved by DWANGO Co., Ltd. (Niconico), VRChat Inc. or the authors of the players. A service that runs on it: https://video.emerauda.com/en/ (with a page of another design).

**How it works.** Niconico gives every visitor, even without an account, the playlists, the keys and a cookie that is needed to load them. VRChat's player is only handed an address, so it never has that cookie. This server asks Niconico as a visitor without an account, and passes the playlists and keys on under a signed address. Picture and sound go from Niconico straight to each viewer, except for relayed videos (see below). Nothing is decrypted or saved.

**What does not play.** Videos that need an account (sensitive, members-only, premium, paid), videos refused because of the country, a few channel videos (see the relay below), videos with DRM, videos longer than about 12 hours, live broadcasts, lists and series. Comments are not shown. Quest and phones have not been tested.

**In VRChat.** Everybody who watches needs “Allow Untrusted URLs”. Choose “Live” in iwaSync3 or “AVPro” in other players (some call it “Live” or “Stream”). In Public and Group Public instances the creator of the world has to add the domain to “Video Player Allowed Domains”. An address made on the page works for 24 hours.

**Installing.** It needs Debian 13 with Debian's own nginx (not the one of nginx.org), a public IPv4 address with ports 80 and 443, and a domain name with an A record and no AAAA record. It cannot be used next to a site whose `listen` line has an IP address in front of 443: even if it says `installed`, visitors get that other site.

```bash
sudo apt update
sudo apt install nginx nodejs curl openssl git certbot python3-certbot-nginx
sudo certbot certonly --nginx -d nico.example.com --deploy-hook "systemctl reload nginx"
git clone https://github.com/emerauda/nico-hls-gateway
cd nico-hls-gateway
sudo bash server/tv-video-install.sh install server nico.example.com new
```

`tv-video: installed` means that it is done. With `A VIDEO COULD NOT BE TRIED`, Niconico was busy or gave no answer: run `check` later. When something fails, everything is put back. In the command, `server` is the folder with the files. To update, run `git pull` and the last command without `new`. For the rest, use `sudo /usr/local/lib/tv-video/install.sh` with `check`, `remove`, or `remove all`, which deletes the signing secret as well. `sudo certbot renew --dry-run` shows whether the certificate can be renewed.

**Options.**

- Unless you are an Enterprise customer, Cloudflare's terms require a separate paid service to serve video through its proxy. To put only the page behind it, give the players a second name that leads straight to the server: `install server nico.example.com play.example.com`, with one certificate for both. Add the second name to “Video Player Allowed Domains”, and give your worlds a new list of addresses under it. Then switch the proxy on for the page's name only, with the SSL/TLS mode “Full (strict)”, once nothing is played under that name any more (`tally.old` in `/status` is the time of the last use). Name both at every update.
- For Cloudflare Turnstile on the page: `install.sh turnstile < keys.txt`, a file with the site key and the secret key, one on each line. Nothing is changed before Cloudflare has confirmed the secret key. Whether the site key belongs to it shows only on the page: convert a video there and see whether `check: good` in `/status` goes up. Use one that has not been looked at within the last hour, and not sm9, which the script looks at itself: those need no check, so nothing is counted. Those who have not passed the check share 10 videos in 10 minutes (5 for each IP address), separate from the 40 for the page.
- The relay is off by default. With a few channel videos, even picture and sound are sent only to the holder of the cookie. With the lines `[Service]` and `Environment=TV_VIDEO_RELAY=on` ([command](#中継)) your server fetches these videos and sends them on, so it is you who transmits them, up to 50 GB a day, in and out together. The setting stays when you update or remove tv-video.
- The entrance for worlds needs the key of your server. With the lines `[Service]` and `Environment=TV_VIDEO_OPEN=on` ([command](#ほかの人のワールドから使えるようにする)) the word `open` works in its place, for anybody's world: `https://nico.example.com/w/open` (if the players have a second name, only under that one). This needs version 1.1.0 or later. These worlds have limits of their own, but when Niconico says “too many”, the pause of a minute is for your page and your own worlds as well. Videos that need the relay are refused there. This setting stays as well. `/status` then says `"worlds of others": "on, …"`.

**Limits and records.** Two conversions a minute for each IP address (with IPv6, for each /64); 40 videos in 10 minutes for the page as a whole (15 for each IP address), as many for all your worlds together, and for those that use `open` another 40 for what is pasted into a player and 40 for playlists (15 of each for one IP address). Inside a world, each IP address can ask for 20 videos in 10 minutes. One IP address can have four of them waiting or being looked up at a time. The numbers are in `server/tv-video.mjs` (`set`) and `server/tv-video.conf`. Which videos are played, and by whom, is not written to disk; counts, the time of the last playback and kinds of errors are. In memory are the IP addresses, for ten minutes or so, together with what was opened from a world, and the numbers and titles of the last 120 videos, for up to a day.

**Terms.** Section 2 of [Niconico's terms](https://account.nicovideo.jp/rules/account) forbids downloading video data through software or third-party sites unless this is expressly permitted. I could not confirm that a service like this is permitted. If you run one, read the terms yourself: the decision and the responsibility are yours. It uses interfaces that are not public and can change any day. Do not raise the limits: the load falls on Niconico. Do not use it to save or redistribute videos, or to get round limits by country. Rights holders, please open an [issue](https://github.com/emerauda/nico-hls-gateway/issues), or write to [@Aoi_Emerauda](https://x.com/Aoi_Emerauda) on X about what should not be public.

**Special thanks.** Nanami Chino ([nicovrc.net](https://nicovrc.net/)): the idea of converting addresses for VRChat, and that of a first list with a single line, come from nicovrc.net. [yt-dlp](https://github.com/yt-dlp/yt-dlp): what is known here about Niconico's interfaces was learned from it. No code was taken from either.

**More.** The package for worlds (beta): [docs/players.en.md](docs/players.en.md). The API behind it: [docs/world.md](docs/world.md#english). Tests: `node --test`. Licence: [MIT](LICENSE), for this program only, not for the videos or their sound.
