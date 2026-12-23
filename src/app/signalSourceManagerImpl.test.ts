import { describe, it, expect, vi } from 'vitest';
import type { SignalBackend, SignalSource } from '@voltex-viewer/plugin-api';
import { SignalCache } from './signalCache';
import { SignalSourceManagerImpl } from './signalSourceManagerImpl';

const source = (...name: string[]): SignalSource<SignalBackend> => ({ name, signal: () => Promise.reject(new Error('not loaded')) });

function setup(...sources: SignalSource<SignalBackend>[]) {
    const manager = new SignalSourceManagerImpl(new SignalCache(() => {}));
    manager.add(sources);
    const removed: SignalSource[][] = [];
    manager.changed(event => removed.push(event.removed));
    return { manager, removed };
}

describe('SignalSourceManagerImpl.remove', () => {
    it('removes sources given as they were added or as they are listed', () => {
        const [a, b, c] = [source('file', 'a'), source('file', 'b'), source('file', 'c')];
        const { manager, removed } = setup(a, b, c);
        const [listedA, listedB, listedC] = manager.available;
        manager.remove([a, listedC]);
        expect(manager.available).toEqual([listedB]);
        expect(removed).toEqual([[listedA, listedC]]);
    });

    it('keeps other sources with the same name', () => {
        const { manager } = setup(source('file', 'a'), source('file', 'a'));
        const [first, second] = manager.available;
        manager.remove([first]);
        expect(manager.available).toHaveLength(1);
        expect(manager.available[0]).toBe(second);
    });

    it('tells each removed source, even if one throws', () => {
        const told: string[] = [];
        const [a, b, c] = ['a', 'b', 'c'].map(name => ({
            ...source('file', name),
            onRemoved: () => {
                told.push(name);
                if (name === 'a') {
                    throw new Error('failed');
                }
            },
        }));
        const { manager } = setup(a, b, c);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        manager.remove([a, manager.available[1]]);
        manager.remove([a]);
        expect(told).toEqual(['a', 'b']);
        expect(logged).toHaveBeenCalledTimes(1);
        logged.mockRestore();
    });

    it('does nothing for sources that are not there', () => {
        const { manager, removed } = setup(source('file', 'a'));
        manager.remove([source('file', 'b')]);
        expect(manager.available).toHaveLength(1);
        expect(removed).toEqual([]);
    });
});
