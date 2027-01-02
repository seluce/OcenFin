# Changelog

Notable changes to OcenFin. Versions are release dates (`YYYY.MM.DD`) and match
`public/appinfo.json` as well as the version shown under Settings → Status.

## Unreleased

### Added

- **A list of chapters in the player.** A film with chapters gets a button for it: names and start times, with the running one
  marked, and OK jumps straight there. Pictures appear if your server creates them, and a colour button can open the list too.
- **"What did they say?" on a colour button.** A new action jumps 15 seconds back and shows subtitles just for that moment;
  after that they are gone again. Your chosen subtitle track and what OcenFin remembers for a series stay as they are.
- **Films in several files play right through.** A film split into parts used to stop after the first one. The next part now follows
  by itself with the same audio and subtitles, and the title page counts all of them, so you pick up where you left off.

### Changed

- **Several chapters at once.** Pressing "next chapter" a few times in a row now only moves the preview and jumps once at the
  end, instead of loading the film anew with every press.
- **Chapter names that say something stay.** A name like "Chapter 5: The Arrival" used to be shortened to "Chapter 5".
- **Very large libraries stay quick.** Scrolling through thousands of titles in one go made every key press slower, down to the
  app hanging. Only the rows near the screen are kept in the page now, so it stays quick however far you scroll.
- **Posters come sooner while you scroll fast.** Holding the arrow key left many blurred placeholders on screen although the TV
  had the pictures already; more of them are fetched at once now if they come quickly.
- **Everything starts on one line.** Headings, buttons and the first card of a row now share the same left edge on every page,
  and the names under "My Media" stand on the left like all others.
- **The clock is readable on bright pictures.** It gets a soft shadow in the corner where the banner or a title's background
  used to swallow it.
- **The colour button you are setting is named.** The dialog for choosing its action now shows the button's colour and name in
  the title.
- **"More keys" can be selected.** The overview at the bottom of the remote settings now takes the selection like the cards on the
  status page, instead of only sliding into view.
- **Profile pictures for the shared profile.** The two people you picked for watching together now show with their pictures, and
  so does the list you pick them from.

### Fixed

- **A filter after a letter starts at the top again.** Jumping to a letter, scrolling back up to the beginning and then choosing
  a filter used to show a list that began in the middle of the alphabet.
- **"New to both" keeps your place.** When the title you were on left the list, the selection could land dozens of titles away.
  It now goes to the next one that is still there.

## 2026.12.31

### Changed

- **A calmer start.** The logo stays where the TV shows it, its ring turns when loading takes longer, and it gives way to the
  finished rows instead of to grey placeholders that vanish again a moment later.
- **The start says what it waits for.** When the server does not answer, because it is still waking up for example, a line
  under the logo says so after a few seconds.
- **The first start finds your server by itself.** The search used to try a handful of usual addresses and said nothing when
  none answered; it now goes through the TV's whole home network, shows each server as it answers, and tells you when there is
  none.
- **The sign-in pages explain more.** A profile without a password is told to leave the field empty, and a server older than
  Jellyfin 12 is named as such, because some things will not work with it.
- **A warning before an unprotected password.** If your server is reached over the internet without HTTPS, the sign-in page now
  says that your password can be read along the way; until now only a small "HTTP" in the server list hinted at it.
- **The log keeps your server and your names to itself.** Server addresses and profile names no longer appear in the
  diagnostic log you attach to a bug report; the titles you played still do.
- **One loading ring everywhere.** It looks like the ring in the logo now, and on pages it only appears when there really is a
  wait, instead of flashing up each time a title opens.
- **Small text is larger.** The lines under the cards, the descriptions in the settings and the track lists in the player are
  easier to read from the sofa, and a few pale texts are brighter.
- **Subtitles that take a while say so.** The first time, the server has to take them out of the video file, which can take
  minutes with a big file; the player now tells you that it is still at it, and also when it did not work.
- **The next episode's subtitles are ready sooner.** The app asks for them a few minutes before the episode ends, so the
  server can prepare them in time.
- **Tinos is as large as the other subtitle fonts.** Its small letters are lower, so at the same size setting it looked a step
  smaller; if you had set a larger size for it, you may want to go back a step.

### Fixed

- **A mistyped server address is easier to correct.** The message comes sooner, and Back puts you on the address you typed
  instead of on "Cancel"; an address copied from the browser, with `/web` at its end, works too, and so does one typed with
  `http://` but without the port.
- **A film the server refuses no longer plays.** Outside a child's allowed hours, for example, the app went around the refusal
  and started the film anyway; now it says why it does not start.
- **Signing in names the real reason.** A profile that is disabled or outside its allowed hours was told that its password was
  wrong.
- **Switching tracks is more reliable.** A damaged ASS track could take the next one down with it, a subtitle that failed while
  you were in another app was missing without a word, and after a change of the audio track the remote could do nothing until
  the server had answered.
- **A video of unknown length shows a proper time.** With a recording that is still being written, for example, the player
  could show "Infinity" instead of the length; it now takes the one from the server.
- **Going on after a pause no longer makes the server start over.** With a film the server converts, if only its sound, it
  threw away its work after a minute of pause; the app now lets it know that you are still there, for up to an hour.
- **The home screen's banner rests behind another app.** It went on turning and loading pictures that nobody saw.
- **The subtitle list no longer loads every track you pass.** Only the one you stop at is fetched ahead; with many tracks,
  the app could load a lot beside the running film, or stop telling the server for a while where you are.
- **Loading rings turn with "Reduce animations" too.** They stood still, so a slow server looked like an app that hangs.
- **Bold ASS subtitles are bold.** When a video brings no fonts of its own, bold lines were hard to tell from normal ones;
  they now get real bold letters.
- **The first subtitle line no longer changes its font.** With Arimo, Noto Sans or Tinos chosen for text subtitles, it showed
  in another font for a moment and then jumped.

### Internal

- **A smaller app.** The package went from 2.7 to 2.0 MB: font styles the app never shows, and parts of the picture
  subtitle decoder and of the player for converted streams that no TV or browser OcenFin runs on ever used, are left out.
- **The license texts come with the app.** The README only named the licenses of the libraries and fonts; their full texts are
  now in the package as well.
- **Updated libraries.** JASSUB 2.5.42, the engine for styled subtitles (ASS), draws with a little less work and handles damaged
  subtitle files more safely; Svelte 5.64.0, the framework the app is built with, brings small bug fixes. Nothing changes on
  screen.
- **The diagnostic log times the start's pictures.** It shows whether the TV still had them from the last time or had to fetch
  them from the server again.
- **The diagnostic log no longer fills up in the library.** At the end of a library, every scroll wrote the same line again;
  now it is there once.

## 2026.12.27

### Changed

- **Big libraries stay quick.** Coming back from a title far down in a library, or opening a library again that you had
  scrolled a long way, is now almost as quick as near the top.
- **The search keeps its titles while you type.** With every letter the results used to give way to a loading circle; now
  they stay until the new ones are there.
- **Back shows the page as you left it.** Going back to your favourites, a person, a playlist or a collection, or to the
  title page before, no longer loads it again: it is there at once, and what changed meanwhile follows by itself.
- **Titles open and start sooner.** While you rest on a card its title page is already being fetched, and on the title page
  so is the start of playback; both used to wait until you pressed OK.
- **The title page no longer jumps.** On series and episodes the cast appeared first and was then pushed down by the episode
  list; now everything below the episodes waits for them.
- **Holding OK counts as one press.** Hearts, switches, sorting and every other button react once, however long the key
  is held; only what should run on does: volume, subtitle size, the ten-second jumps, moving a playlist entry.
- **Removing a server asks first.** The ✕ beside a saved server used to delete it at one press, with the sign-ins and
  settings of all its profiles.
- **The search remembers words, not letters.** A word typed slowly filled the search history with every step on the way;
  now it is one entry, and "No results" waits until the search is really done.

### Fixed

- **Switching libraries quickly.** Opening a library again while another one was still loading could leave you with only
  grey placeholders; its titles now appear.
- **A library opens at its top.** After scrolling far down in one library, the next one opened a little too low, with its
  heading cut off.
- **The title page after playback.** Coming back from the player it often still showed how things stood before: no tick on
  a film just watched to its end, "Play" instead of "Resume" on one stopped halfway. It now shows where you stopped.
- **Ticks and hearts show everywhere.** Marking a title as watched or as a favourite, or watching it, used to change only
  the card you came from; now the home screen, the library, the search and your lists all follow, a series' count included.
- **Watching together: episodes that play on.** When the next episode started by itself, the one just finished was not
  marked as watched for the other members; now it is.
- **Titles go on where you left off.** "Play" right after leaving the player, "previous" in "Play all" or Shuffle, or a
  film watched further on the phone could start at an older place and save that one on the server; leaving while it
  still loads no longer touches your place at all.
- **The tracks you pick are the ones that play.** A second track of the same language, a subtitle without a language or
  a choice made while the film was still loading could be replaced by another one, and so could your pick in the next
  episode.
- **Your languages count everywhere.** Films started without their title page, and next episodes whose file had its
  tracks in another order, could play in the wrong language.
- **Videos the TV cannot decode get a second chance.** If the TV refuses the original picture, the server now converts
  it instead of the app stopping with an error.
- **A short connection break no longer changes how a film plays.** The film goes on as the original file instead of
  being converted until you leave the player, and if it does stop, "Retry" can always be reached.
- **The player's prompts keep out of the way.** The next-episode card, its countdown and the skip button wait while a
  list is open, "Cancel" holds until the end, and rewinding stops the countdown; a click beside an open list closes it.
- **OK pauses when it should.** In the first seconds of a title and after a jump back into an intro it did nothing or
  pressed a hidden button.
- **The seek preview stays small and on the screen.** On servers with larger preview pictures it covered the film.
- **Hebrew and Arabic subtitles end where they should.** Question marks and full stops now stand at the correct end of
  the line.
- **Watch together stays together.** Everyone starts at the same moment where the group is, nobody's own resume point
  moves the others, and the group no longer waits for ever after a jump or for a TV that has left the film, nor pauses
  while you add the film to a list.
- **Back in the group after a dropped connection.** The TV joins its SyncPlay group again by itself and catches up.
- **"Play on this device" does what the phone says.** The position and version you sent are used, also for a film that
  is already playing, and nothing starts in another profile or under an open menu.
- **Something is always selected.** After a slow answer, an emptied list or a dialog closed or opened at the wrong
  moment, nothing was selected and the next key opened the menu.
- **Back lands where you were.** Also when "Continue watching" has changed its order, when a playlist holds a title
  twice, after "Play all" and when the page takes long to load.
- **"Server not reachable" holds the remote.** The arrows and OK now work in the message instead of in what lies beneath
  it, and afterwards you go on where you were.
- **Calmer with the Magic Remote.** A slight movement while pressing OK no longer swallows the click, a click on empty
  ground no longer loses your place, the on-screen keyboard stays open on the way to its keys, and waking the
  screensaver no longer opens the card underneath.
- **Marks hold on a slow server.** Hearts and ticks no longer disappear again for a moment or come back after you took
  them off, and one the server refuses goes back to what it was.
- **No leftover progress bars.** Resetting the progress or taking back "watched" left the blue bar on the card.
- **The home screen recovers by itself.** Rows the server could not deliver, or a whole page that came up before the
  network, are asked for again instead of staying away until a restart.
- **Rows on the home screen are complete again.** Continue watching lists rewatched titles, Recently watched no longer
  shrinks when many series are in Next Up, and a finished episode no longer stays there.
- **Libraries keep up.** New playlists and collections, titles marked elsewhere and changes made during a long break
  show up the next time you open a library.
- **Random order shows everything.** A library sorted by Random ended before all of its titles had been shown.
- **Jumping to a letter.** Moving up from there no longer pushes the selected title off the screen, Z also works in Z to
  A order, and a letter that cannot be loaded says so.
- **Filtered libraries leave nothing out.** Marking a title while more were loading could skip one, and resetting the
  filters on a slow server could hide some until a restart.
- **Title pages on a slow server.** They offer Retry when they cannot load, a season always shows its own episodes, and
  Play never starts the series from the beginning only because the server did not answer.
- **Extras and downloaded subtitles.** Back from an extra lands on it again, and after downloading a subtitle the
  selection stays on the title page.
- **ASS subtitles with old Chinese or Korean fonts.** Some older fonts that come inside a video file were not used
  properly, and the text looked wrong; now it is shown as intended.
- **Blu-ray and DVD subtitles.** Long tracks load in one go instead of in many small pieces, Blu-ray lines already show
  while the rest is still loading, and a DVD line no longer stays on the screen when you shift the subtitles to a moment
  without one.
- **Trailers in the app's own window.** The screensaver stays away while one plays, and one that cannot be played says
  so instead of showing a black screen.
- **The screensaver's clock fits on the screen.** With the 12-hour format it could be cut off at the edge.
- **Editing playlists is reliable.** Quick changes are sent one after another, and when the server refuses one, the list
  goes back to what the server really has.
- **One watchlist, not several.** Quick bookmarks on a new profile, or a server that did not answer at the start, could
  create a second one.
- **The sign-in survives when the TV is on before the server.** It is used as soon as the server answers, also after a
  child's access times, instead of asking for the password.
- **Signing in on a slow server.** You can see that it is running, Back really goes back, and "Try Again" works for a
  typed address too.
- **Nothing carries over between profiles.** Language, marks, lists and a film just requested stay with the profile they
  belong to, and removing an old server no longer deletes the settings of a profile you use through another one.
- **The parental PIN is tighter.** A child can no longer set a new one with "Forgot the PIN?", a child's opened settings
  lock themselves again, age limits changed on the server count without a restart, and after the PIN you are back where
  you were.
- **Settings dialogs stay where they are.** A late answer from the server no longer closes the dialog you opened
  meanwhile, and Back closes only the dialog.
- **Numbers and words follow your language.** Ratings, percentages, bitrates and track languages are written as your
  language writes them, and many small wordings were tidied up.
- **The clock at midnight and noon.** On webOS 25 it could show 24 instead of 00, or 00 instead of 12 with the 12-hour
  clock.

### Internal

- **Updated libraries.** JASSUB 2.5.39, the engine for styled subtitles (ASS), is a good deal smaller, and with it the
  app; libbitsub 2.0.2, the one for Blu-ray and DVD subtitles, draws them with less work and memory; Vite 8.4.6 and its
  Svelte plugin bring bug fixes to the build.

## 2026.12.21

### Added

- **Episode list in the player.** A new button beside the heart, or a colour button if you set one, shows the series'
  seasons and episodes during an episode; choose one and it plays, while the episode on screen keeps running until then.
- **The plot when you pause.** After a few seconds of pause the picture dims a little and the episode's or film's plot
  appears under its title, until playback goes on.
- **"New" in Next Up.** An episode that reached your library in the last seven days and is not started yet says so on
  its card.
- **Directors on the title page.** Up to three directors now stand at the front of the cast row, so their other work is
  one press away.
- **DTS and TrueHD for TVs that play them anyway.** Since 2026.12.16 a TV that says it cannot play DTS gets the sound
  converted, and TrueHD is converted on every TV; two switches under Settings → Playback → Audio send them as they are,
  for example to a modified TV whose added decoders the app cannot see.
- **Hold OK on the title page.** The episodes, seasons and "More like this" on a title page now open the same menu as
  everywhere else, so an episode can be marked as watched or played without opening it first.
- **Audio Guidance.** The app now tells the TV that it supports Audio Guidance, so with it switched on the TV can read
  out what is selected; the player's play button and time bar, the password field and every dialog now carry a name.

### Changed

- **Continue Watching and Next Up play straight away.** OK on one of their cards now starts playback; holding OK opens
  the menu with the details. This is on for every profile and can be switched off under Settings → Content → Home screen.
- **Search shows the best match first.** The row whose title matches what you typed most closely now comes first, for
  example a person whose name you typed before films that only contain it.
- **A series page shows its episodes.** The seasons are now buttons above the episodes, and the page opens on the
  season with the next episode, so a few presses take you to it; hold OK on a season for its own page.
- **The player's info names things like the title page.** Codecs read the same in both places ("H.264"), and bitrates
  are written in your language's digits; a version under a gigabyte shows its size in megabytes.

### Fixed

- **Accent colour names after a language change.** The names shown on the colour choices under Settings → Appearance
  now switch to the new language at once, not only after Settings is opened again.
- **Play right after leaving the player.** Pressing Play on the title page a moment after leaving the player now starts
  afresh; before, the film came back in a player that no longer answered the remote.
- **Holding OK in the player.** Holding OK pauses or resumes once, instead of switching back and forth for as long as the
  key is held.
- **Holding OK on something that opens.** Holding OK on a library, on "Surprise me" or on your profile picture now
  stops at what opened; before, the held key carried on and opened a card's menu, started the film or switched profiles.
- **Back after "Surprise me".** Holding OK on "Surprise me" in a library, or opening a title while it was still
  choosing, could leave a title page that Back no longer left; it now opens one title, and only while the library is shown.
- **When the TV corrects its clock.** A clock set back, as a TV does when it takes its time from the network or the
  broadcast, no longer keeps the parental PIN from asking after a pause, holds back the fresh home screen after an hour
  away, delays SyncPlay commands, or stops a lifted row under Settings → Navigation from being put down.
- **When there is no room to save.** If the TV's storage for the app is full, a changed setting stays for as long as the
  app runs and everything goes on, instead of stopping half-way through a sign-in or a change in Settings.
- **An empty audio list in the player.** For a file whose audio track the server does not know yet, the player's audio
  list now takes the selection, so the remote stays inside it and Back closes it.

### Internal

- **Updated libraries.** Svelte 5.63.0 brings bug fixes; the app now writes its screens in Svelte's newer spellings,
  and nothing changes on screen.
- **Leaving a page while it updates.** A person's page, a collection or the favourites left before their update came
  in now stop there; before, they went on working in the background, and the person page sent one more request.

## 2026.12.16

### Added

- **Sound codecs under Settings → Status.** A second row says whether the TV decodes AC3, E-AC3 and DTS, which helps
  when a film plays with a picture but no sound.

### Changed

- **Picture kept when only the sound is converted.** When the TV cannot play a film's sound, the server now converts
  just the sound and passes an HEVC picture on as it is, HDR and Dolby Vision included, instead of recalculating it.
- **Settings from mid-November and earlier are no longer converted.** If the interface size, the subtitle size, the
  seek step or a library's age filter was last set back then, it returns to its default and needs setting once more.

### Fixed

- **Sound for DTS films on newer LG TVs.** OcenFin now asks the TV whether it plays DTS, so on TVs without it, such as
  the 2025 models, the server converts the sound instead of sending a track the TV plays silently.
- **Sound for Dolby TrueHD and Apple Lossless (ALAC) tracks.** The TV plays them without sound, so the server now
  converts them.
- **Server version on the status page.** It now shows after the automatic sign-in at start too, not only after choosing
  a profile.

### Internal

- **Updated libraries.** Svelte 5.61.1 and Vite 8.4.4 bring bug fixes, among them one that could leave a list on screen
  stale after an item was removed; nothing changes on screen.

## 2026.12.11

### Changed

- **Back to the home screen at once.** The home screen now stays ready in the background while another page is open, so
  Back returns to it immediately, at the same spot, with the banner still on the title it was showing.
- **Lighter arrows, dots and seek bar.** The arrows on the title page's version, audio and subtitle choices, the plus on
  the sign-in page and the dots under the home banner now move without extra work for the TV, and the seek bar's handle
  lights up at once like every other button.
- **Quieter skip button.** "Skip intro" and "Skip recap" are now a dark button that steps aside after eight seconds and
  comes back with the controls, instead of a bright white block that stood through the whole intro.
- **Calmer prompts over the film.** "Play now" on the next-episode card and "Keep watching" on the still-watching
  question now use the accent colour of the app's dialogs instead of glowing white, which stood out on dark scenes and
  in HDR.

### Fixed

- **Selection after marking a title on its page.** When a title marked as watched on its page leaves its home screen
  row, Back now lands on the title next to it instead of jumping to the banner at the top.

### Internal

- **Updated libraries.** hls.js 1.7.5 and Vite 8.4.2 bring bug fixes; nothing changes on screen.

## 2026.12.07

### Added

- **Jump back when resuming.** A started film or episode now begins 10 seconds before the point where you stopped; a new
  switch in the playback settings turns this off.
- **Collections in the search.** Searching for a film series now finds its collection as well as the films.
- **Rewatched shows in Next Up.** A new switch in the home screen settings makes Next Up carry on with a show you have
  finished and are watching again.
- **Watched together, marked for both.** What you finish watching on a shared profile is now also marked as watched in
  the two linked profiles; a new switch under Watch Together turns this off.
- **Channel buttons page through grids.** In the library, favourites, collections and on person pages, CH ▲▼ now jump a
  screen at a time and take the selection along.
- **Playback buttons.** Remotes and keyboards with ▶, ❚❚, ■, ◀◀ and ▶▶ now control the player, and ▶ on a title starts it.
- **Next track on a colour button.** Two new colour button actions switch straight to the next audio or subtitle track and
  briefly show which one is now on.
- **Key overview.** Settings → Remote now lists what the other buttons do: holding OK, holding ◀▶, the channel buttons
  and the playback buttons.
- **Settings remember where you were.** Opening the settings again returns to the category you last had open.
- **Turn the watchlist into a playlist.** Editing the watchlist now offers to keep its titles as a playlist of their own
  and start afresh, or to clear it.
- **More ways to filter.** The library can now be filtered by decade, films by picture quality (4K, HD or SD) and
  series by whether they are still running or have ended.

### Changed

- **Smoother side menu.** Opening and closing the menu now costs the TV far less work, and moving through its entries no
  longer stutters.
- **Instant highlight.** Buttons and list entries in the settings, the player and the dialogs now light up at once when you
  move to them instead of fading in, which keeps every press light.
- **Gentle motion.** Menus and dialogs now open with a slight zoom, hearts, ticks and bookmarks pop briefly when set,
  rows that load later fade in, and the player's controls slide in from the edges.
- **Calmer title details.** The line with year, length and rating under a title now uses one weight and one colour
  with even separators, and the player's times use the app's own font instead of a typewriter one.
- **Darker, neutral background.** The app's grey is now a little darker and without the blue tint, so posters and the
  accent colour stand out more; the start screen matches it.
- **Audio and subtitles as chips.** On a title's page, the version, audio and subtitle choice is now a slim row of chips
  under the buttons instead of a boxed form; the lists open as before.
- **Side menu without its own column.** Pictures and backgrounds now run through to the left edge under the menu's icons,
  and a short accent line marks the current entry instead of a blue square.
- **Settings in the side menu's style.** The category list no longer sits in a column of its own; the open category is
  marked by the same accent line as the side menu.
- **Profile picker and sign-in.** Profile pictures are now round, as in the side menu, and the password, Quick Connect
  and server pages stand on the background instead of in boxes, with the profile's picture above the password.
- **Filter menu like the settings.** The kinds of filter stand on the left with what is chosen under each, and the right
  side shows only the options of the one you are on, so genres are no longer at the end of a long list.
- **Filters at a glance.** Every filter you set shows as a chip next to the sort buttons, where OK takes it out again
  without opening the menu.
- **Dialogs in one style.** Dialogs no longer have a close button or a frame; Back closes them, and so does a click
  beside them, and windows that only show something can be scrolled with ▲▼ straight away.
- **Clearer media info.** Playback, file, picture, sound and subtitles each sit on a card of their own, and a bar under
  the title shows where you are, with ◀▶ jumping from one to the next.
- **Profile picture saved in its window.** The window for choosing a profile picture now has its own Save button, so the
  settings row keeps only Customize.
- **Calmer "Server not reachable".** The red strip across the top is now a normal window, which also says that OcenFin
  keeps trying by itself.
- **Playback errors in a window.** When a title cannot be played, the message and its buttons now appear in a window
  like the other questions in the player.
- **Readable status page.** Under Settings → Status, the TV, app and component details are no longer folded away in
  small capitals but listed like the other settings.
- **Empty and failed pages in one style.** A page with nothing to show, or one that could not be loaded, now looks the
  same everywhere: an icon, one line and, where it helps, a Retry button.

### Fixed

- **Playback info over the title.** The playback info panel in the player now sits below the title instead of covering it.
- **Selection when a row empties.** Marking the only title of a home screen row as watched now moves the selection to the
  next row instead of up to the banner.
- **Buttons dead in the end credits.** After dismissing the next episode or film, OK and the up and down keys did
  nothing until the end.
- **Joining a SyncPlay group.** Joining a group that was already playing now opens its film or episode.
- **Shared profile in the library.** "New for us" stopped after the first few titles; it now shows all of them.
- **Text subtitles.** Characters such as "&" were shown as code, and a long caption hid the dialogue spoken under it.
- **Play on this device.** A title sent from another Jellyfin app now starts where that app says, and adding to the queue
  no longer interrupts what is playing.
- **Watched marks.** Marking a series, season or episode as watched on its page now updates the episodes below and the
  Play button at once.
- **Shared profile.** Titles you watched together on the shared profile itself now count as seen, so New for us and
  For you both leave them out.
- **Home screen up to date.** A film you have just finished appears in Recently Watched at once, and after an hour or
  more in the background the home screen loads afresh.
- **Channel buttons outside the player.** They scrolled the screen away from the selection, and the next arrow press
  jumped back.
- **Two settings descriptions.** The channel buttons and automatic intro skipping now say what they really do.
- **Renaming the watchlist.** A renamed watchlist went on collecting new titles until the app was restarted, and a
  playlist could be given the watchlist's own name.
- **Many profiles cut off.** With many profiles, or with "Add New Server" open, the top of the sign-in screen could no
  longer be reached; the page now scrolls instead.

### Internal

- **Updated Svelte.** Version 5.60.2 brings bug fixes; nothing changes on screen.

## 2026.12.03

### Added

- **Subtitle brightness in HDR.** A new subtitle setting dims every kind of subtitle while an HDR film plays, where the
  TV otherwise shows white subtitles far brighter than the film around them.

### Changed

- **Other audio tracks stay as they are.** Picking an audio track other than the file's default no longer makes the
  server convert the film; the TV switches the track itself, so 4K, HDR and Dolby Atmos are kept.
- **Surround sound when the server converts.** When a film has to be converted, for example for burned-in subtitles,
  the TV now gets Dolby Digital 5.1 instead of stereo, and Dolby Digital and Dolby Digital+ are passed on unchanged.
- **Quicker switch to the next episode.** With an audio track other than the default, or burned-in subtitles, the
  next episode no longer waits for a second request to the server when it starts.
- **Playback info shows what arrives.** While a film is converted, the player's playback info now shows what the file
  has and what the TV gets, for example Dolby TrueHD 7.1 → Dolby Digital 5.1.
- **Theme music makes way for trailers.** The theme music on a title's page now pauses while a trailer plays, while
  another app is in front and while the profile is locked, and fades back in afterwards.
- **Lighter theme-music lookup.** A title's page with theme music on no longer makes the server also search for theme
  videos, which OcenFin never plays.
- **Watch together loads far less.** "For you both" and the library's "New for us" filter now let the server pick out
  what each of you has watched, instead of loading every film and series of both profiles onto the TV.
- **"Add to collection" opens at once.** The server now says which collections already hold the title, so the list no
  longer waits until every collection has been read in full.
- **No pile-up on a slow server.** Quick Connect, the SyncPlay group list and the player's progress reports now wait
  for the server's last answer before they ask again.
- **"Play all" on a playlist loads less.** Started from a playlist's menu, it now asks for one picture per title, as
  the playlist's own page already does.
- **Less work in the background.** During a film the player no longer keeps its hidden time and progress bar up to
  date, and the home-screen banner stops changing and loading pictures while the screen saver is on.
- **Posters sooner after fast scrolling.** In a library the posters on screen now load first, starting with the
  focused row, and the ones scrolled past are skipped, so after holding ▼ the screen fills almost at once.
- **Smoother fast scrolling in libraries.** The library now loads further ahead and more titles at a time, so holding ▼
  runs into titles that are still loading far less often.
- **Quicker start.** When OcenFin signs in by itself, it no longer loads the sign-in screens in the background, so the
  home screen is ready a little sooner.
- **Fewer requests at start.** Home-screen rows you have switched off are no longer asked for, and the single
  "Because you watched" row of the default setting asks the server once instead of twice.
- **Banner and rows first.** On the very first start the home rows and the banner's picture now load before the
  pictures further ahead, and a switched-off banner no longer loads pictures in the background.
- **Quicker placeholders.** The blurred preview shown until a picture arrives is worked out several times faster, which
  leaves the TV more room at start and while scrolling.
- **No sign-in key in picture addresses.** The screensaver and the profile-picture choice no longer add your sign-in
  key to the addresses of pictures, so it no longer ends up in the server's logs.
- **Subtitle preview at once.** The very first preview in the subtitle settings now shows the change right away, not
  only from the second one on; its background picture is also smaller.
- **Profile pictures ready when switching.** Opening the profile menu, or Profile & Account in the settings, already
  loads the profile selection and its pictures, so they are there the moment it appears.
- **Pictures ready before you scroll to them.** On the home screen, title pages, favourites, person pages, collections
  and in the search, the pictures one screen ahead now load in advance, so a row no longer appears blurred first.
- **Title pages open with their pictures.** The poster from the card you opened, or the backdrop from the banner, is
  reused on the title page instead of being loaded again, so it is there the moment the page opens.
- **Seek previews without empty frames.** The preview pictures for seeking load ahead, so the first press of ◄ or ► and
  a held button show a picture straight away; the next episode's picture is ready before its card appears.

### Internal

- **Updated libraries.** Svelte 5.60.0, Vite 8.4.1 and the picture-subtitle library libbitsub 1.13.3 bring bug fixes,
  among them one that no longer keeps a closed dialog in memory; nothing changes on screen.

## 2026.11.29

### Added

- **Parental PIN.** A child's profile needs a four-digit PIN to open a profile with a higher age limit or its own
  settings; set it, and up to which age limit a profile counts as a child's, under Profile & Account.
- **The PIN after switching on.** When the TV was off or unused for ten minutes, a grown-up profile asks for the PIN
  before it shows anything, so a child cannot land in it; nothing sent from a phone plays behind it.
- **More about a person.** The person page shows the photo, birthday, age, place of birth and, where known, the day of
  death, plus the biography; a long one opens in full with OK.
- **Share a person.** Like a title, a person can be shared as a QR code that opens their IMDb or TMDb page on a phone.
- **Guest roles lead to the episode.** A guest appearance in one episode opens that episode; with several, a short list
  shows them, with a way to the series.
- **Sort a person's titles and your favourites.** By year, rating or name, like a library; pressing the active one
  again reverses it.
- **Only what you have not seen.** "Unplayed" hides what you have already watched on a person page, in your favourites,
  a collection, a playlist or your watchlist; "Play all" and "Shuffle" then play what is left.
- **How many titles.** A person page, the favourites, collections and playlists show the number of titles beside each
  heading.
- **The card menu in the search.** Holding OK on a search result opens the same menu as everywhere else, to mark it
  watched, make it a favourite or add it to a list.
- **"Go to the show" in the card menu.** An episode's or a season's menu, in Continue watching for example, opens its
  series' page directly; Back returns to the card.
- **Clear out what you have watched.** In a playlist's or your watchlist's edit mode, one button removes every title
  you have already seen, after asking.
- **A heart for collections.** A collection's page marks it as a favourite, like a person's page does.

### Changed

- **Back to a person, a collection or your favourites at once.** Coming back from a title, the person page,
  collection, playlist or favourites is there straight away, with what you changed meanwhile, and updates itself in the
  background, also when you went on from one person or collection to the next.
- **Big pages open faster.** A person with hundreds of titles, a large collection or playlist, or a long list of
  favourites shows the first titles straight away and builds the rest right after.
- **Favourite seasons and episodes by series.** They stand together with their series and in order, instead of every
  series' first season side by side.
- **Names for buttons without text.** The person page's heart and Share, the playlist editing buttons, the accent
  colours, the menu's icon buttons, the password eye, the search's clear button and a few more now say what they do
  when selected, like the icon buttons on a title's page.
- **Collections and playlists like the other pages.** Their headings are now the size of the person page's.
- **A screen that fails shows a message.** Instead of a half-built page it offers Retry and Back, and the error is
  written to the log.
- **Screen saver settings in profiles with an age limit.** The screen saver belongs to each profile now, so these
  profiles can choose their own again.
- **Server and sign-out together.** Under Profile & Account the connected server comes last, with Switch User and Log
  Out beside it instead of two large tiles.
- **Lighter episode lists.** Starting an episode, a season or "Play all" no longer fetches the details of every
  background picture of the series for each episode; with long series that took up memory for nothing.
- **No new search for a space.** Typing a space between two words no longer starts the same search again while you
  look for the next letter.
- **"Play all" starts sooner.** With several series in a playlist, a collection or your watchlist, their episodes are
  now fetched a few at a time instead of one after another.
- **Shuffle shows it is working.** In a collection and on a series' page the button spins while it picks an episode,
  like "Play all" does.
- **Library counts without brackets.** The number beside a library's name is written like the counts on the other
  pages, and it no longer shows the previous library's number while the next one loads.

### Fixed

- **A server that stops answering no longer leaves the app waiting.** After 30 seconds a page shows its message, the
  player offers Retry, and if the server is gone the reconnect banner comes up and closes once it is back.
- **No false "Server not reachable".** A request the app cancels itself no longer brings up the banner.
- **Track names without stray dashes.** A track titled like "English-Signs" showed as "-Signs"; the dash now goes
  with the word that is left out.
- **Episode numbers in the player add up.** With an episode missing from a season, the player could show "Episode 4
  of 3"; it now counts to the season's highest episode number.
- **Guest roles behind a long series.** For someone in the main cast of a long-running series, the person page could
  miss older guest roles in other series; it now looks further back.
- **Long filmographies complete.** The person page stopped after 100 films and series; it now shows up to 500, enough
  for a film composer in a big library.
- **Guest roles show what you watched.** A series someone only guest-starred in has the tick once you have seen their
  episodes, and a single started one shows how far you got; its menu then marks that episode, not the whole series.
- **The right message on an empty or failed page.** A person with nothing in the library, an empty collection or
  playlist no longer says "No items found in this library", and a page that could not load offers Retry.
- **No progress bar on a watched title.** A started title marked watched in its menu or on its page lost its bar only
  after the page was loaded again.
- **Removing a favourite keeps your place.** A title taken out of the favourites, in its menu or on its page, leaves the
  focus on the one beside it, also when it was the last of its section, instead of sending you back to the top.
- **Favourites that fail to load say so.** When the titles could not be loaded, the page showed only the people or "No
  favorites yet"; it now offers Retry.
- **Taken off the watchlist at once.** A title removed from the watchlist in its menu or on its page is gone from the
  watchlist straight away, and the focus goes to the one beside it, also when it was the last of its section.
- **A failed search says so.** When a search could not be done, the titles of the previous term stayed under the new
  one; it now says the search failed and offers Retry.
- **Episodes no longer crowd out films in the search.** A term that matched many episodes could leave the films and
  series out of the results; they are now looked up on their own.
- **Guest stars in the search.** Someone who is in your library only as a guest in a series was left out of the people
  found; they now show up.
- **People come back after a server error.** If the server failed while the search checked a person, they stayed out
  of the results until the search was opened again; the next search now checks again.
- **A library that fails to load says so.** It said the library was empty and could bring up "Server not reachable"
  while the server was fine; it now offers Retry.
- **The home screen says when rows are missing.** If some rows could not be loaded, it now says so above the rest and
  offers Retry, instead of leaving them out without a word.
- **Marked watched in a filtered library.** In a library that shows only unwatched titles, marking one watched in its
  menu now moves the focus to the next title instead of the first.
- **"Play all" and Shuffle say when they fail.** If a series' episodes could not be loaded, it was left out without a
  word or nothing happened at all; now nothing starts and a short message says so.
- **Long playlists complete.** A playlist stopped after 300 entries and a collection after 100; both now go up to
  1000.
- **Play from the card menu keeps your place.** Playing a series or a playlist from its menu leaves the menu open until
  playback starts, says so in the menu when nothing can play, and Back meanwhile returns to the card.
- **Play on a series page says when it fails.** If the next episode could not be found, Play did nothing; it now shows
  that it is working and says so beside the buttons, like Shuffle.
- **Removed from the watchlist stays removed.** A title taken off the watchlist, with its bookmark or in the
  watchlist's edit mode, could come back as bookmarked a moment later and flash up in the home screen's watchlist row.

## 2026.11.22

### Added

- **Genres and director on the title page.** A quiet line above the plot names them, as the library's info preview
  already did for the genres.
- **The whole plot on the title page.** Where the description is cut short, you can select it and OK shows all of it,
  split into paragraphs so a long one reads easily.
- **Episode pages say which episode they are.** Season and episode number and the air date stand next to the runtime.
- **Series pages with their years and seasons.** They show "2013 – today" or "2013 – 2016" and the number of seasons,
  as the cards already did, instead of an episode's running time.
- **Time left on a started title.** Its page says how many minutes remain, next to the time it would end.
- **The home banner with the title page's details.** Its line now shows a series' years and seasons, a film's running
  time, the age rating, both ratings and the genres, just as the title page and the library's info preview do.
- **How a title will play, before you press Play.** Media info says whether the chosen version, audio and subtitle play
  directly or get converted, and why; the audio and subtitle lists mark the tracks that would convert or burn in.

### Changed

- **Quicker steps from title to title, most of all in large libraries.** Each move takes the TV less work on every
  screen, and a library answers a thousand titles down as quickly as at its top, where it used to slow with every page.
- **Quicker start.** Of the twenty languages on board, the app now prepares only the one it shows.
- **Home banner together with the first rows.** It no longer waits for the watch history before it looks for titles,
  so its placeholder is gone at the same moment as the rest.
- **A slightly taller home banner.** The picture behind the featured title gets a little more room.
- **Episode details in the player stay readable.** Series, season and "Episode 2 of 8" at the top now stand out
  over bright scenes too, as do the times at the bottom, thanks to a stronger, even shade behind the controls.
- **Media info in more detail.** It names the Dolby Vision profile, bit depth, exact frame rate, the audio's sample
  rate and the file, and writes sizes and tracks the way the rest of the app does.
- **Title pages complete sooner.** Seasons, episodes and suggestions now load together with the title instead of
  after it. The start, the settings and the way back onto a card also get focus as soon as there is something to focus.
- **Search results without the wait for people.** Titles show as soon as they are found, and matching people
  follow below them.
- **Info preview waits for your first move.** A freshly opened library no longer shows the box on its first title by
  itself, so a single Back leaves it again.
- **Versions you can tell apart.** A title with several versions lists each with its name and picture format, and two
  that would still read the same with their size.
- **Audio and subtitle lists start with your languages.** On the title page and in the player alike; on the title page
  they now open over the page instead of pushing it down.
- **Readable audio and subtitle names.** Each track shows its language in the app's language, forced or SDH and its
  format, instead of the file's jumble of codec words and repeated languages.
- **Episode numbers written one way.** Cards, search, playlists and the player's next-episode notice all read S1:E2,
  and a double episode shows both its numbers everywhere.
- **A series' years on every card.** Search, collections, favourites and person pages show "2013 – today" like the
  library, instead of the first year only.
- **Watched ticks in search and favourites.** Search results and favourite episodes now show the tick and the progress
  bar like every other card.
- **One size for every switch in the settings.** Content and Navigation had smaller rows than the other categories;
  now every switch looks like the rest, with a line between each two.
- **Age rating filter for every rating system.** It offers the ratings your titles actually carry: every spelling of
  an age as one number, and letter ratings such as PG-13 or TV-MA in a row of their own.
- **Every dialog darkens the screen the same way.** They used four shades and the exit question a blur; now all use
  one, and the card menu and the small pickers in the settings fade in like the other dialogs.

### Fixed

- **No half-watched titles in the home banner.** When the server answered in a certain order, a title from Continue
  watching could turn up in the banner as well.
- **Title pages with one actor in several roles open again.** Such a page, common with anime, kept loading forever;
  the person now shows once, with all their roles.
- **Continue watching keeps up with "watched".** A series or season marked as watched on its page or in a card's menu
  now takes its episode out of the row at once, instead of leaving it there with a tick until the app restarts.
- **Focus stays put when a card leaves the home screen.** Back onto a title that has just been finished or marked
  as watched now lands on the card next to it.
- **Focus back on the card after the playlist picker.** Closing the playlist or collection picker opened from a
  card's menu now returns to the card instead of leaving nothing selected.
- **Big titles keep the bottoms of their letters.** On title pages, collections, person pages, in the library and the
  player, the lower part of g, p and y was cut off; it now shows in full, with everything in the same place.
- **Back in the profile menu keeps a selection.** Closing the menu now returns to the profile picture instead of
  leaving nothing selected.
- **A title without a poster shows an empty frame.** Its page showed only a thin line where the picture would be.
- **An empty library shows its own icon.** It used to show the filter symbol even with no filter set.
- **Age ratings from NFO files read cleanly.** A title page shows "FSK 12" instead of the long list of spellings some
  NFO files store.

### Internal

- **Lighter requests.** Every list asks the server only for the pictures its cards show, and the info preview's
  plots come without watched states and artwork it never uses.
- **Fewer requests, checked against Jellyfin 12.4.** The automatic sign-in, the home screen's suggestions and a
  library's genre list each ask the server once where they asked twice, and nothing the app sends is outdated there.
- **Less repeated code.** Shared pieces for the person card, dialogs, settings switches, the time of day, favourite
  and watched marks and the backdrop preview replace copies spread over many screens.

## 2026.11.19

### Added

- **Info preview in the library.** Two seconds on a title show its rating, genres and plot next to the poster, and
  single steps with the arrows then take the box along from title to title; it can be switched off in the settings.

### Fixed

- **Outlined subtitles readable on the TV.** With the outline style, the black edge covered most of each letter
  on webOS 25; it now runs around the letters, as it always did in a desktop browser.

### Internal

- **Updated ASS subtitle engine.** JASSUB 2.5.38 brings a newer libass that lays out text faster and reads damaged
  subtitle files more safely.
- **Menu and hints follow only a moving pointer.** A precaution from testing webOS 26's browser engine, where a
  pointer that had not moved could open the menu at start; LG's own webOS 26 simulator does not do this.
- **Updated Svelte.** Svelte 5.58.0 brings small fixes to the order in which the interface updates itself; nothing
  changes on screen.

## 2026.11.17

### Added

- **Mark earlier episodes as watched.** For a series started in the middle or partly watched elsewhere, the
  menu of an episode or a season marks every episode before it in one go, leaving specials out.
- **Brazilian Portuguese.** A language of its own in the menu, next to European Portuguese, and a TV set to
  Portuguese (Brazil) starts in it.
- **The next film of a collection.** At the credits of a film that belongs to a collection, a card offers the
  next part, the same card as for the next episode, but a film never starts on its own.
- **Interface size in five steps.** The setting now goes from 80 to 120 percent in steps of ten, with a step
  between each of the old small, medium and large.
- **Skipping back and forward on their own, faster when held.** ◄► now jump as far as set, with separate
  steps for back and forward, and held down they scrub faster the longer they are held.
- **Graphite accent.** A neutral grey next to the ten colours, for an interface without any colour.
- **Subtitle size in five steps.** From very small to very large, with a step between normal and each end; a
  size chosen before stays as it was.
- **Height of text subtitles.** Four steps from lowest to higher; at the lowest, two lines fit into the black
  bar of very wide films.
- **Subtitles only for foreign-language audio.** With a subtitle language chosen, a new switch shows them only
  when the audio is in another language, and otherwise just the forced ones, as Jellyfin's "Smart" mode does.
- **Home screen rows in your own order.** Under Settings → Content → Home screen the rows move the same way as
  the menu entries, and each can still be switched off there; only the banner stays on top.
- **Subtitle preview.** Under Settings → Subtitles, choosing a style option opens a small window for a few seconds
  in which a sample line turns from the old look into the new one, over a coast at sunset drawn so that every
  style shows its difference.
- **Reset settings.** Next to Clear cache under Settings → Profile & Account, one button puts every setting of your
  profile back to its default after asking; the language, watch together and the saved password stay.
- **Screen saver preview.** A last row in the screen saver settings starts it right away with what you chose; any
  key ends it.
- **Favourites and watchlist in the gallery.** The screen saver's pictures can now come from the titles you marked
  yourself; the four sources sit in two rows, and random titles are the new default.

### Changed

- **Settings in a clearer order.** Content now covers the home screen, library and details page, theme music and
  watch together included; the clock moved to Appearance, the logo to Navigation, and the two account
  categories became one, Profile & Account.
- **Gallery screen saver straight away.** It stays black for the moment the first picture needs and then fades
  into it, instead of showing the clock first; the clock only stands in when there are no pictures.
- **Screen saver per profile.** Each profile chooses its own, or switches it off and lets the TV's screen saver take
  over; what was set so far stays with every profile, a new one starts fresh.
- **No clock in place of an empty gallery.** If the chosen source has nothing yet, such as no favourites or nothing
  watched, the gallery shows random titles instead.
- **No still picture from a single title.** If the chosen source holds just one title, it takes turns with random
  ones, so the picture keeps changing.

### Fixed

- **"Recently watched" without repeats.** A series you are in the middle of stood there and under "Up next" at
  the same time; the row now keeps to what you finished, and the rest stays in the rows above.
- **Screensaver times all in minutes.** The choices read 1 min, 90 sec, 2 min and 5 min; the second one is now
  1.5 min, written the way the language writes decimals.
- **The full subtitle track of the chosen language.** When a film has the language twice, the full track now
  wins over the forced one, which often comes first and only translates signs and foreign lines.
- **White text readable on every accent colour.** Buttons and labels in emerald, amber, sky, teal and orange
  are a little deeper now, and a focused button no longer turns paler.
- **The accent colour everywhere.** The glow around the seek bar's handle and a small text in the screensaver
  settings stayed blue, whatever colour was chosen.
- **A film is called a film in the player.** Playing a collection with "Play all", the countdown, the end card
  and the buttons spoke of the next episode; they now say film.
- **Collections in the right order.** A film series is listed and played by release date, or in the order set
  on the server, instead of alphabetically, which put part 3 of a trilogy before part 2.
- **Trailers in the app's language.** When Jellyfin knows several trailers for a title, the one whose name
  says the app's language plays, instead of always the first, which was often an older English one.
- **Sharing a season or an episode names the series.** The share dialog shows the series above "Season 2" or
  "S2:E1 · title", and the QR code opens that season's or episode's own page instead of just the series.
- **Buttons on a details page stay on one line.** "From start" and "Shuffle" no longer break into
  two or three lines in longer languages; at the larger interface sizes the round buttons move to a second row
  if needed.

## 2026.11.14

### Added

- **Czech, Hungarian, Romanian, Swedish, Danish, Norwegian, Finnish, Turkish, Ukrainian, Russian and
  Korean.** OcenFin now speaks nineteen languages, and the new ones can also be picked as preferred audio
  and subtitle language and in the subtitle search.

### Changed

- **Language lists fit on one screen.** The interface, audio and subtitle language pickers show every
  language at once in four columns, sorted by each language's own name.

### Fixed

- **Cyrillic text in the chosen font.** Russian or Ukrainian subtitles and titles now use Arimo, Noto Sans
  or Tinos when one of them is picked, instead of a mix with the TV's font.
- **Counts read right.** A person's page says "1 episode" instead of "1 episodes", and Polish uses its
  own forms for two to four and for five and more.
- **Translations read more naturally.** All languages were checked: clumsy or wrong wording is fixed,
  names match Jellyfin's web app (Quick Connect included), and minutes are abbreviated the same way everywhere.
- **Clear selection in pick lists.** The current choice stays blue and the highlighted entry gets a white
  frame, as everywhere else in Settings, so two entries no longer look selected at once.

### Internal

- **Updated libraries.** The styled subtitle engine (ASS) draws noticeably faster and handles its
  memory more safely; Vite and Tailwind bring bug fixes.

## 2026.11.02

### Changed

- **Library filters stay set.** Each library now remembers its filters like its sort order, even after
  a restart, and the filter menu has a button to reset them all.

### Fixed

- **Films kept together in one folder show up one by one.** A library with films in a shared folder,
  such as all Harry Potter films in one, showed that folder as a single tile that led nowhere; every
  film now has its own tile, as in Jellyfin's web app. The same goes for series.
- **DVD subtitles no longer stay empty in some films.** When the server had packed two subtitle
  pictures together, the whole track showed nothing; the updated image subtitle engine reads them.

## 2026.10.31

### Added

- **Send the log to your server.** The log viewer can now send the whole log, up to 1000 lines, to
  your Jellyfin server, where an administrator opens it in the dashboard; the QR code only holds the
  last few lines.

### Changed

- **The Magic Remote pointer moves the focus.** Pointing at a card or button now highlights it, and the
  arrow keys carry on from there instead of from where you were before.

### Fixed

- **The pointer stays visible in the player while its controls are shown.** It was hidden over the
  whole player, so the buttons had to be hit blind.

### Internal

- **Preparing for webOS 26.** With the diagnostic log switched on, the app also notes a few details
  about the TV's browser and remote, to compare before and after the update.
- **Updated libraries.** Svelte, hls.js and Vite bring bug fixes, and the image subtitle engine now
  also adjusts when a video changes its resolution during playback.

## 2026.10.19

### Changed

- **The home banner keeps changing with "Reduce animations".** It now moves on to the next title as a
  plain cut instead of standing still; only the fade is left out.

### Fixed

- **Down from Back lands on Play.** On a title page it used to skip the play button and jump to the
  episodes or cast below; Up from there now comes back to the buttons as well.
- **The menu logo lines up.** With the menu closed, the logo now sits centred above the profile
  picture and the icons instead of slightly to the left.
- **Only playable libraries in the menu.** Books, home videos and photos, and the server's folder
  view no longer show up, as nothing in them could be played.
- **Continue watching shows only videos.** An audiobook or e-book started in another Jellyfin app no
  longer appears there.

### Internal

- **Updated ASS subtitle engine.** JASSUB 2.5.23 draws ASS subtitles with less work per frame and
  also finds fonts in a file that carry no family name.
- **A fresh README.** New screenshots of the current app, using the Blender Foundation's open movies
  as demo data; they now live in the repository instead of on an external host.

## 2026.10.11

**This release needs Jellyfin Server 12.2 or newer.** On 12.0 or 12.1 it runs, but DVD subtitles stay
empty.

### Changed

- **ASS subtitles look exactly as made.** "ASS/SSA in their original look" now draws them with libass,
  the reference renderer, using the fonts inside the file; switching between ASS tracks is instant.
- **One corner for a card's status.** Top right now shows the time or episodes left, or a green tick
  once you have seen it all, instead of a tick, a count and a full bar at once.
- **"Episode count" is now "Unwatched episodes".** Series in the library show how many episodes are
  still left instead of their total.

### Fixed

- **Focus frame in the subtitle settings.** The frame around "Remember subtitle per series" is no
  longer cut off at its bottom corners.
- **DVD subtitles show up.** They used to stay empty; the TV now draws them itself, just like
  Blu-ray subtitles.

### Internal

- **Updated picture-subtitle library.** libbitsub 1.13.0 also stops a subtitle download that is no
  longer needed when you switch tracks.
- **Updated build tools.** Svelte 5.57.2 and Vite 8.3.4, both patch releases with bug fixes only.
- **Current webOS calls.** Leaving the app uses LG's documented way for apps with their own exit
  question, and a launcher setting that webOS ignores is gone.
- **License notes in the README.** It now lists every component the app ships, from hls.js to the
  subtitle libraries and fonts, together with its license.

## 2026.10.04

### Added

- **Skip Recap.** A "Skip Recap" button like "Skip Intro", optionally automatic; it needs a server
  that marks recaps, such as the Intro Skipper plugin.
- **Play straight from the home screen.** The banner's Play button starts the title right away, and
  a card's menu now begins with Play or Resume.
- **Series and season pages show what comes next.** Play names the episode it starts, and the
  episode you move onto shows its length and description below the row.
- **Find subtitles from the TV.** "Search subtitles…" on a title's page downloads a subtitle from
  the server's providers and selects it, for profiles allowed to manage subtitles.
- **Labelled player buttons.** Every button in the player shows its name when you move onto it.
- **The A–Z bar can be switched off.** You find it under Settings → Content → Library.

### Changed

- **Settings are grouped.** Each group sits in its own card with a heading, and the subtitle options
  explain themselves in plain words.
- **Less grey.** The selected card glows softly in your accent colour, a title's page takes on a
  hint of its poster's colour, and quieter pages carry a faint glow.
- **Banner and backdrop no longer overlap on the home screen.** One step into the rows moves the
  banner away completely, and the selected title's picture fades in.
- **The library sorts from one row of buttons.** Pressing the active sort again flips its direction;
  the separate Sort button is gone.
- **Track memory per profile.** Each profile now remembers its own audio and subtitle choice for
  every series.
- **Removing a server cleans up after it.** Its profiles' settings and search history are removed
  from the TV as well.
- **Watch together is hidden on age-restricted profiles.** Such profiles keep to their own titles.
- **A cleaner look.** "Watched" is green on every card, the random-title button is called "Surprise
  me", and the sign-in screens show the app's logo and a colour per profile.
- **Snappier buttons.** A button's highlight appears the moment you reach it; only the slight zoom
  is still animated.
- **DVB picture subtitles are no longer switched on automatically.** The server can only burn them
  into the picture, which costs direct playback, so you choose them yourself.

### Fixed

- **Signing in no longer wastes login attempts.** Enter after the user name or a held OK button no
  longer sends empty or repeated passwords, which could lock an account.
- **Standby no longer signs you out.** A server that is not reachable yet after waking the TV is
  simply waited for.
- **Back works on the server list.** Quick Connect also stops when you leave it or its code expires.
- **The right episode plays.** The "Unwatched" filter works, a season starts at its first unwatched
  episode, and a fully watched series at episode 1 instead of a special.
- **Playback keeps your place.** That now holds after Back while a title is still loading and after
  a playback error.
- **The track you pick on a title's page is the one that plays.**
- **Skipping and subtitles in the player.** Skip Intro works right after Skip Recap, the subtitle
  delay survives an audio switch, and end credits are recognised more reliably.
- **SyncPlay.** The next episode starts at its beginning, the TV stays with the group, and a group
  that cannot be created or joined says so.
- **Back returns to where you were.** That includes "Surprise me", a card's menu, the banner and
  collections, and dialogs no longer leave nothing selected.
- **The server saying no is handled.** Refused changes undo themselves, a removed title shows a
  message, and the watchlist recovers if its playlist was deleted elsewhere.
- **A steadier home screen.** It copes with two recommendations of the same name, fills in rows
  after you left it early, and carries nothing over to the next profile.
- **Smaller fixes.** Theme music stops with the screensaver, a double press on Play keeps the way
  back, the A–Z bar marks the right letter, and times follow your language.

### Internal

- **Updated build tools.** Vite 8.3.1 and its Svelte plugin 7.3.1, both patch releases.
- **Old code and comments cleaned up.** A start from the home screen now also asks the server once
  instead of twice.

## 2026.09.27

**This release needs Jellyfin Server 12.0 or newer.** On an older server, stay on 2026.09.22.

### Added

- **Rewind and fast-forward from another device.** When the TV is controlled from Jellyfin on a
  phone or in the browser, both buttons now work, using the player's own step.
- **"Included in" on the details page.** A title that belongs to a collection shows it in its own
  row, one click away.
- **Filter a library by audio and subtitle language.** The filter lists the languages your titles
  actually have, for example to show only films with German audio.

### Changed

- **Back from a suggestion returns to it.** With Jellyfin 12 the "More like this" row loads in time,
  so Back lands on the card you picked.
- **The setting "Auto-pick forced DVD subtitles" is gone.** Jellyfin 12 always delivers DVD
  subtitles, so they are picked like any other.
- **Your audio and subtitle language apply to every start.** A series' Play button, play all,
  shuffle, extras and starts from another device now choose tracks like the details page does.

### Fixed

- **Quick Connect works again.** Signing in with a code failed on Jellyfin 12, and approving another
  device from the settings failed on every server.
- **Titles in several versions behave.** Seek previews and audio and subtitle choices now follow the
  version you are actually watching.
- **Back retraces your steps.** It no longer bounces between a film and a cast member or collection,
  and after playback or a cast member's page it returns to the page you came from.
- **A profile without a password can be added to watch together.** On Jellyfin 12 its password
  prompt kept coming back.
- **People in your favourites are sorted alphabetically.** The server ignored the requested order,
  so they appeared at random.

### Internal

- **Current Jellyfin addresses.** Requests no longer use the older per-profile routes, which
  Jellyfin 12 no longer documents.
- **Playlists are created the documented way.** They stay private, and parameters the server ignores
  are no longer sent.
- **Code for servers before 12 is gone.** That includes the DVD subtitle version check and an old
  intro plugin interface.

## 2026.09.22

### Changed

- **The countdown to the next episode runs smoothly.** Its bar is now drawn by the graphics side, so
  it no longer stutters while the picture decodes, with "Reduce animations" on as well.
- **Age-restricted profiles can save their password again.** They can be picked without typing it on
  the remote; the other sign-in options stay hidden.

### Fixed

- **Episodes count as watched again and keep their place.** Converted titles were saved at the wrong
  position, and short episodes with long credits fell just short of "watched".
- **The player controls hide again after you return from the home screen.** Coming back mid-film
  could leave the control bar on screen until you pressed a key.

### Internal

- **hls.js 1.7.3.** It fixes a rare wrong duration after seeking to the very end of a stream.
- **Svelte 5.57.1 and Vite 8.3.0.** Both are patch releases of the build tools.
- **A diagnostic line when waking from the screensaver.** It sits behind the debug switch and helps
  chase a rare resume problem.

## 2026.08.31

### Fixed

- **The very first start puts you on "add server".** It used to open with nothing selected.
- **The watchlist stays quiet when the server answers oddly.** A proxy's error page no longer shows
  up as an error, and the list syncs again on the next load.

### Internal

- **The page declares its actual language.** It used to claim English whatever was shown.
- **One poster card for collections, favourites and cast pages.** It replaces three identical
  copies; nothing changes on screen.
- **Svelte 5.57.0.** It brings fixes to transitions that the app's dialogs rely on.

## 2026.08.27

### Fixed

- **Cast member pages keep your place.** Opening one of their titles and coming back returns to the
  same spot, Back no longer bounces between the two, and the remote's Back key works like the
  button.
- **Collections and watchlists open on their first title.** A collection inside a collection also
  steps back one level at a time.
- **Libraries and the home screen keep you on the page.** A library opened from the home screen
  starts on its first title, and going back returns you to its tile or to the first row.
- **Opening the settings or a search result moves you into it.** Focus no longer stays on the menu
  or on a button that just disappeared.
- **Editing a playlist keeps the remote working.** Deleting or moving entries leaves focus on a
  sensible neighbour.
- **Filtered libraries and playback errors no longer strand you.** Leaving a title lands on the one
  that moved up, and "try again" after an error keeps the remote working.
- **After watching, a title page puts you back on its Play button.** You no longer land on the cast
  member you came through.
- **Theme music follows the title you are looking at.** It changes or falls silent as you move
  through "More like this".
- **Watched and favourite marks apply to the title you are on.** They were also written onto the
  title you had originally opened.
- **Settings lists open on your current choice.** Choosing a menu symbol also keeps focus on its
  entry.
- **Small sign-in fixes.** Removing a server keeps the remote working, leaving the password entry
  returns to your profile, and the on-screen keyboard no longer opens unasked.

## 2026.08.25

### Added

- **Connecting prefers HTTPS and fills in the rest.** Type just an address such as `192.168.1.100`;
  the app finds scheme and port, trying the encrypted connection first.
- **Servers found by the automatic search use HTTPS when they offer it.** The search stays quick and
  only checks the server you pick.
- **Fewer settings on age-restricted profiles.** Screensaver, account, diagnostics and sign-in
  options are hidden; this tidies the interface rather than locking anything.
- **Unencrypted servers are marked.** An amber HTTP badge reminds you that passwords travel the
  network in the clear.

### Changed

- **Back returns you to where you were.** On the home screen you land on the card you opened, and
  inside a title's page Back steps back one level at a time.
- **Search, favourites, collections and watchlists keep their place.** Coming back from a title
  finds them as you left them, and search got a ✕ to clear the field.
- **The app opens on your first library.** The sidebar stays closed until you need it.
- **The home screen loads faster.** "Recently added series" no longer arrives seconds late, and the
  featured banner appears sooner.
- **Opening the sidebar is smoother.** The current entry no longer carries a glow that had to be
  redrawn on every frame.
- **Watch together asks the server far less.** It reuses data it already has and fetches both
  partners at once.

### Fixed

- **The shareable diagnostic log no longer contains your access token.** Lines are masked before
  they are stored.
- **A crafted trailer link can no longer run code.** Trailers are limited to YouTube embeds and
  ordinary video links.
- **Fewer accidental sign-outs.** A network hiccup or a feature your account may not use no longer
  signs you out.
- **Signing out really ends the access.** Removing a server or signing out now also ends the login
  on the server and clears all of that server's saved tokens.
- **Watch together without typing someone else's password.** It can now be set up with Quick Connect
  and can include hidden profiles.
- **The password prompt appears whenever the server asks for one.** You no longer get a generic
  sign-in error instead.
- **Watch together tells you when a profile needs signing in again.** It no longer quietly filters
  with only one of the two.
- **Group playback keeps in step when the TV's clock is off.** The difference to the server's clock
  is now measured and accounted for.
- **Title logos no longer make the details page jump.** The title area keeps a steady height.
- **A damaged settings file can no longer stop the app from starting.** Broken values fall back to
  their defaults.
- **Easier to read.** Destructive buttons stay calmly red instead of flaring up, and small grey text
  under posters is brighter.
- **Scrolling a large library asks the server for less.** The server no longer counts the whole
  library for every page.

### Internal

- **Shared code instead of copies.** Seven pieces that existed several times now live in one place;
  nothing changes on screen.

## 2026.08.22

### Added

- **Settings → Remote.** Number-key jump and channel zapping can be switched off there, and each of
  the four colour buttons can get an action.
- **Subtitles on/off restores the track you had.** It no longer opens a menu when there is something
  to restore.
- **Theme music on the details page.** A title's theme song fades in, for movies, shows or both, at
  its own volume.

### Changed

- **Much smoother scrolling in large libraries.** Poster placeholders are now prepared many times
  faster, without any visible difference.
- **Faster D-pad navigation.** The difference is most noticeable deep inside a large library.
- **Less background work during playback and scrolling.** Subtitles, the "ends at" time and the A–Z
  indicator do a fraction of their former work.

### Fixed

- **Libraries no longer stop after 50 titles.** The next pages always arrive now.
- **An expired session returns you to the profile picker.** The app no longer keeps running against
  nothing.
- **Watchlist, collections and settings.** A stuck "saved" button, a dead Back button in nested
  collections and an endless request loop are fixed.
- **The screensaver also runs on the server and profile screens.** OLED panels are protected there
  too.
- **Burned-in subtitles switch off and on properly.** The picture no longer keeps them after "Off".
- **Auto-play keeps your audio track.** It also respects a chapter jump during the countdown, and
  Previous no longer lands on the next episode.
- **Playback no longer attaches an outdated stream.** That could happen when its setup restarted
  mid-load.
- **The player panels leave focus where you can see it.** OK works again right after closing them.
- **Watch together no longer mixes up libraries.** Switching while partner data loaded could filter
  against the wrong library.
- **Server errors no longer pass unnoticed.** List queries also stopped making the server count the
  whole library.

### Internal

- **All new settings are translated into all eight languages.**
- **Review, performance and edge-case passes.** Diagnostics behind the debug switch helped find most
  of the fixes above.

---

*Releases before this entry are not reconstructed here — see the
[GitHub releases](https://github.com/seluce/OcenFin/releases) for their notes.*
