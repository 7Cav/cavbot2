import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";

// A call the panel answered with something but success. A 401 asks the
// browser to sign in again, with the cause the panel gave.
export class PanelError extends Error {
	readonly status: number;
	readonly signinCause?: string;
	constructor(status: number, signinCause?: string) {
		super(`The panel answered ${status}`);
		this.status = status;
		this.signinCause = signinCause;
	}
}

export function SigninForm({
	next,
	target,
}: {
	// The panel address the sign-in comes back to.
	next?: string;
	target?: "_blank";
}) {
	return (
		<form method="post" action="/auth/start" target={target}>
			{next && <input type="hidden" name="next" value={next} />}
			<Button type="submit" variant="filled">
				Sign in with the forum
			</Button>
		</form>
	);
}

const kept = "Your changes are still on this page.";

function failureText(status: number): [title: string, message: string] {
	switch (status) {
		case 401:
			return [
				"Your session ended",
				"Nothing was saved. Sign in again in a new tab, then come back here and repeat what you did.",
			];
		case 403:
			return [
				"No access",
				`Your forum groups don't allow this, so nothing was saved. ${kept}`,
			];
		case 502:
			return [
				"The forum did not answer",
				`Nothing was saved. ${kept} Try again in a moment.`,
			];
		case 503:
			return [
				"Discord hasn't sent the server yet",
				`Nothing was saved. ${kept} Try again in a moment.`,
			];
		// A fault, or no answer at all, can come after the save went through.
		default:
			return [
				"The panel could not finish this",
				`Cavbot2 didn't confirm it, so it may not be saved. ${kept}`,
			];
	}
}

const id = "failure";

export const hideFailure = () => {
	notifications.hide(id);
};

// Why a save or another press failed. The page stays as it was, since a form
// holds what the user typed only while it is on the page. So the sign-in
// opens in a new tab.
export function showFailure(error: unknown) {
	const status = error instanceof PanelError ? error.status : 0;
	const [title, message] = failureText(status);
	notifications.show({
		id,
		color: "red",
		autoClose: false,
		title,
		message:
			status === 401 ? (
				<>
					<p className="toast-text">{message}</p>
					<SigninForm
						next={window.location.pathname + window.location.search}
						target="_blank"
					/>
				</>
			) : (
				message
			),
	});
}
