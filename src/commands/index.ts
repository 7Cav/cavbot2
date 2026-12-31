import afsm from "./afsm.ts";
import awol from "./awol.ts";
import enlist from "./enlist.ts";
import foxhole, { bulkaddInternal } from "./foxhole.ts";
import gamertagSearch from "./gamertagSearch.ts";
import helpline from "./helpline.ts";
import infractions from "./infractions.ts";
import loa from "./loa.ts";
import milpac from "./milpac.ts";
import ping from "./ping.ts";
import record from "./record.ts";
import s6ItCheck from "./s6ItCheck.ts";
import type { Command } from "./types.ts";
import { voiceLock, voiceUnlock } from "./voiceLock.ts";
import voiceRename from "./voiceRename.ts";
import warn from "./warn.ts";
import wingedAviator from "./wingedAviator.ts";
import zulu from "./zulu.ts";

// Every slash command the bot has. On login the bot makes the guild's
// commands match this list, so a command removed here leaves Discord too.
export const commands: Command[] = [
	afsm,
	awol,
	enlist,
	foxhole,
	bulkaddInternal,
	gamertagSearch,
	helpline,
	infractions,
	loa,
	milpac,
	ping,
	record,
	s6ItCheck,
	voiceLock,
	voiceRename,
	voiceUnlock,
	warn,
	wingedAviator,
	zulu,
];
