import { setTimeout as sleep } from 'node:timers/promises';
import { ensureYtDlp, type InstalledYtDlp } from '@jadestudios/roadie';
import { findYtDlp, setYtDlpPath } from '@jadestudios/tubular';

const CHECK_INTERVAL = 24 * 60 * 60_000;

export interface YtDlpManagerOptions {
	directory?: string | undefined;
	onFailure(error: Error): void;
	onReady(tool: InstalledYtDlp): void;
}

/** Keeps yt-dlp installed and up to date in the background. */
export class YtDlpManager {
	private pending: Promise<void> | undefined;

	public constructor(private readonly options: YtDlpManagerOptions) {
		this.refresh();
		setInterval(() => this.refresh(), CHECK_INTERVAL).unref();
	}

	private refresh(): void {
		this.pending ??= this.update().finally(() => {
			this.pending = undefined;
		});
	}

	private async update(): Promise<void> {
		let tool: InstalledYtDlp;
		try {
			// Listeners are added after the player is created, so give them a chance to hear about this
			await sleep(0);
			tool = await ensureYtDlp({ directory: this.options.directory });
			setYtDlpPath(tool.path);
		} catch (error) {
			this.options.onFailure(error as Error);
			return;
		}

		if (tool.updateError) this.options.onFailure(tool.updateError);
		this.options.onReady(tool);
	}

	/** Waits for yt-dlp while it is being installed, but only if there is no other copy to use. */
	public async whenAvailable(signal: AbortSignal): Promise<void> {
		if (!this.pending || findYtDlp()) return;
		let cancel!: () => void;
		const aborted = new Promise<void>((resolve) => {
			cancel = resolve;
			signal.addEventListener('abort', cancel);
		});
		await Promise.race([this.pending, aborted]);
		signal.removeEventListener('abort', cancel);
		signal.throwIfAborted();
	}
}
