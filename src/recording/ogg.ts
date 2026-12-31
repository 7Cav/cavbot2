import { createReadStream } from "node:fs";

// The Ogg container (RFC 3533) holding Opus packets (RFC 7845). Positions
// count samples at 48 kHz, Opus's own clock.

export const sampleRate = 48_000;
// Discord's silence packet, 20 ms long.
export const silence = Buffer.from([0xf8, 0xff, 0xfe]);
export const silenceSamples = 960;
// The samples a player skips at a track's start while it settles.
export const preSkip = 3840;

const headerSize = 27;
const maxSegments = 255;
const firstPage = 2;
const lastPage = 4;

// Ogg's CRC-32 is not reflected, so zlib's does not fit.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
	let crc = i << 24;
	for (let bit = 0; bit < 8; bit++)
		crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
	return crc;
});

function checksum(page: Buffer) {
	let crc = 0;
	for (const byte of page)
		crc = (crc << 8) ^ (crcTable[(crc >>> 24) ^ byte] ?? 0);
	return crc >>> 0;
}

const segmentsOf = (packet: Buffer) => [
	...Array<number>(Math.floor(packet.length / 255)).fill(255),
	packet.length % 255,
];

export function writePage(page: {
	stream: number;
	number: number;
	position: number;
	packets: readonly Buffer[];
	flags?: number;
}) {
	const segments = page.packets.flatMap(segmentsOf);
	const header = Buffer.alloc(headerSize + segments.length);
	header.write("OggS");
	header.writeUInt8(page.flags ?? 0, 5);
	header.writeBigUInt64LE(BigInt(page.position), 6);
	header.writeUInt32LE(page.stream, 14);
	header.writeUInt32LE(page.number, 18);
	header.writeUInt8(segments.length, headerSize - 1);
	header.set(segments, headerSize);
	const bytes = Buffer.concat([header, ...page.packets]);
	bytes.writeUInt32LE(checksum(bytes), 22);
	return bytes;
}

// Reads a file of one-packet pages. A crash can cut the last page short, so
// the read ends at the last whole one.
export async function* readPages(path: string) {
	let rest = Buffer.alloc(0);
	for await (const chunk of createReadStream(path)) {
		rest = Buffer.concat([rest, chunk]);
		let at = 0;
		while (rest.length >= at + headerSize) {
			if (rest.toString("latin1", at, at + 4) !== "OggS") return;
			const body = at + headerSize + rest.readUInt8(at + headerSize - 1);
			if (rest.length < body) break;
			const end = rest
				.subarray(at + headerSize, body)
				.reduce((sum, size) => sum + size, body);
			if (rest.length < end) break;
			yield {
				stream: rest.readUInt32LE(at + 14),
				position: Number(rest.readBigUInt64LE(at + 6)),
				packet: rest.subarray(body, end),
			};
			at = end;
		}
		rest = rest.subarray(at);
	}
}

// Gathers one track's packets into pages of up to a second.
export function oggOpusTrack() {
	const perPage = 50;
	let number = 0;
	let packets: Buffer[] = [];
	let segments = 0;
	let position = 0;

	const page = (flags = 0) => {
		const bytes = writePage({
			stream: 1,
			number: number++,
			position,
			packets,
			flags,
		});
		packets = [];
		segments = 0;
		return bytes;
	};
	const header = (packet: Buffer, flags?: number) => {
		packets = [packet];
		return page(flags);
	};

	const head = Buffer.alloc(19);
	head.write("OpusHead");
	head.writeUInt8(1, 8); // version
	head.writeUInt8(2, 9); // channels
	head.writeUInt16LE(preSkip, 10);
	head.writeUInt32LE(sampleRate, 12);
	const tags = Buffer.alloc(22);
	tags.write("OpusTags");
	tags.writeUInt32LE(6, 8);
	tags.write("cavbot", 12);

	return {
		headers: () => Buffer.concat([header(head, firstPage), header(tags)]),
		get position() {
			return position;
		},
		// Returns the page the packet pushed out, if it did.
		add(packet: Buffer) {
			const size = Math.floor(packet.length / 255) + 1;
			const full =
				packets.length === perPage || segments + size > maxSegments
					? page()
					: undefined;
			packets.push(packet);
			segments += size;
			position += packetSamples(packet);
			return full;
		},
		end: () => page(lastPage),
	};
}

// An Opus packet's length, from its first bytes (RFC 6716, section 3.1).
export function packetSamples(packet: Buffer) {
	const [toc = 0, count = 0] = packet;
	const config = toc >> 3;
	const frame =
		config < 12
			? [480, 960, 1920, 2880][config & 3]
			: config < 16
				? [480, 960][config & 1]
				: [120, 240, 480, 960][config & 3];
	const frames = [1, 2, 2, count & 63][toc & 3];
	return (frame ?? 0) * (frames ?? 0);
}
