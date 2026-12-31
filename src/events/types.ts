import type { ClientEvents } from "discord.js";

export type EventOf<Name extends keyof ClientEvents> = {
	name: Name;
	once?: boolean;
	execute(...args: ClientEvents[Name]): unknown;
};

// One member per discord.js event, so `satisfies Event` types execute's
// arguments from the name.
export type Event = {
	[Name in keyof ClientEvents]: EventOf<Name>;
}[keyof ClientEvents];
