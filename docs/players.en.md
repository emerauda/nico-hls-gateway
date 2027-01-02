# Niconico videos in the video player of your world

[日本語](players.md)

How to play videos of Niconico (nicovideo.jp) in a VRChat world that has iwaSync3, VizVid, YamaPlayer or KineLVideoPlayer. No file of a player is changed.

The addresses are converted by the server behind https://video.emerauda.com/en/. You can use [a server of your own](#a-server-of-your-own) instead.

Unofficial: not affiliated with or approved by DWANGO Co., Ltd. (Niconico), VRChat Inc. or the authors of the players.

## Which way

| What you want | How |
|---|---|
| Visitors can paste the address of a Niconico video into the player | [Add the package](#the-package) |
| Niconico videos in a playlist, or one that starts by itself | [Write the address in another form](#in-a-playlist). No package is needed |
| Watch one now, in a world as it is | Paste an address made on the [page](https://video.emerauda.com/en/). It works for 24 hours |

The package and the other form of address work together in one world.

## What every way needs

- **Everybody who watches** turns on “Allow Untrusted URLs” in VRChat's settings (Main Menu → Comfort & Safety → Safety).
- **The world**: for Public and Group Public instances, add `play.emerauda.com` to “Video Player Allowed Domains”. It is on VRChat's website: My Worlds, your world, “Edit World Info”. The world has to have been uploaded once.
- **The kind of player**: of VRChat's two video players, only AVPro can play these videos. Some players call it “Live” or “Stream”. The package usually switches to it by itself ([see below](#player-by-player)).

AVPro does not run in the Unity editor. To see a picture, use “Build & Test” or the uploaded world.

## In a playlist

Write the address like this. `sm9` is the number of the video. Numbers with `so`, `nm`, `ss` or `nl` work as well. Use small letters, and put no zeros before the number. A number without letters, as in `/watch/1397552685`, does not work here: convert the video once on the [page](https://video.emerauda.com/en/), and use the number with letters that stands between `/v/` and the first dot in the address made there.

| Address of the video | What to write |
|---|---|
| `https://www.nicovideo.jp/watch/sm9` | `https://play.emerauda.com/w/open/sm9.m3u8` |

And choose the kind of player:

| Player | Playlist | First video |
|---|---|---|
| iwaSync3 | Mode of the track: `Live` | Default Mode: `Live` |
| VizVid | `AvProPlayer` | `AvProPlayer` (where to put it: see below) |
| YamaPlayer | `AVProVideoPlayer` | `AVProVideoPlayer` |
| KineL v2 | `Stream` | `Stream` |
| KineL v3 | `AvPro` | `AvPro` |

- The server looks the video up when the address is opened. If it cannot be played, a clip says why: for 10 seconds when the reason is the video, for one minute when it is Niconico or this server. (For now, a video with DRM gets the one-minute clip, too.)
- In VizVid the video to start with goes into a playlist. Choose that playlist as “Default Playlist” and turn “Auto Play on Join” on. In a setup without playlists (such as “For Single Video Exhibition”), put it into “Default URL (PC)” and set “Auto Play Player Backend” to `AvProPlayer`.
- One IP address can open 20 different ones in 10 minutes, and have 15 of these looked up at Niconico (usually not needed when somebody has opened the video within the last hour). Up to 4 of them can be waiting or being looked up at the same time. For all worlds that use this server together, 40 videos are looked up in 10 minutes. Beyond that, a clip of one minute says that the server is busy. For a world that keeps playing a long list, use [a server of your own](#a-server-of-your-own).

Only this form belongs in a playlist. The other two stop working later, also when they are copied from a history:

| Address | How long it works |
|---|---|
| `https://play.emerauda.com/w/open/sm9.m3u8` | No end: always the same video, as long as the server runs |
| `https://play.emerauda.com/w/open/p441.m3u8` | What the package gives to the player. It ends 6 hours (and the length of the video) after it was last opened, and can belong to another video after that. It ends sooner when many people use the server, or when its machine is restarted |
| `https://play.emerauda.com/v/…/play.m3u8` | Made on the [page](https://video.emerauda.com/en/). It ends after about 24 hours |

## The package

**This version is a beta: a world with this package has not been tried inside VRChat yet** (January 2027; see [what has been tried, and what has not](#what-has-been-tried-and-what-has-not)). Once it is known to work there, the next version drops “(beta)” from its name.

It looks at the address that somebody puts into a player. If it is one of Niconico, it has it converted and gives the result to the player. An address of any other site is left alone. The player itself does the playing, so its lock, its queue and its sync work as they are set.

1. Add the package list to VCC or ALCOM, with the button on [this page](https://vpm.emerauda.com/en/) or by pasting this address where repositories are added:

   ```text
   https://vpm.emerauda.com/index.json
   ```

2. Add “Nico HLS Gateway (beta)” to your world project. It needs Worlds SDK 3.10.3 or later.
3. In Unity choose GameObject → Nico HLS Gateway. One object is put into the scene; it does not matter where.
4. Select it: the inspector lists the address fields that were found in the scene. Check that your player is among them, and upload as usual.

The players are connected automatically during each build. Those in your scene are not touched, so nothing has to be done again when you add a player or update one. In one world, 32 places can be connected. A panel of VizVid with two play buttons counts as two.

When a visitor pastes the address of a Niconico video (`https://nico.ms/sm9`, or just `sm9`, will do), the field says “Converting…”. Usually the player has the converted address within 10 seconds, or later when the server is busy; then it opens the video and plays it. With iwaSync3 and KineL v2, keep the panel with the field open until the player has the address: closing it ends the conversion. If it cannot be played, the reason stands there for 10 seconds. Only the person who pasted it sees these words. With YamaPlayer they stand beside the URL button or over the title of the video, not in the field.

For each person, one video is converted at a time. If you paste another one of Niconico meanwhile, only the last one is converted (the first one is given up even if the last one is refused). An address of another site, put into the same player or its queue, usually ends the conversion as well. So wait until one video is in the player or the queue before pasting the next. A converted address does not last (see the second form in [this table](#in-a-playlist)): do not queue videos that will be played more than 6 hours later.

### Player by player

| Player | Tried with | Works in | Does not work in |
|---|---|---|---|
| [iwaSync3](https://booth.pm/ja/items/2666275) | 3.8.0 | its panel, Queuelist | DesktopBar |
| [VizVid](https://github.com/JLChnToZ/VVMW) | 1.8.3 | its panels | the second of two fields (the address for Quest) |
| [YamaPlayer](https://github.com/koorimizuw/YamaPlayer) | 1.5.22 | its panels | the field that loads a playlist |
| [KineLVideoPlayer](https://github.com/niwaniwa/KineLVideoPlayer) | 2.5.5 (v2) | its panel, Queue | the panel with the local settings |

- **iwaSync3**: whether you paste into “Video” or “Live”, it plays in Live. That nothing can be pasted into the main panel while something plays is how iwaSync3 works. If the world has a Queuelist, paste it there. It plays when its turn comes, provided that this Queuelist is set as “Queuelist” in the inspector of iwaSync3 itself. Otherwise everything stops when a video that was started from the main panel ends, and the next one begins only when somebody presses the play button of the Queuelist.
- **VizVid**: the address is converted when you press a play button after pasting. VizVid chooses AVPro by itself. A panel without a confirm button cannot do that: leave it on AVPro.
- **YamaPlayer**: if it asks in a window what to do with the address, that window opens when the conversion is done, with AVPro already chosen. Press “Play” or “Add to queue”. The beta of 2.0 is not supported.
- **KineL**: v2 is switched to Stream by itself when its settings panel is in the scene (`KineLVP UI GlobalSettings`, part of the player's prefab). If that is not possible, the list in the inspector says so: then leave it on Stream. The version on BOOTH is 2.5.5. The 3.x from VPM contains both v2 and v3; the package is made to connect to v3 as well, but this has not been tried. The queue of v3 does not switch the kind: leave it on AvPro. There is a [report](https://github.com/niwaniwa/KineLVideoPlayer/issues/187) that in v3 from 3.4.0 on, the end of a video is not noticed with AVPro, so that queue and playlist do not go on.

The player does not learn the title of the video. Where it shows a title, the converted address may stand.

Fields that you put into “Fields to leave out” are not connected.

### When it does not work

| What you see | What to check |
|---|---|
| The address of Niconico just gives an error | Is the field in the list in the inspector? Was there a warning with `[NicoGateway]` in the console during the build? |
| “Converting…” disappears and nothing plays (iwaSync3, KineL v2) | Before the conversion was done, the panel with the field may have been closed, something else may have been typed into the field, or somebody else may have used the panel. Paste the address again and keep the panel open |
| The field says “Please turn on Allow Untrusted URLs in the settings” | The VRChat settings of the person who pasted it ([where](#what-every-way-needs)) |
| The field says “Please switch the player to AVPro (Live, Stream) first” | The kind of player could not be switched automatically. Switch it by hand, then paste the address again. If you cannot switch it, you may not be allowed to operate the player (YamaPlayer has permissions for that) |
| The field says “Please use the converter's page for this one” | Videos whose number has no letters, like `/watch/1397552685`, or is above 59,999,999, cannot be converted inside a world. Paste an address made on the [page](https://video.emerauda.com/en/) |
| It is converted but does not play (“Access Denied”) | “Allow Untrusted URLs” of the viewer, and “Video Player Allowed Domains” of the world. The error is the same for both |
| The field says “Busy” | The [limits](#limits-and-what-is-not-promised). Paste it again after about 10 minutes |
| The field says “No answer from the converter” | The [status page](https://www.emerauda.com/en/status/). If all is well there, paste the address again a little later: VRChat loads one text every 5 seconds, so this one can come too late when other scripts of the world are loading several |
| An address from the page does not play | Is the kind of player AVPro? |
| It switches to another video | VRChat does not cancel the loading of a video that was put in before, so that one can still appear later. Whoever sees the wrong video presses the reload button of the player (“Reload”; in VizVid “Re-Sync”). “Resync player” of KineL v2 does not help |
| iwaSync3: a video that is over flashes up again and again | This can happen when only the one who pasted it sees another video. It stops when that person reloads, or when somebody presses stop |

### Other players and your own scripts

Put the address field (`VRC Url Input Field`) into “More fields” in the inspector: the one in the scene, not the one of a prefab in the project folder. This works for a field

- whose “On End Edit” calls an event of Udon with `SendCustomEvent`,
- when that event reads the address from the field (`GetUrl()`), and does nothing if it is empty.

With an address of Niconico the event is sent twice: first while the field is empty, and again when the converted address is in it. For a video that cannot be played, only the first one comes. The same goes for a `SendCustomEvent` of your own in “On End Edit” of a field of iwaSync3, YamaPlayer or KineL v2. Anything else in “On End Edit” runs only the first time.

The kind of player is not switched: leave it on AVPro.

How a script can ask the server itself is described in [world.md](world.md#english).

### Updating

Update the package in VCC or ALCOM, then build and upload the world again. A world that has been uploaded keeps the version it was built with.

After you have updated a player, check that its field is still in the inspector's list, without a warning.

### Taking it out

Delete “Nico HLS Gateway” from the scene and remove the package in VCC or ALCOM. Nothing is left in the players. A world that has been uploaded keeps it until the next upload. The addresses in playlists go on working.

## Limits, and what is not promised

- This server is run by one person, for free. It may be down, and it may end. While it is down, Niconico videos do not play. Videos of other sites play as before.
- One IP address can convert 20 times in 10 minutes, and have 15 of these videos looked up at Niconico (usually not needed when somebody has converted the video within the last hour). Up to 4 of them can be waiting or being looked up at the same time. For all worlds that use this server together, 40 videos are looked up in 10 minutes. Videos in playlists are counted apart from these, another 40. A busy world may run into this.
- Videos that Niconico does not show without an account cannot be played, nor can the few channel videos that need the relay. There are [others](../README.md#english).
- It uses interfaces of Niconico that are not public. They may stop working any day. I could not confirm that [Niconico's terms](../README.md#english) permit this kind of use. Whether you put it into your world is for you to decide.

## Who learns what

- **This server**: the number of the video, and the IP addresses of those who paste and watch. The IP addresses are used for the limits, and to put together the number, which arrives in two halves. They are only kept in memory and not written to a file, for the 10 minutes or so of a limit together with the addresses that were opened from there. The number of a video stays in memory as long as its address of the form `p441.m3u8` works. The numbers and titles of the last 120 videos that were looked up stay there as well, until the addresses that Niconico gave for them expire (about a day). Neither says who used it. Anybody can open such an address, so it can be seen from outside which videos are in use. The package does not send names of users or worlds.
- **Niconico**: the IP addresses of those who watch. Picture and sound come from Niconico directly, as they do on its own site.

## A server of your own

For a busy world, or one that must not depend on this server, set up your own ([README](../README.md#english)). Put one of these into “Gateway” in the inspector:

- `https://play.example.com/w/<key>`: for your worlds only. The key is the 16 characters after `/w/` in the [list of addresses](world.md#english)
- `https://play.example.com/w/open`: when other people's worlds may use it, too ([setting](../README.md#english))

`play.example.com` stands for the second name, which is for the players. If your server has only one name, use that one. To check the address, add `/u0000.png` to its end and paste it into the address bar of a browser: an image like a small dot means that it is right (it is transparent, so some browsers show nothing). The error 403 means a wrong key or name, or that `open` is not switched on.

The key stands in the scene of your project and in the uploaded world, and visitors may be able to take it out of there. Do not put a scene with the key into a public repository.

Add that domain to “Video Player Allowed Domains” as well. Addresses in playlists have to be changed one by one.

## What has been tried, and what has not

In January 2027, on a Windows PC with Unity 2022.3.22f1 and Worlds SDK 3.10.7: the four players of the table, in a scene with this package and in the world file that the SDK makes of it. Both ran in Unity's play mode and used the real server, from pasting the address of a Niconico video to picture and sound. AVPro does not run in the Unity editor, so the media engine of Windows played the videos in its place.

**A world with this package has not been tried inside VRChat yet.** Playback with AVPro itself, sync between two or more people and the allowed domains of a Public instance are unchecked. It has not been tried on Quest or phones either.

If it does not work for you, please open an [issue](https://github.com/emerauda/nico-hls-gateway/issues) with the name and version of the player.

The scripts of the package were written with the help of AI. Where the upload window has “AI Usage”, this is “AI Code”.
