# Nico HLS Gateway

VRChat のワールドの動画プレイヤーに貼られたニコニコ動画の URL を、VRChat で再生できる URL に変えてから、プレイヤーに渡します。iwaSync3、VizVid、YamaPlayer、KineL式(りら式)VideoPlayer につながります。

1. Unity のメニューの「GameObject」→「Nico HLS Gateway」で、シーンに 1 つ置きます。再生には AVPro（Live、Stream）を使います。たいていのプレイヤーは、自動で切り替わります。
2. VRChat の Web サイトの「Edit World Info」で、「Video Player Allowed Domains」に `play.emerauda.com` を加えます（Public と Group Public で使うとき）。
3. 見る人は、VRChat の設定で「信頼されていないURLを許可する」（Allow Untrusted URLs）をオンにします。

いまの版は試験版（beta）です。試したのは Unity の中までで、VRChat の中ではまだ試していません。

ニコニコの規約でこのような使い方が許可されているかどうかは、確認できていません。ワールドに入れるかどうかは、自分で判断してください。

くわしい説明、上限、プレイヤーごとの違い: https://github.com/emerauda/nico-hls-gateway/blob/main/docs/players.md

非公式のものです。株式会社ドワンゴ（ニコニコ）、VRChat Inc.、各プレイヤーの作者とは関係がありません。スクリプトは、AI の助けを借りて書きました。ワールドをアップロードする画面の「AI Usage」では、「AI Code」にあたります。

スペシャルサンクス: 茅野ななみさん（https://nicovrc.net/）。ニコニコ動画の URL を変換して VRChat で再生するという考えは、nicovrc.net から来ています。コードは使っていません。

---

The address of a Niconico video that somebody pastes into the video player of your VRChat world is turned into one that VRChat can play before the player gets it. For iwaSync3, VizVid, YamaPlayer and KineLVideoPlayer.

1. Put one into the scene: GameObject → Nico HLS Gateway. The videos play with AVPro (“Live”, “Stream”); most players are switched to it by themselves.
2. For Public and Group Public, add `play.emerauda.com` to “Video Player Allowed Domains” (VRChat's website, Edit World Info).
3. Everybody who watches turns on “Allow Untrusted URLs” in VRChat's settings.

This version is a beta: it has been tried in Unity only, not inside VRChat yet.

I could not confirm that Niconico's terms permit this kind of use. Please decide for yourself whether to put it into your world.

Guide, limits, and what differs from player to player: https://github.com/emerauda/nico-hls-gateway/blob/main/docs/players.en.md

Unofficial: not affiliated with DWANGO Co., Ltd. (Niconico), VRChat Inc. or the authors of the players. The scripts were written with the help of AI. In the upload window, that is “AI Code” under “AI Usage”.

Special thanks: Nanami Chino (https://nicovrc.net/). The idea of converting the addresses for VRChat comes from nicovrc.net. No code was taken from it.
