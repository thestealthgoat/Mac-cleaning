# Silt 0.2.3

A safety release. No new features — this version fixes ways Silt could offer to remove the wrong thing, and makes its wording match what it actually does.

## Safer cleanups

- **Your libraries stay whole.** Large Files and Duplicates no longer look inside apps or libraries such as Photos, Final Cut Pro, Logic Pro, iMovie, Lightroom and Aperture, or inside plug-ins and installers. Before, a photo you had imported into Photos and also kept in a folder could show up as a duplicate, and **Keep newest / Keep oldest** could pick the copy inside your Photos library. Silt now also refuses, in its own back end, to move any single file out of an app or library.
- **Scans stay on your Mac's disk.** Large Files and Duplicates no longer wander onto network shares, external drives or disk images that happen to be mounted inside the folder you scan.
- **Duplicates always keeps a copy.** Keep newest / Keep oldest now only select in the sets you can see on screen (the 300 with the most extra space), never every copy in a set. If every copy in a set is selected, the Move to Trash button is turned off until you keep one, and Silt refuses the request even if something slips through.
- **Apps in folders are recognised.** Apps kept inside a folder in Applications (for example DaVinci Resolve or apps from Setapp) are now known to Silt, so their support files no longer show up as leftovers from a deleted app.
- **Protected folders are protected in any spelling.** Silt's list of places it never touches (Keychains, Preferences, iCloud Drive, system folders…) now ignores upper and lower case and also applies through symlinked folders.

## Clearer labels and warnings

- **Mail downloads** and **installer disk images in Downloads** are now labelled **Review** instead of Safe. A disk image or ISO can hold your own files, and a Mail attachment copy can be the only copy left.
- **Thinning Time Machine snapshots** now defaults to **Cancel**, and the warning says plainly that on a laptop these local snapshots may be your only recent backups. All Terminal commands now default to Cancel, since they can't be undone.
- **What "undo" means, honestly.** Silt's cleanups go to the Trash, so you can drag items back until you empty it. Items Silt moves with your administrator password are renamed in the Trash and Finder's **Put Back** doesn't work for them; you can still drag them back by hand. The app, the README and the confirmation dialogs now say this instead of promising you can put anything back. The README also gives the real number of locations Silt checks (47).

## Fixes

- The **Clean** button for the Trash on the Overview now empties the Trash (after asking), the same way the System Data view does. Before, it did nothing.
- If something goes wrong after you press a button, Silt now shows a message saying what failed instead of failing silently.
- If the first scan fails, the Overview shows what went wrong and a **Try Again** button instead of staying on "Analyzing your Mac…".

## Under the hood

- Release builds lock down Electron: the app can't be started as a plain Node.js process, ignores `NODE_OPTIONS` and debugger flags, and checks that its own code hasn't been changed.
- The release pipeline now refuses to publish a build that isn't signed and notarized by Apple, and always verifies the signature.
