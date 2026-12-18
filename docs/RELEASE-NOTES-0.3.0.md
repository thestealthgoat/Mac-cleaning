# Silt 0.3.0

Ask Silt is here: ask Claude about your storage in plain words. This release also includes the 0.2.3 safety fixes, which are listed below.

## Ask Silt

- **Ask about your storage.** Open Ask Silt in the sidebar (⌘8), or press ⌘K over any screen. Both share one conversation. Claude answers from what Silt measured: System Data, large files, apps and what changed.
- **No API key.** Ask Silt runs through your own Claude Code sign-in. Silt never reads or stores your Claude credentials. Usage counts against your own Claude plan.
- **Claude can only suggest.** A suggested cleanup shows as a card with each item, its size and how safe it is to remove. Nothing moves until you press **Move to Trash** and confirm Silt's Trash dialog. Silt checks every suggested item with the same rules as the rest of the app.
- **Works in the Claude desktop app too.** If you only use the Claude desktop app, Silt can add itself there as a connector. Cleanups suggested there show up as cards the next time Silt is open.
- **What leaves your Mac.** Only when you ask: sizes, item names and folder paths (your home folder shown as `~`). Never the contents of your files.

## From 0.2.3: safer cleanups

- **Your libraries stay whole.** Large Files and Duplicates no longer look inside apps or libraries such as Photos, Final Cut Pro, Logic Pro, iMovie, Lightroom and Aperture, or inside plug-ins and installers. Silt also refuses, in its own back end, to move any single file out of an app or library.
- **Scans stay on your Mac's disk.** Large Files and Duplicates no longer wander onto network shares, external drives or disk images mounted inside the folder you scan.
- **Duplicates always keeps a copy.** Keep newest / Keep oldest only select in the sets you can see, never every copy in a set. If every copy is selected, Move to Trash is turned off until you keep one.
- **Apps in folders are recognised.** Apps kept inside a folder in Applications (for example DaVinci Resolve or Setapp apps) are known to Silt, so their support files no longer show up as leftovers.
- **Protected folders are protected in any spelling.** The list of places Silt never touches ignores letter case and applies through symlinked folders.

## From 0.2.3: clearer labels and fixes

- **Mail downloads** and **installer disk images in Downloads** are labelled **Review** instead of Safe.
- **Thinning Time Machine snapshots** and all Terminal commands now default to **Cancel**.
- Silt now says plainly that items moved with your administrator password can't use Finder's **Put Back**; drag them back by hand.
- The Overview's **Clean** button for the Trash now works, errors show a message instead of failing silently, and a failed first scan offers **Try Again**.
- Release builds lock down Electron, and the release pipeline refuses to publish a build that isn't signed and notarized by Apple.
