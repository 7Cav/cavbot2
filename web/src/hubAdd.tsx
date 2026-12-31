import { Button, Radio, Select, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { createHub, hubsQuery, refreshHubs, registerHub } from "./api.ts";
import { Block, Note } from "./console.tsx";
import { fieldClasses, fitted, refusalText } from "./hubWords.ts";

// Creates a hub's voice channel, or registers one that exists (GLOSSARY.md,
// Register).
export function AddHub() {
	const { data } = useSuspenseQuery(hubsQuery);
	const navigate = useNavigate();
	const [kind, setKind] = useState<"new" | "existing">("new");
	const [categoryId, setCategoryId] = useState<string | null>(null);
	const [channelId, setChannelId] = useState<string | null>(null);
	const [channelName, setChannelName] = useState("");
	const [baseString, setBaseString] = useState("");
	// Set by a submit that could not go out, until the next one.
	const [checked, setChecked] = useState(false);
	const [refusal, setRefusal] = useState<string>();
	const { limits } = data;

	const category = data.categories.find((c) => c.id === categoryId);
	const channel = data.voiceChannels.find((c) => c.id === channelId);
	const name = fitted(channelName, limits.channelName);
	const base = fitted(baseString, limits.baseString);
	const error = (bad: boolean, text: string) => checked && bad && text;

	const add = useMutation({
		mutationFn: (save: () => ReturnType<typeof createHub>) => save(),
		onSuccess: async (result) => {
			if ("refused" in result) {
				setRefusal(refusalText(result));
				await refreshHubs();
				return;
			}
			notifications.show({
				color: "green",
				title: "Saved.",
				message: `Added hub ${base}. It has the default settings.`,
			});
			// The hub's own address loads the page again, and shows why it can't.
			await refreshHubs().catch(() => {});
			await navigate({
				to: "/hubs/$hubId",
				params: { hubId: String(result.saved) },
			});
		},
	});

	const submit = () => {
		setRefusal(undefined);
		if (kind === "new" && category && name && base)
			return add.mutate(() =>
				createHub({
					categoryId: category.id,
					channelName: name,
					baseString: base,
				}),
			);
		if (kind === "existing" && channel && base)
			return add.mutate(() =>
				registerHub({ channelId: channel.id, baseString: base }),
			);
		setChecked(true);
	};

	// Each category's voice channels. The server sends them in this order.
	const groups = Map.groupBy(
		data.voiceChannels,
		(c) => c.category ?? "No category",
	);

	return (
		<form
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				submit();
			}}
		>
			<Block
				title="Add a hub"
				footer={
					<Button type="submit" variant="filled" disabled={add.isPending}>
						{kind === "new" ? "Create hub" : "Register hub"}
					</Button>
				}
			>
				{refusal && (
					<div className="block-row">
						<Note tone="red">{refusal}</Note>
					</div>
				)}
				<div className="block-row hubform">
					<Radio.Group
						className="wide"
						aria-label="The hub's voice channel"
						value={kind}
						onChange={(v) => setKind(v === "existing" ? "existing" : "new")}
					>
						<div className="radios">
							<Radio value="new" label="New voice channel" />
							<Radio value="existing" label="Existing voice channel" />
						</div>
					</Radio.Group>
					{kind === "new" ? (
						<>
							<Select
								label="Category"
								data={data.categories.map((c) => ({
									value: c.id,
									label: c.name,
								}))}
								value={category?.id ?? null}
								onChange={setCategoryId}
								searchable
								nothingFoundMessage="No match."
								error={error(!category, "Choose a category.")}
							/>
							<TextInput
								classNames={fieldClasses}
								label="Hub channel name"
								value={channelName}
								onChange={(e) => setChannelName(e.currentTarget.value)}
								error={error(
									!name,
									`Enter a name of 1 to ${limits.channelName} characters.`,
								)}
							/>
						</>
					) : (
						<Select
							label="Voice channel"
							data={[...groups].map(([group, channels]) => ({
								group,
								items: channels.map((c) => ({ value: c.id, label: c.name })),
							}))}
							value={channel?.id ?? null}
							onChange={setChannelId}
							searchable
							nothingFoundMessage="No match."
							error={error(!channel, "Choose a voice channel.")}
						/>
					)}
					<TextInput
						classNames={fieldClasses}
						label="Base string"
						description={`Names its channels "${baseString.trim() || "Arma Voice"} - 1".`}
						inputWrapperOrder={["label", "input", "error", "description"]}
						value={baseString}
						onChange={(e) => setBaseString(e.currentTarget.value)}
						error={error(
							!base,
							`Enter a base string of 1 to ${limits.baseString} characters.`,
						)}
					/>
				</div>
			</Block>
		</form>
	);
}
