import { getJson } from '@jadestudios/fetchquest';

/** YouTube's own JSON API, as used by its website and apps. */

export interface InnertubeClient {
	context: Record<string, number | string>;
	userAgent?: string;
}

export const WEB: InnertubeClient = { context: { clientName: 'WEB', clientVersion: '2.20250312.04.00' } };
export const WEB_MUSIC: InnertubeClient = { context: { clientName: 'WEB_REMIX', clientVersion: '1.20250310.01.00' } };

/** Clients that return direct audio URLs, so no player code from YouTube ever has to be executed. */
export const PLAYER_CLIENTS = {
	android: {
		context: {
			clientName: 'ANDROID',
			clientVersion: '20.10.38',
			androidSdkVersion: 30,
			osName: 'Android',
			osVersion: '11',
		},
		userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
	},
	ios: {
		context: {
			clientName: 'IOS',
			clientVersion: '20.10.4',
			deviceMake: 'Apple',
			deviceModel: 'iPhone16,2',
			osName: 'iPhone',
			osVersion: '18.3.2.22D82',
		},
		userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
	},
	'android-vr': {
		context: {
			clientName: 'ANDROID_VR',
			clientVersion: '1.62.27',
			deviceMake: 'Oculus',
			deviceModel: 'Quest 3',
			androidSdkVersion: 32,
			osName: 'Android',
			osVersion: '12L',
		},
		userAgent:
			'com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
	},
} satisfies Record<string, InnertubeClient>;

export type PlayerClientName = keyof typeof PLAYER_CLIENTS;

export async function callInnertube(
	endpoint: 'browse' | 'next' | 'player' | 'search',
	client: InnertubeClient,
	body: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<any> {
	return getJson(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
		method: 'POST',
		allowedHosts: ['www.youtube.com'],
		headers: {
			'content-type': 'application/json',
			...(client.userAgent ? { 'user-agent': client.userAgent } : {}),
		},
		body: JSON.stringify({ context: { client: { hl: 'en', gl: 'US', ...client.context } }, ...body }),
		retries: 1,
		signal,
	});
}

/**
 * Finds every value stored under a key, at any depth. YouTube moves its renderers around often,
 * so matching on their names survives layout changes that fixed paths would not.
 */
export function findAll(root: unknown, key: string): any[] {
	const found: any[] = [];
	const stack: unknown[] = [root];
	while (stack.length > 0) {
		const node = stack.pop();
		if (typeof node !== 'object' || node === null) continue;
		const children: unknown[] = [];
		for (const [name, value] of Object.entries(node)) {
			if (name === key) found.push(value);
			else children.push(value);
		}

		// Reversed so that results keep the order they have in the document
		for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
	}

	return found;
}

/** Reads the text out of either of YouTube's text formats. */
export function textOf(value: any): string {
	return value?.simpleText ?? value?.content ?? value?.runs?.map((run: any) => run.text).join('') ?? '';
}

/** Converts `H:MM:SS` to seconds. Returns 0 for anything else. */
export function parseDuration(text: string): number {
	if (!/^\d+(?::\d{2}){1,2}$/.test(text)) return 0;
	return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}
