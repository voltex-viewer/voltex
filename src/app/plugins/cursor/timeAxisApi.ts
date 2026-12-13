export const timeAxisPluginName = '@voltex-viewer/time-axis-plugin';

/** @voltex-viewer/time-axis-plugin's exports */
export interface TimeAxisApi {
    formatTime(seconds: number): string;
    formatDuration(seconds: number): string;
}
