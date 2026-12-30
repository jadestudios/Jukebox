import process from 'node:process';
import { FFmpeg, opus } from '@jadestudios/blender';
import { getMaxProtocolVersion } from '../networking/DAVESession.js';
import { SUPPORTED_ENCRYPTION_MODES } from '../networking/Networking.js';

/**
 * Describes the environment audio is played in. Useful in bug reports.
 */
export function generateDependencyReport(): string {
	let ffmpeg = 'not found';
	try {
		const { version, output } = FFmpeg.getInfo();
		ffmpeg = `${version} (libopus: ${output.includes('--enable-libopus') ? 'yes' : 'no'})`;
	} catch {
		// Reported as not found
	}

	return [
		`- Node.js: ${process.version}`,
		`- Opus: ${opus.OpusStream.type}`,
		`- FFmpeg: ${ffmpeg}`,
		`- DAVE protocol: ${getMaxProtocolVersion()}`,
		`- Encryption: ${SUPPORTED_ENCRYPTION_MODES.join(', ')}`,
	].join('\n');
}
