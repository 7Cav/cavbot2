import { Button } from "@mantine/core";
import {
	type ErrorComponentProps,
	Link,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import type { FoxholeWait } from "./api.ts";
import { Block, Note, PageTitle } from "./console.tsx";
import { PanelError } from "./failure.tsx";
import { isCause, Signin } from "./signin.tsx";

// The page for a load the panel didn't answer with success. A 401 shows the
// sign-in in place, and the sign-in comes back to this address.
export function PanelErrorView({ error }: ErrorComponentProps) {
	const router = useRouter();
	const { href } = useLocation();
	const status = error instanceof PanelError ? error.status : 0;
	if (status === 401 && error instanceof PanelError)
		return (
			<Signin
				cause={isCause(error.signinCause) ? error.signinCause : undefined}
				next={href}
			/>
		);
	if (status === 403) return <NoAccess />;
	const [title, message] =
		status === 502
			? [
					"The forum did not answer",
					"Cavbot2 could not reach the forum. Nothing changed and you are still signed in.",
				]
			: status === 503
				? [
						"Discord hasn't sent the server yet",
						"Cavbot2 is still connecting to Discord. Nothing changed. Try again in a moment.",
					]
				: [
						"The panel could not finish this",
						"Cavbot2 hit a fault of its own and stopped before it finished. Try again shows the page as it stands now.",
					];
	return (
		<>
			<PageTitle title={title} />
			<div className="narrow">
				<Block
					footer={
						<Button onClick={() => router.invalidate()}>Try again</Button>
					}
				>
					<div className="block-row">{message}</div>
				</Block>
			</div>
		</>
	);
}

function NoAccess() {
	return (
		<>
			<PageTitle title="No access" />
			<div className="narrow">
				<Block>
					<div className="block-row">
						Your forum groups don't allow this. Nothing changed.
					</div>
				</Block>
			</div>
		</>
	);
}

export function NotFound() {
	return (
		<>
			<PageTitle title="Page not found" />
			<div className="narrow">
				<Block
					footer={
						<Button component={Link} to="/">
							Go to the panel
						</Button>
					}
				>
					<div className="block-row">
						The panel has no page at this address.
					</div>
				</Block>
			</div>
		</>
	);
}

const listText = (list: FoxholeWait["memberList"]) => {
	switch (list.status) {
		case "arriving":
			return `Waiting for the member list from Discord${list.partsExpected ? ` (${list.partsReceived} of ${list.partsExpected})` : ""}.`;
		case "refused":
			return "Discord stopped the member list fetch. Cavbot2 asks again shortly.";
		case "late":
			return "Discord took too long to send the member list. Cavbot2 asks again shortly.";
		case "no_guild":
			return "Discord hasn't sent the server yet.";
	}
};

// In place of whatever needs the whole member list, until it arrives. `then`
// says what comes back.
export function MemberListWait({
	list,
	then,
}: {
	list: FoxholeWait["memberList"];
	then: string;
}) {
	return (
		<div className="narrow" role="status">
			<Note tone="gray">
				{listText(list)} {then} once it has arrived.
			</Note>
		</div>
	);
}
