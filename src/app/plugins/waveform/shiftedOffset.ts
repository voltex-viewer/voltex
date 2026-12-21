import { signalShift, type Signal, type WaveformState } from '@voltex-viewer/plugin-api';

/** The view's left edge in pixels, measured from the signal's own time zero */
export function shiftedOffset(signal: Signal, state: WaveformState): number {
    return state.offset - signalShift(signal, state) * state.pxPerSecond;
}
