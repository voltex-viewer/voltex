import { type PluginContext } from '@voltex-viewer/plugin-api';
import * as t from 'io-ts';
import { TimeAxisRenderObject } from './timeAxisRenderObject';
import { GridRenderObject } from './gridRenderObject';
import { formatInstant, resolveZone } from './timeTicks';

const configSchema = t.type({
    /** IANA time zone name used for real-time display, or 'local' for the browser's zone */
    timeZone: t.string,
});

export type TimeAxisConfig = t.TypeOf<typeof configSchema>;

export interface TimeAxisApi {
    formatTime(seconds: number): string;
    formatDuration(seconds: number): string;
}

export default (context: PluginContext): TimeAxisApi => {
    const config: TimeAxisConfig = context.loadConfig(configSchema, { timeZone: 'local' });
    context.onConfigChanged(() => context.requestRender());

    const timeAxisRow = context.spliceRows([], [{ index: 0, row: { height: TimeAxisRenderObject.getAxisHeight() } }])[0];
    new TimeAxisRenderObject(timeAxisRow.mainArea, config);
    context.onDisabled(() => context.spliceRows([timeAxisRow], []));

    // Add grid render object to new rows
    context.onRowsChanged((event) => {
        for (const row of event.added) {
            if (row != timeAxisRow) {
                new GridRenderObject(row.mainArea, config);
            }
        }
    });

    return {
        formatTime: seconds => context.state.timeMode === 'realtime'
            ? formatInstant(context.state.referenceWallTime + seconds, resolveZone(config.timeZone))
            : seconds.toFixed(6),
        formatDuration: seconds => (seconds >= 0 ? '+' : '') + seconds.toFixed(6),
    };
}
