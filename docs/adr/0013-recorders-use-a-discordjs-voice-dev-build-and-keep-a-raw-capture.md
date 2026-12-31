# ADR 0013: Recorders use a @discordjs/voice dev build and keep a raw capture

Discord encrypts voice calls end to end (DAVE), and few libraries can record
one. Craig, the bot this replaces, uses a fork of Dysnomia, which would be a
second Discord library here. With `@discordjs/voice` a recorder is a
discord.js client, like the bot.

`package.json` pins one dev build of it, `1.0.0-dev.1797379334-5f90d922d`.
Stable 0.19.2 gives no RTP timestamps, and it has a bug in how it recovers a
call's encryption. In trials on the test guild, the dev build recovered from
all 46 moves between voice servers and lost 1 to 3 s each time.

While a recording runs, the bot only appends each packet and its arrival time
to a capture. It builds the tracks once the recording has ended, as Craig does.

- Before you merge an update of the pin, record a real call and change its
  region while it runs. Move to a stable release once one has both fixes.
- If the library stops recording calls, Dysnomia is the fallback. Only
  `src/recording/discord.ts` knows the voice library.
- A wrong track can be built again from the capture, for as long as the
  recording is kept. A crash loses a moment of audio, not the recording.
- The capture takes more space than the tracks, 1.17 to 1.67 times their size in
  the captures measured. Nobody can listen to a recording while it runs.
