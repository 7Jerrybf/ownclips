<p align="center"><img src="docs/banner.jpg" alt="OwnClips" width="720"></p>

# OwnClips

**English** · [繁體中文](README.zh-TW.md)

Records your games automatically and marks the highlights. Your videos stay on your own PC, and you don't need OBS. When you want to show a clip to someone, you can turn it into a link in one click.

## What it does

- **Automatic recording**: starts when a game starts and stops when it ends. You don't press anything.
- **Kill markers**: for Valorant and League of Legends, OwnClips finds your kills, deaths and assists and puts them on the timeline. Click one to jump to that moment.
- **Highlights**: every kill becomes a highlight, and multi-kills are merged. Cut the ones you like into their own video files.
- **Record anything**: one key records any window or your whole screen.
- **Built-in player**: watch recordings, watch highlights and cut clips right inside OwnClips.
- **Share as a link**: upload a recording or clip to your own Google Drive or OneDrive, or to Litterbox / catbox.moe, and copy the link.
- **English and 繁體中文** interface.

## Supported games

| Game | How it records | Kill markers |
|---|---|---|
| Valorant | One video per match | Yes |
| League of Legends | One video per match | Yes |
| Any other game | From launching the game to closing it | No |

The Valorant range and tutorial, and League's practice tool, tutorial, spectating and replays, are not recorded.

## Install

You need a Windows 10 or Windows 11 PC. Everything else is in the installer.

1. Download `OwnClips_x.x.x_x64-setup.exe` from the [releases page](https://github.com/7Jerrybf/ownclips/releases/tag/setup).
2. Double-click it. If a blue **"Windows protected your PC"** window appears, click **More info** → **Run anyway**. This happens because the app is made by an individual and isn't signed with a paid Microsoft certificate. It doesn't mean there is a virus.
3. Click **Next** → **Install** → **Finish**. If Windows asks whether to allow the app to make changes, click **Yes**.

Then press the Windows key, search for **OwnClips** and open it.

## Getting started

The bar on the left has three icons: **Recordings**, **Highlights** and **Settings**. Hover over an icon to see its name. At the bottom are the record button and a status dot.

1. **Keep OwnClips open.** A green dot at the bottom left means auto-recording is ready.
2. **Go play.** When recording starts, the bottom left shows a pulsing red dot and a timer.
3. **Come back and watch.** After ten seconds or so of processing, the match appears under **Recordings**.

Clicking ✕ in the top right only minimizes OwnClips to the system tray at the bottom right, and it keeps waiting in the background. To quit completely, right-click the tray icon → **Quit OwnClips**.

To start OwnClips with Windows, turn on **Start with Windows** in Settings → Background.

## Watching recordings and highlights

Click any recording under **Recordings**:

- On the **timeline**, green marks are kills, red are deaths and yellow are assists. Click one to jump to it.
- The **highlight ranges** list shows every kill range. Click one to play it, and press **Export** to save it as a video file.
- **Cut your own**: drag the two gold handles on the timeline to set the start and end, then press the scissors.

After you export a clip, OwnClips opens it straight away. All your clips are under **Highlights**, where you can play, share or delete them.

## Share a clip as a link

Open a recording or a clip and press **Share**. Pick where to upload:

| Where | Sign-in | How long it stays | Max size |
|---|---|---|---|
| **Google Drive** | Your Google account | As long as you keep it | Your Drive space |
| **OneDrive** | Your Microsoft account | As long as you keep it | Your OneDrive space |
| **Litterbox** | None | Deleted after 72 hours | 1 GB |
| **catbox.moe** | None | Kept permanently | 200 MB |

- The first time you use Google Drive or OneDrive, your browser opens to sign in. After that it just works. The video goes into your own cloud, and the link lets anyone who has it watch. You can unlink an account any time in Settings → Sharing.
- Litterbox and catbox.moe are public and anonymous: anyone with the link can watch, and nobody is signed in. Don't upload anything private there.
- When the upload finishes, the link is copied for you. A **Copy link** button appears next to **Share** so you can copy it again whenever you like. Uploading the same video again replaces the old link.
- Drive and OneDrive links open a web player; they don't play inline when pasted into Discord. Litterbox and catbox.moe links are the video file itself.

## Recording other games

OwnClips also records games other than Valorant and League automatically:

- It starts when a game window has been in front for more than 5 seconds.
- It stops when you close the game, or switch to something else for more than 3 minutes.
- To skip this one, press the stop button at the bottom left. That game won't auto-record again this time.

OwnClips recognizes games installed through Steam, Epic, Xbox, GOG, Ubisoft and EA, and games running full screen. If it gets one wrong:

- **A game isn't recorded**: with the game open, go to Settings → Game detection → Programs, press **Add…**, pick the game and set it to **Record**.
- **A program that isn't a game is recorded**: add it in the same place and set it to **Skip**.
- **You don't want other games recorded at all**: turn off **Record other games automatically**.

## Recording by hand

To record any window or your whole screen:

- Press the **record** button at the bottom left, pick a screen or window, and it starts. Press it again to stop.
- Or press the shortcut **Ctrl+Alt+F9**. It records the window in front, even in a full-screen game, and pressing it again stops. You can change the shortcut in Settings → Recording shortcut.

## Common settings

All under **Settings**, and saved automatically.

- **Audio**: **Game** records only the game's sound. **System** records everything the PC plays, including Discord voice and music.
- **Microphone**: turn it on to record your own voice too.
- **Resolution, FPS, quality**: lower them to make files smaller.
- **Location**: the folder recordings go to. By default it's **Videos\OwnClips**.
- **Storage limit**: when on, the oldest recordings are deleted automatically once the folder passes the size you set.
- **Before a kill / After a kill**: how many seconds each highlight keeps around a kill.
- **Language**: switch between 繁體中文 and English.

## FAQ

**How much space do recordings take?**
About 9 GB per hour, and about 5 GB for a ranked Valorant match. Turn on **Storage limit** in Settings to clear the oldest recordings automatically. To keep a match for good, hover over it under **Recordings** and press the **Keep** icon; kept matches are never deleted automatically.

**Valorant kills aren't detected.**
The default area assumes a 16:9 screen and the default in-game HUD. If your screen is a different shape or you changed the HUD, draw the area once:

1. Open Valorant and get to the lobby.
2. In OwnClips, go to Settings → Detection and press **Capture game screen**.
3. Drag a box around the kill feed at the top right, tall enough for about 5–6 rows.
4. Press **Save area**.

League of Legends doesn't need this.

**Will I get banned by anti-cheat?**
OwnClips doesn't modify the game or read its memory. It records the picture and sound the way OBS does, and uses information the game itself provides to tell when a match starts and ends.

**I opened OwnClips in the middle of a match.**
For Valorant and League, it starts recording the rest of the match right away.

**Google Drive or OneDrive says "not set up".**
Those two need an OAuth app registration that is built into the release. If your build doesn't have it, enter your own Client ID in Settings → Sharing; see [DEVELOPMENT.md](DEVELOPMENT.md) for how to get one. Litterbox and catbox.moe work without any setup.

**How do I update?**
When a new version is out, a blue button appears at the bottom left. Click it to update and restart; your recordings and settings are kept. You can't update while recording, so wait until you're done.

**How do I uninstall?**
Open Windows Settings → Apps → Installed apps, find OwnClips and choose **⋯ → Uninstall**. Your recordings aren't deleted; to clear them, delete the **Videos\OwnClips** folder yourself.

---

To build it yourself or learn how it works, see [DEVELOPMENT.md](DEVELOPMENT.md) (in Traditional Chinese).
