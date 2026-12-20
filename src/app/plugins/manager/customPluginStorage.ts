import type { PackagedPluginModule } from '../../pluginManager';
import type { PluginMetadata } from '@voltex-viewer/plugin-api';
import JSZip from 'jszip';

interface VxpkgManifest extends PluginMetadata {
    voltexApiVersion: string;
    main: string;
}

export interface PluginPackage {
    manifest: VxpkgManifest;
    code: string;
    vxpkg: Uint8Array;
}

interface SavedPlugin {
    pkg: PluginPackage;
    /** Undefined if the plugin was installed from a file */
    registry: string | undefined;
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

    async savePlugin(pkg: PluginPackage, registry: string | undefined): Promise<void> {
        const dir = await this.ensureStorageDir();
        const fileName = this.fileName(pkg.manifest.name);
        await this.writeFile(dir, this.registryFileName(fileName), registry ?? '');
        await this.writeFile(dir, fileName, pkg.vxpkg as Uint8Array<ArrayBuffer>);
    }

    private async writeFile(dir: FileSystemDirectoryHandle, name: string, content: Uint8Array<ArrayBuffer> | string): Promise<void> {
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
    }

    private async readRegistry(dir: FileSystemDirectoryHandle, fileName: string): Promise<string | undefined> {
        try {
            const handle = await dir.getFileHandle(this.registryFileName(fileName));
            return await (await handle.getFile()).text() || undefined;
        } catch {
            // Plugins saved by older versions of voltex don't have this file
            return undefined;
        }
    }

    async getAllPlugins(): Promise<Map<string, SavedPlugin>> {
        const plugins = new Map<string, SavedPlugin>();
        try {
            const dir = await this.ensureStorageDir();
            for await (const entry of dir.values()) {
                if (entry.kind !== 'file' || !entry.name.endsWith('.vxpkg')) continue;
                try {
                    const file = await entry.getFile();
                    const pkg = await CustomPluginStorage.parsePackage(new Uint8Array(await file.arrayBuffer()));
                    plugins.set(pkg.manifest.name, { pkg, registry: await this.readRegistry(dir, entry.name) });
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
            const fileName = this.fileName(name);
            await dir.removeEntry(fileName);
            await dir.removeEntry(this.registryFileName(fileName));
            return true;
        } catch {
            return false;
        }
    }

    private fileName(name: string): string {
        return `${name.replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.vxpkg`;
    }

    private registryFileName(packageFileName: string): string {
        return packageFileName.replace(/\.vxpkg$/, '.registry');
    }

    static async parsePackage(vxpkg: Uint8Array): Promise<PluginPackage> {
        const zip = await JSZip.loadAsync(vxpkg);

        // Read manifest.json
        const manifestFile = zip.file('manifest.json');
        if (!manifestFile) {
            throw new Error('Invalid .vxpkg file: manifest.json not found');
        }

        const manifestText = await manifestFile.async('text');
        const manifest: VxpkgManifest = JSON.parse(manifestText);

        // Validate manifest
        if (!manifest.name || !manifest.version || !manifest.main || !manifest.voltexApiVersion) {
            throw new Error('Invalid manifest.json: missing required fields (name, version, main, voltexApiVersion)');
        }
        const dependencies: unknown = manifest.dependencies;
        if (dependencies !== undefined && (typeof dependencies !== 'object' || dependencies === null || Array.isArray(dependencies)
            || Object.values(dependencies).some(range => typeof range !== 'string'))) {
            throw new Error('Invalid manifest.json: dependencies must map plugin names to version ranges');
        }

        // Read main plugin file
        const mainFile = zip.file(manifest.main);
        if (!mainFile) {
            throw new Error(`Invalid .vxpkg file: main file "${manifest.main}" not found`);
        }

        const code = await mainFile.async('text');

        return { manifest, code, vxpkg };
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
