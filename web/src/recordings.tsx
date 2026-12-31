import { Button, Modal, TextInput } from "@mantine/core";
import { useClipboard } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "@tanstack/react-router";
import { Fragment, useEffect, useRef, useState } from "react";
import {
	deleteRecording,
	frameQuery,
	type Recording,
	type RecordingsPage,
	recordingsQuery,
	sessionQuery,
	shareRecording,
	showRecording,
	unshareRecording,
} from "./api.ts";
import { Block, Note, PageTitle, zulu } from "./console.tsx";
import { PanelError } from "./failure.tsx";
import {
	Downloads,
	EndedWords,
	lengthText,
	RecordingFacts,
	recordingName,
} from "./recordingFacts.tsx";

const openerId = (id: number) => `open-recording-${id}`;

// The Recordings page (GLOSSARY.md). The bot's link names a recording in the
// address, and its row starts open.
export function Recordings() {
	const { data, error } = useSuspenseQuery(recordingsQuery);
	// The session can end while the page refreshes itself. Any other failed
	// refresh keeps the page.
	if (error instanceof PanelError && error.status === 401) throw error;
	const { data: user } = useQuery({ ...sessionQuery, enabled: false });
	const { recordingId } = useParams({ strict: false });
	const page = useRef<HTMLDivElement>(null);
	const named = data.recordings.find((r) => String(r.id) === recordingId);
	const [every, setEvery] = useState(!!named && !named.mine);
	const [open, setOpen] = useState<ReadonlySet<number>>(
		new Set(named && [named.id]),
	);
	// The focus brings the row into view, once the router has put the page at its
	// top.
	const arrivedAt = useRef(named?.id);
	const router = useRouter();
	useEffect(() => {
		const stop = router.subscribe("onRendered", () => {
			stop();
			if (arrivedAt.current !== undefined)
				document.getElementById(openerId(arrivedAt.current))?.focus();
		});
		return stop;
	}, [router]);

	const own = data.recordings.filter((r) => r.mine);
	const shown = every ? data.recordings : own;
	const toggle = (id: number) => {
		const next = new Set(open);
		if (!next.delete(id)) next.add(id);
		setOpen(next);
	};

	// Takes a recording that is gone off the page, and puts the focus on the row
	// next to it.
	async function drop(id: number) {
		const at = shown.findIndex((r) => r.id === id);
		const next = shown[at + 1] ?? shown[at - 1];
		await showRecording(id);
		const opener = next && document.getElementById(openerId(next.id));
		(opener ?? page.current)?.focus();
		if (String(id) === recordingId)
			await router.navigate({
				to: "/recordings",
				replace: true,
				resetScroll: false,
			});
	}

	return (
		<div ref={page} tabIndex={-1} className="rec-page">
			<PageTitle title="Recordings" />
			{recordingId && !named && (user?.admin || data.account === "found") && (
				<Note tone="gray">
					{user?.admin
						? "There is no recording at this address. It may have been deleted."
						: "You have no recording at this address. It was deleted, or someone else started it."}
				</Note>
			)}
			<Block>
				{user?.admin && (
					<div className="block-row">
						<div className="filters">
							<button
								type="button"
								aria-pressed={!every}
								onClick={() => setEvery(false)}
							>
								Yours <span className="ct">{own.length}</span>
							</button>
							<button
								type="button"
								aria-pressed={every}
								onClick={() => setEvery(true)}
							>
								Every recording{" "}
								<span className="ct">{data.recordings.length}</span>
							</button>
						</div>
					</div>
				)}
				{shown.length ? (
					<table className="rec">
						<thead>
							<tr>
								<th />
								<th>Started</th>
								<th>Channel</th>
								{every && <th>Started by</th>}
								<th className="num">Length</th>
								<th>Ended</th>
							</tr>
						</thead>
						<tbody>
							{shown.map((r) => {
								const opened = open.has(r.id);
								return (
									<Fragment key={r.id}>
										{/* The arrow's click, a key press included, bubbles to the row. */}
										<tr className="fx-opens" onClick={() => toggle(r.id)}>
											<td className="rec-open">
												<button
													type="button"
													id={openerId(r.id)}
													className="fx-open"
													aria-expanded={opened}
													aria-label={recordingName(r)}
												/>
											</td>
											<td className="rec-when">
												<time dateTime={r.startedAt}>
													{zulu(new Date(r.startedAt))}
												</time>
											</td>
											<td className="rec-ch">
												{r.channelName}
												{r.shareKey && <span className="off"> shared</span>}
											</td>
											{every && <td className="rec-by">{r.starterName}</td>}
											<td className="num rec-len">{lengthText(r.lengthMs)}</td>
											<td className="rec-end">
												<EndedWords {...r} />
												<FilesWords of={r} />
											</td>
										</tr>
										{opened && (
											<tr className="cont">
												<td colSpan={every ? 6 : 5} className="fx-opened">
													<Detail of={r} onGone={() => drop(r.id)} />
												</td>
											</tr>
										)}
									</Fragment>
								);
							})}
						</tbody>
					</table>
				) : (
					<div className="block-row">
						{every ? (
							"Nobody has a recording."
						) : (
							<NoneOfYours account={data.account} admin={user?.admin} />
						)}
					</div>
				)}
			</Block>
		</div>
	);
}

function NoneOfYours({
	account,
	admin,
}: Pick<RecordingsPage, "account"> & { admin?: boolean }) {
	const { data: frame } = useSuspenseQuery(frameQuery);
	switch (account) {
		case "found":
			return "You have started no recordings. Start one in Discord with /record start.";
		case "unchecked":
			return "Cavbot2 couldn't read your milpac, which tells it your Discord account. Reload this page in a minute.";
		case "no_milpac":
			return `You have no milpac, so Cavbot2 can't tell which recordings you started.${admin ? "" : " Ask a panel admin for a share link to yours."}`;
		case "no_discord":
			return (
				<>
					Your forum account has no Discord account connected, so Cavbot2 can't
					tell which recordings you started. Connect it on the forum's{" "}
					<a href={`${frame.forumUrl}/account/connected-accounts/`}>
						connected accounts page
					</a>
					, then reload this one.
				</>
			);
	}
}

function FilesWords({ of: { stoppedAt, files } }: { of: Recording }) {
	if (!stoppedAt || files === "ready") return null;
	return files === "building" ? (
		<span className="off">, building</span>
	) : (
		<span className="fl">
			{files === "mix_failed" ? ", mix failed" : ", files failed"}
		</span>
	);
}

// Why a download is missing.
function missing({ stoppedAt, files, speakers }: Recording) {
	if (!stoppedAt) return "Stop it in Discord, and the downloads show here.";
	switch (files) {
		case "building":
			return "The downloads show here when they are built.";
		case "mix_failed":
			return "The mix could not be built. The tracks are complete.";
		case "failed":
			return "The tracks and the mix could not be built, so there is nothing to download.";
		case "ready":
			return (
				!speakers.length && "Nobody was heard, so there is nothing to download."
			);
	}
}

function Detail({
	of: r,
	onGone,
}: {
	of: Recording;
	onGone: () => Promise<void>;
}) {
	const why = missing(r);
	return (
		<div>
			{why && <div className="block-row ln">{why}</div>}
			<div className="rec-detail">
				<RecordingFacts of={r} />
				{r.tracksBytes !== null && <ShareLink of={r} onGone={onGone} />}
			</div>
			{r.files !== "building" && (
				<div className="submit-row rec-acts">
					<Downloads
						of={r}
						href={(file) => `/api/recordings/${r.id}/${file}`}
					/>
					<Delete of={r} onGone={onGone} />
				</div>
			)}
		</div>
	);
}

const alreadyGone = () =>
	notifications.show({
		color: "red",
		title: "Nothing changed.",
		message: "This recording was already deleted.",
	});

function ShareLink({
	of: r,
	onGone,
}: {
	of: Recording;
	onGone: () => Promise<void>;
}) {
	const { copy, copied, error } = useClipboard();
	// Create or Copy. It stays on the page, so it can take the focus of a Turn
	// off that leaves.
	const button = useRef<HTMLButtonElement>(null);
	const share = useMutation({
		mutationFn: (on: boolean) => (on ? shareRecording : unshareRecording)(r.id),
		onSuccess: async (result) => {
			if (!result) {
				alreadyGone();
				return onGone();
			}
			await showRecording(r.id, result);
			button.current?.focus();
		},
	});
	const name = recordingName(r);
	const link = r.shareKey && `${window.location.origin}/shared#${r.shareKey}`;
	const text = !link
		? "Create a share link"
		: copied
			? "Copied"
			: error
				? "Couldn't copy"
				: "Copy";
	return (
		<div>
			<h3 className="rec-h">Share link</h3>
			<div className="rec-share">
				{link && (
					<TextInput
						classNames={{ input: "field" }}
						readOnly
						value={link}
						aria-label={`Share link, ${name}`}
						onFocus={(e) => e.currentTarget.select()}
					/>
				)}
				<Button
					ref={button}
					aria-label={`${text}, ${name}`}
					onClick={() => (link ? copy(link) : share.mutate(true))}
				>
					{text}
				</Button>
				{link && (
					<Button
						className="dl"
						aria-label={`Turn off the share link, ${name}`}
						onClick={() => share.mutate(false)}
					>
						Turn off
					</Button>
				)}
			</div>
			<p className="field-hint">
				Anyone with the link can download, with no sign-in.
			</p>
		</div>
	);
}

function Delete({
	of: r,
	onGone,
}: {
	of: Recording;
	onGone: () => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const name = recordingName(r);
	const remove = useMutation({
		mutationFn: () => deleteRecording(r.id),
		onSuccess: (result) => {
			if (result)
				notifications.show({
					color: "green",
					title: "Deleted.",
					message: `Deleted ${name}.`,
				});
			else alreadyGone();
			return onGone();
		},
	});
	return (
		<>
			<Button
				className="dl"
				aria-label={`Delete, ${name}`}
				onClick={() => setAsking(true)}
			>
				Delete
			</Button>
			<Modal
				opened={asking}
				onClose={() => setAsking(false)}
				title="Delete this recording?"
				classNames={{ header: "block-header confirm", content: "block" }}
				closeButtonProps={{ "aria-label": "Close" }}
				transitionProps={{ duration: 0 }}
				centered
			>
				<div className="block-row ln">
					{name}, {lengthText(r.lengthMs)}.
				</div>
				<div className="block-row ln">
					Nobody can get it back
					{r.shareKey && ", and its share link stops working"}.
				</div>
				<div className="block-row split">
					<Button
						variant="filled"
						className="danger"
						disabled={remove.isPending}
						onClick={() => remove.mutate()}
					>
						Delete recording
					</Button>
					<Button onClick={() => setAsking(false)}>Back</Button>
				</div>
			</Modal>
		</>
	);
}
