# QUINT

WebFest rebuilt as a native Windows game in Unreal Engine 5.9. The browser game in the parent folder is unchanged.

## Play

Run `Packaged/Windows/QUINT.exe`, or open `QUINT.uproject` and press Play.

The game looks for a `shared-music` folder next to the project or in any folder above it. Add other folders of `.con` or `rb3con` packages with the folder button on the song screen.

| Key | Action |
| --- | --- |
| A S J K L | Lanes 1 to 5. Easy has three lanes (A J L), Normal and Hard four (A S K L), and the highway is only as wide as its lanes |
| Esc or Space | Pause (Esc opens a menu in a shared round, which keeps running) |
| Space | Use an ability in battle (change it in Settings) |
| Tab | Change the target in battle |
| V | Hold to talk in a room (change it in Settings) |
| Left, Right | Change player while watching |
| Up, Down, Page Up, Page Down, Enter | Choose and start a song |

Settings > Keys holds two keys for every colour, separately for Expert, Normal and Hard, and Easy. The lower two follow Expert until SAME AS EXPERT is switched off. Settings > Notes has four colour schemes and the note speed (1x to 2.5x), which spreads the notes out without changing the song.

The eight best rounds of every song, part and difficulty are saved on this PC.

## Multiplayer

Start Steam, then choose MULTIPLAYER. Create a room or join one from the list, a friend or an invitation. A room holds eight players and is open, friends only or invite only.

- **Co-op**: all scores add up. Each player picks a part and difficulty.
- **Versus**: everyone plays the host's chart. The highest score wins.
- **Battle**: versus with abilities. Hit every note of a gold section to earn one. You can store three.

| Ability | Effect on the target |
| --- | --- |
| Flip Notes | Lanes trade places for 8 s |
| Lefty Flip | The highway is mirrored for 8 s |
| Broken String | A pad locks for 8 s, or until it is pressed ten times |
| Amp Overload | The highway shakes for 8 s (with reduced motion, distant notes go dark instead) |
| Double Notes | Extra notes that pay nothing for 8 s |
| Power Steal | Takes a stored ability |
| Blackout | Notes stay dark until they are close, for 8 s |
| Rush | Notes come in 70% faster for 8 s |
| Streak Drain | The multiplier drops to 1x |
| Shield | Yours: blocks the next attack |
| Boost | Yours: double points for 10 s |

Every other player's highway is shown small on the right, with their hits, misses, streak and the abilities working on them, about a third of a second behind.

A Steam name with a no-break space (or the blank Georgian letters U+1CBB and U+1CBC) is written in Permanent Marker. The first star in a name (★ ☆ ✪ ✫ ✦ ✧ ✬ ✭ ✮ ✯ ✰ ✴ ✵ ✶ ✷ ✸ ✹) colours it; ✪ is gold. The symbols themselves are not shown.

Joining a room in the middle of a round lets you watch it live, about a second behind. If the host leaves, another player takes over. Everyone needs their own copy of the song, because songs are never sent. Each player's game reports its own score, so play with people you trust.

Before release, put QUINT's own Steam App ID in `Config/DefaultGame.ini`. Until then it uses Valve's test app 480, and Steam shows friends "Spacewar".

## Build

    G:\Apps\UE_5.9\Engine\Build\BatchFiles\Build.bat QUINTEditor Win64 Development -Project=<full path>\QUINT.uproject
    G:\Apps\UE_5.9\Engine\Build\BatchFiles\RunUAT.bat BuildCookRun -project=<full path>\QUINT.uproject -platform=Win64 -clientconfig=Shipping -build -cook -stage -pak -iostore -archive -archivedirectory=<full path>\Packaged

## Layout

- `Source/QUINT/QuintSong`: package, MIDI chart and audio reading
- `Source/QUINT/QuintRun`: timing, holds, streaks and scoring
- `Source/QUINT/QuintMusic`, `QuintLibrary`: playback clock, song library, saved scores and settings
- `Source/QUINT/QuintStage`: the 3D highway, venues, lights and effects
- `Source/QUINT/QuintUI`, `QuintGame`: screens, input and game flow
- `Source/QUINT/QuintWidgets`, `QuintEffects`: moving buttons, numbers, backgrounds, screen changes, celebrations and the small highways
- `Source/QUINT/QuintName`: the name symbols
- `Source/QUINT/QuintLink`: Steam rooms, messages and voice capture, plus a connection between copies on one PC for tests
- `Source/QUINT/QuintParty`: room state, shared rounds, scores, attacks and watching
- `Source/QUINT/QuintVoice`, `QuintOnlineUI`: voice playback and the multiplayer screens
- `SourceArt/Reference`: the supplied images
- `Tools/slice_sprites.py`: cuts the images into `SourceArt/Sprites`
- `Tools/build_meshes.py`: models the stage in Blender into `SourceArt/Meshes`
- `Tools/build_assets.py`: imports both and creates the materials in Unreal

Rebuild the assets with:

    python Tools/slice_sprites.py
    blender -b --factory-startup -P Tools/build_meshes.py
    UnrealEditor-Cmd.exe <full path>\QUINT.uproject -run=pythonscript -script=<full path>\Tools\build_assets.py -AllowCommandletRendering

## Check

- Rules and charts: `UnrealEditor-Cmd.exe <project> -ExecCmds="Automation RunTests Quint; Quit" -nullrhi -QuintParity=<file>`. Create the file with `node Tools/parity.mjs <music folder> <file>`; it holds what the browser game reads from the same packages.
- Every screen: start the game with `-game -windowed -ResX=1600 -ResY=900 -QuintShots`. It clicks and plays through the game, logs each check and saves pictures in `Saved/Shots`. It is silent unless you add `-QuintSound`. `-QuintLevel=0` to `3` picks the difficulty.
- A shared round on one PC: start two or three copies with `-game -windowed -QuintShots -QuintLocal -QuintPlayers=2 -QuintMode=2` and `-QuintRoom=host`, `join` or `watch`. Add `-QuintCrowd` to the host to fill the screen up to eight players. Do not run the `Quint.Rooms` test at the same time, as both use the same local ports. Modes are 0 co-op, 1 versus, 2 battle.
- Steam sign-in and rooms: add `-QuintSteam` to the automation command. It opens and closes a private room on your account.

## Differences from the browser game

- Hard uses four pads instead of five.
- GREAT is new, for hits within 100 ms. It scores the same 70 points as GOOD.
- S+ (98%) and F (below 25%) extend the ranks.
- Not included: rooms shared with the browser game, accounts and online scores, the chart editor, training mode, playlists, and importing separate audio or YouTube links.
