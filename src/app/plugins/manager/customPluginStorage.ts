import type { PackagedPluginModule } from '../../pluginManager';
import { VxpkgLoader, type VxpkgContents } from './vxpkgLoader';

export interface PluginPackage extends VxpkgContents {
    vxpkg: Uint8Array;
}

export class CustomPluginStorage {
    private static storageDir = 'custom-plugins';
    private root: FileSystemDirectoryHandle | null = null;

    async initialize(): Promise<void> {
        if (typeof navigator.storage?.getDirectory === 'undefined') {
            throw new Error('OPFS not supported in this environment');
        }
        this.root = await navigator.storage.getDirectory();
    }

    private async ensureStorageDir(): Promise<FileSystemDirectoryHandle> {
        if (!this.root) {
            await this.initialize();
        }
        return await this.root!.getDirectoryHandle(CustomPluginStorage.storageDir, { create: true });
    }

    async savePlugin(pkg: PluginPackage): Promise<void> {
        const dir = await this.ensureStorageDir();
        const handle = await dir.getFileHandle(this.fileName(pkg.manifest.name), { create: true });
        const writable = await handle.createWritable();
        await writable.write(pkg.vxpkg as Uint8Array<ArrayBuffer>);
        await writable.close();
    }

    async getAllPlugins(): Promise<Map<string, PluginPackage>> {
        const plugins = new Map<string, PluginPackage>();
        try {
            const dir = await this.ensureStorageDir();
            for await (const entry of dir.values()) {
                if (entry.kind !== 'file' || !entry.name.endsWith('.vxpkg')) continue;
                try {
                    const file = await entry.getFile();
                    const pkg = await CustomPluginStorage.parsePackage(new Uint8Array(await file.arrayBuffer()));
                    plugins.set(pkg.manifest.name, pkg);
                } catch (error) {
                    console.error(`Failed to load custom plugin from ${entry.name}:`, error);
                }
            }
        } catch (error) {
            console.error('Failed to load custom plugins:', error);
        }
        return plugins;
    }

    async deletePlugin(name: string): Promise<boolean> {
        try {
            const dir = await this.ensureStorageDir();
            await dir.removeEntry(this.fileName(name));
            return true;
        } catch {
            return false;
        }
    }

    private fileName(name: string): string {
        return `${name.replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.vxpkg`;
    }

    static async parsePackage(vxpkg: Uint8Array): Promise<PluginPackage> {
        return { ...(await VxpkgLoader.loadFromFile(new Blob([vxpkg as Uint8Array<ArrayBuffer>]))), vxpkg };
    }

    static async loadPluginModule(pkg: PluginPackage): Promise<PackagedPluginModule> {
        return {
            plugin: await CustomPluginStorage.importPlugin(pkg.code),
            metadata: pkg.manifest,
            readPackage: async () => pkg.vxpkg,
        };
    }

    private static async importPlugin(code: string): Promise<PackagedPluginModule['plugin']> {
        const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        try {
            const pluginFunc = (await import(/* @vite-ignore */ url)).default;
            if (typeof pluginFunc !== 'function') {
                throw new Error('Plugin does not export a default function');
            }
            return pluginFunc;
        } finally {
            URL.revokeObjectURL(url);
        }
    }
}
