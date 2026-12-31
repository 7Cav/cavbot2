import type { Cause } from "../../src/panel/server.ts";
import { Block, Note, PageTitle } from "./console.tsx";
import { SigninForm } from "./failure.tsx";

// What the sign-in page says for each cause the panel sends it with.
const notes = {
	expired: ["gray", "Your session ended. Please sign in again."],
	unfinished: ["gray", "The sign-in didn't finish, so you are not signed in."],
	"signed-out": ["green", "You're signed out."],
	refused: [
		"red",
		"The forum would not tell Cavbot2 who you are, so you are not signed in.",
	],
	"not-started": [
		"gray",
		"This browser has no sign-in in progress, so that one couldn't finish here.",
	],
	"too-slow": [
		"gray",
		"A sign-in has five minutes to come back from the forum, so you are not signed in.",
	],
	mismatch: [
		"red",
		"The forum sent back a sign-in this browser didn't start, so you are not signed in.",
	],
	"no-code": [
		"gray",
		"The forum sent you back without signing you in, so you are not signed in.",
	],
	forum: [
		"gray",
		"The forum did not answer while you were signing in, so you are not signed in.",
	],
	fault: [
		"red",
		"Cavbot2 hit a fault of its own and stopped before it finished, so you are not signed in.",
	],
} as const satisfies Record<Cause, readonly ["red" | "gray" | "green", string]>;

export type SigninSearch = { cause?: Cause; next?: string };

export const isCause = (value: unknown): value is Cause =>
	typeof value === "string" && Object.hasOwn(notes, value);

export const signinSearch = (
	search: Record<string, unknown>,
): SigninSearch => ({
	...(isCause(search.cause) && { cause: search.cause }),
	...(typeof search.next === "string" && { next: search.next }),
});

export function Signin({ cause, next }: SigninSearch) {
	const note = cause && notes[cause];
	return (
		<>
			<PageTitle title="Sign in" />
			<div className="narrow">
				{note && (
					<Note
						tone={note[0]}
						role={note[0] === "green" ? "status" : undefined}
					>
						{note[1]}
					</Note>
				)}
				<Block
					title="Use your 7cav.us forum account"
					footer={<SigninForm next={next} />}
				/>
			</div>
		</>
	);
}
