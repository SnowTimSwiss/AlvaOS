# Media (music, audiobooks, videos)

One Hub app, "Media", for one's own files. On like the other Hub apps; the admin turns it off or limits it under Hub.
Big film collections, film metadata and transcoding on the fly stay Jellyfin's job (App Store).

## Folders

Folders named Music/Musik, Audiobooks/Hörbücher/Hörspiele, Videos/Movies/Filme are taken: shared folders with that
name, and such a folder at the top of any folder the person may open. "Where is your music?" (folder button) replaces
them per person.

## Rights

The list is made on every visit from what the person may list (`files-tree`, run as them). Files, covers and
subtitles are opened as the person too, on every request. Tags are remembered by path, size and date in the Hub
cache; a title is only shown to someone whose own list has the file.

## Titles and covers

`hub_media_tags.py` reads ID3, Vorbis comments (FLAC, Ogg, Opus) and MP4 tags itself (no extra package). Files are
untrusted: reads, sizes and steps are bounded, a damaged file just has no tags. One low-priority worker reads them;
the page says how many are left. 200 files per helper call (`files-tags`, run as the person; the admin's is
opened as root and parsed as "nobody"). Without tags, file and folder names are used. Cover: the picture in the file, else
`cover.jpg` / `folder.jpg` beside it.

## Playing

The player bar stays while one moves through the Hub: queue, shuffle and repeat (music), speed, sleep timer, lock-screen buttons (Media Session),
space / arrows / n / p in Media. Books (a folder of files, or one file) and videos go on where the person left them,
on any device (`media_positions.json` in the state folder). Videos a browser cannot play use the same converted copy
as Files. Subtitles: `.srt` or `.vtt` with the video's name beside it (`Film.srt`, `Film.de.vtt`).

## Android app

The page plays; `PlayerService` (foreground service of type mediaPlayback) keeps the app alive with the screen off and
shows previous / play / next in a notification and on the lock screen. Swiping the app away ends it. When the phone
leaves home or comes back, the Hub is at another address: the app asks the page what plays, loads it anew and it goes on
at the same track and second (`PlayerHandover`). A short gap is expected. A stream that breaks off is not skipped: the
player waits and tries again.

To check on a real phone (not done yet): sound goes on for an hour with the screen off, at home and through Link; the
next chapter starts by itself; headset buttons; pulling headphones pauses; battery saver; walking out of the Wi-Fi while listening (screen off).

## Not there yet

Playlists, casting, offline copies on the phone.
