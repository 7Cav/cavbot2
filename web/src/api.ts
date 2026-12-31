import {
	MutationCache,
	QueryClient,
	queryOptions,
} from "@tanstack/react-query";
import { hc, type InferRequestType, type InferResponseType } from "hono/client";
import type { PanelApi } from "../../src/panel/server.ts";
import { hideFailure, PanelError, showFailure } from "./failure.tsx";

const api = hc<PanelApi>("/api");

// A failed page load shows its page with Try again, and a failed mutation a
// toast, so nothing retries on its own. The panel never refetches behind the
// admin's back, as its pages never reloaded themselves, except foxholeQuery
// while it waits on a run, it and joinersQuery while they wait on the member
// list, and recordingsQuery while a recording runs or its files are built.
export const queryClient = new QueryClient({
	mutationCache: new MutationCache({
		onMutate: hideFailure,
		onError: showFailure,
	}),
	defaultOptions: {
		queries: {
			retry: false,
			refetchOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		},
	},
});

async function failed(res: {
	status: number;
	json(): Promise<unknown>;
}): Promise<never> {
	if (res.status !== 401) throw new PanelError(res.status);
	const body = await res.json().catch(() => undefined);
	const cause =
		typeof body === "object" &&
		body !== null &&
		"cause" in body &&
		typeof body.cause === "string"
			? body.cause
			: undefined;
	throw new PanelError(401, cause);
}

export const frameQuery = queryOptions({
	queryKey: ["frame"],
	queryFn: async () => {
		const res = await api.frame.$get();
		return res.ok ? res.json() : failed(res);
	},
	staleTime: Number.POSITIVE_INFINITY,
});

export const sessionQuery = queryOptions({
	queryKey: ["session"],
	queryFn: async () => {
		const res = await api.session.$get();
		return res.ok ? res.json() : failed(res);
	},
});

export const settingsQuery = queryOptions({
	queryKey: ["settings"],
	queryFn: async () => {
		const res = await api.settings.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

export type MetricsReport = InferResponseType<typeof api.metrics.$get, 200>;

export const metricsQuery = queryOptions({
	queryKey: ["metrics"],
	queryFn: async () => {
		const res = await api.metrics.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

export type JoinersReport = InferResponseType<typeof api.joiners.$get, 200>;

// A partial member list answers 503 with its progress, which the page shows
// while it asks again.
export const joinersQuery = (week: string | undefined) =>
	queryOptions({
		queryKey: ["joiners", week],
		queryFn: async () => {
			const res = await api.joiners.$get({ query: { week } });
			return res.status === 200 || res.status === 503
				? res.json()
				: failed(res);
		},
		refetchInterval: ({ state: { data } }) =>
			data && "memberList" in data ? 5000 : false,
	});

export type HubsPage = InferResponseType<typeof api.hubs.$get, 200>;

export const hubsQuery = queryOptions({
	queryKey: ["hubs"],
	queryFn: async () => {
		const res = await api.hubs.$get();
		return res.status === 200 ? res.json() : failed(res);
	},
});

// The page as it stands now. A fetch begun earlier could hold the older page,
// so this one replaces it.
export async function refreshHubs() {
	await queryClient.refetchQueries(
		{ queryKey: hubsQuery.queryKey },
		{ throwOnError: true },
	);
	return queryClient.ensureQueryData(hubsQuery);
}

type HubBody<Call extends "create" | "register" | "update" | "remove"> =
	InferRequestType<(typeof api.hubs)[Call]["$post"]>["json"];

export async function createHub(json: HubBody<"create">) {
	const res = await api.hubs.create.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function registerHub(json: HubBody<"register">) {
	const res = await api.hubs.register.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function updateHub(json: HubBody<"update">) {
	const res = await api.hubs.update.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function removeHub(json: HubBody<"remove">) {
	const res = await api.hubs.remove.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveModeratorRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api.hubs.moderators.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveImmuneRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["immune-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveRecordingRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["recording-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveAoRoles(json: {
	version: number;
	roleIds: string[];
}) {
	const res = await api["ao-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveJoinersGroups(json: {
	version: number;
	groupIds: number[];
}) {
	const res = await api["joiners-groups"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveRankRoles(json: {
	version: number;
	ranks: Record<string, string>;
	discharged: string | null;
	confirmed?: number | null;
}) {
	const res = await api["rank-roles"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

export async function saveFoxholeGroup(json: {
	version: number;
	groupId: number;
}) {
	const res = await api["foxhole-group"].$put({ json });
	if (res.status === 200 || res.status === 409 || res.status === 422)
		return res.json();
	return failed(res);
}

const foxhole = api.foxhole;

export type FoxholePage = InferResponseType<typeof foxhole.$get, 200>;
export type FoxholeWait = InferResponseType<typeof foxhole.$get, 503>;
export type PreviewBody = InferRequestType<
	typeof foxhole.preview.$post
>["json"];
export type Preview = InferResponseType<typeof foxhole.preview.$post, 200>;
export type ActionBody = InferRequestType<typeof foxhole.actions.$post>["json"];

// A partial member list answers 503 with its progress in place of the lists,
// and the page asks again every 5 s. While an action runs, it asks every 3 s.
export const foxholeQuery = queryOptions({
	queryKey: ["foxhole"],
	queryFn: async () => {
		const res = await foxhole.$get();
		return res.status === 200 || res.status === 503 ? res.json() : failed(res);
	},
	refetchInterval: ({ state: { data } }) =>
		data?.running ? 3000 : data && "refused" in data ? 5000 : false,
});

export async function saveFoxholeNote(
	memberId: string,
	json: { before: string; note: string },
) {
	const res = await foxhole.notes[":memberId"].$put({
		param: { memberId },
		json,
	});
	if (
		res.status === 200 ||
		res.status === 409 ||
		res.status === 422 ||
		res.status === 503
	)
		return res.json();
	return failed(res);
}

export async function saveApprovals(json: {
	op: "approve" | "clear";
	memberIds: string[];
}) {
	const res = await foxhole.approvals.$post({ json });
	if (res.status === 200 || res.status === 409 || res.status === 503)
		return res.json();
	return failed(res);
}

export async function previewAction(json: PreviewBody) {
	const res = await foxhole.preview.$post({ json });
	if (res.status === 200 || res.status === 422 || res.status === 503)
		return res.json();
	if (res.status === 502) {
		// A roster that didn't load names its refusal. The forum's own 502 is
		// empty.
		const body = await res.json();
		if ("refused" in body) return body;
	}
	return failed(res);
}

export async function startAction(json: ActionBody) {
	const res = await foxhole.actions.$post({ json });
	if (
		res.status === 200 ||
		res.status === 409 ||
		res.status === 422 ||
		res.status === 503
	)
		return res.json();
	return failed(res);
}

export async function stopAction(reportId: number) {
	const res = await foxhole.stop.$post({ json: { reportId } });
	if (res.status === 200 || res.status === 409) return res.json();
	return failed(res);
}

export type RecordingsPage = InferResponseType<typeof api.recordings.$get>;
export type Recording = RecordingsPage["recordings"][number];

export const recordingsQuery = queryOptions({
	queryKey: ["recordings"],
	queryFn: async () => {
		const res = await api.recordings.$get();
		return res.ok ? res.json() : failed(res);
	},
	// A running recording's files are "building" too.
	refetchInterval: ({ state: { data } }) =>
		data?.recordings.some((r) => r.files === "building") ? 5000 : false,
});

// Puts what a save did to a recording on the page. Without a change, the
// recording is gone. A fetch begun earlier could hold the older page, so it is
// dropped.
export async function showRecording(
	id: number,
	change?: Pick<Recording, "shareKey">,
) {
	const { queryKey } = recordingsQuery;
	await queryClient.cancelQueries({ queryKey });
	queryClient.setQueryData(
		queryKey,
		(page) =>
			page && {
				...page,
				recordings: page.recordings.flatMap((r) =>
					r.id !== id ? [r] : change ? [{ ...r, ...change }] : [],
				),
			},
	);
}

const idOf = (id: number) => ({ param: { id: String(id) } });

// Each call below answers undefined for a recording that is gone. The 404 comes
// from the API's middleware, whose answers the types don't hold.
const gone = ({ status }: { status: number }) => status === 404;

export async function deleteRecording(id: number) {
	const res = await api.recordings[":id"].$delete(idOf(id));
	if (res.status === 200) return res.json();
	return gone(res) ? undefined : failed(res);
}

export async function shareRecording(id: number) {
	const res = await api.recordings[":id"].share.$post(idOf(id));
	if (res.status === 200) return res.json();
	return gone(res) ? undefined : failed(res);
}

export async function unshareRecording(id: number) {
	const res = await api.recordings[":id"].share.$delete(idOf(id));
	if (res.status === 200) return res.json();
	return gone(res) ? undefined : failed(res);
}

// Null when the link is dead.
export const sharedQuery = (key: string) =>
	queryOptions({
		queryKey: ["shared", key],
		queryFn: async () => {
			const res = await api.shared.$get({ query: { key } });
			if (res.status === 200) return res.json();
			return res.status === 404 ? null : failed(res);
		},
	});
