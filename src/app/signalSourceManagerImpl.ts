import type { SignalBackend, SignalSource, SignalSourceManager, SignalsAvailableChangedEvent } from '@voltex-viewer/plugin-api';
import { bigPush } from './bigPush';
import type { SignalCache } from './signalCache';

export class SignalSourceManagerImpl implements SignalSourceManager {
    private internalAvailable: SignalSource[] = [];
    private callbacks: ((event: SignalsAvailableChangedEvent) => void)[] = [];

    constructor(private readonly cache: SignalCache) {}

    wrap(sources: SignalSource<SignalBackend>[]): SignalSource[] {
        return sources.map(source => this.cache.source(source));
    }

    get available(): SignalSource[] {
        return [...this.internalAvailable];
    }

    changed(callback: (event: SignalsAvailableChangedEvent) => void): void {
        this.callbacks.push(callback);
    }

    add(sources: SignalSource<SignalBackend>[]): void {
        if (sources.length === 0) return;
        const signals = this.wrap(sources);
        
        bigPush(this.internalAvailable, signals);
        
        const event: SignalsAvailableChangedEvent = {
            added: [...signals],
            removed: []
        };
        
        this.notifyCallbacks(event);
    }

    remove(signals: SignalSource<SignalBackend>[]): void {
        if (signals.length === 0) return;
        
        const removing = new Set(this.wrap(signals));
        const removedSignals = this.internalAvailable.filter(signal => removing.has(signal));
        
        if (removedSignals.length > 0) {
            this.internalAvailable = this.internalAvailable.filter(signal => !removing.has(signal));
            const event: SignalsAvailableChangedEvent = {
                added: [],
                removed: removedSignals
            };
            
            this.notifyCallbacks(event);
            for (const source of removedSignals) {
                try {
                    source.onRemoved?.();
                } catch (error) {
                    console.error(`Error in onRemoved of signal source ${source.name.join('|')}:`, error);
                }
            }
        }
    }

    private notifyCallbacks(event: SignalsAvailableChangedEvent): void {
        for (const callback of this.callbacks) {
            try {
                callback(event);
            } catch (error) {
                console.error('Error in signal source change callback:', error);
            }
        }
    }
}
