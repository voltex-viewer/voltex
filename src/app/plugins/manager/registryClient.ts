import * as t from 'io-ts';
import { isRight } from 'fp-ts/Either';
import { supportsApi } from '../../pluginDependencies';
import { CustomPluginStorage, type PluginPackage } from './customPluginStorage';

const registryEntrySchema = t.intersection([
    t.type({ name: t.string, version: t.string, integrity: t.string, voltexApiVersion: t.string }),
    t.partial({ displayName: t.string, description: t.string }),
]);

const registryIndexSchema = t.type({ plugins: t.array(registryEntrySchema) });

export type RegistryEntry = t.TypeOf<typeof registryEntrySchema>;

export interface Registry {
    url: string;
    plugins: RegistryEntry[];
}

const packageName = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** Returns the full URL, with a slash at the end of the path. Throws if the URL isn't valid */
function normalizeRegistryUrl(url: string, base?: URL): string {
    const normalized = new URL(url, base);
    if (!normalized.pathname.endsWith('/')) normalized.pathname += '/';
    return normalized.href;
}

/** Returns an empty list if the site doesn't have a valid registries.json */
async function fetchSiteRegistries(): Promise<string[]> {
    const file = new URL('registries.json', document.baseURI);
    let urls: unknown;
    try {
        const response = await fetch(file, { cache: 'no-cache' });
        if (!response.ok) return [];
        urls = await response.json();
    } catch {
        // No registries.json, or the server sent back the HTML page instead of a 404
        return [];
    }
    if (!t.array(t.string).is(urls) || !urls.every(url => URL.canParse(url, file))) {
        console.error(`${file}: expected an array of registry URLs`);
        return [];
    }
    return urls.map(url => normalizeRegistryUrl(url, file));
}

/** Throws if the registry can't be reached or its index.json isn't valid */
async function fetchRegistry(url: string): Promise<Registry> {
    const response = await fetch(new URL('index.json', url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const decoded = registryIndexSchema.decode(await response.json());
    if (!isRight(decoded)) throw new Error('index.json is not a valid registry index');
    // A name containing ".." could make the package URL point somewhere else
    const plugins = decoded.right.plugins.filter(p => packageName.test(p.name));
    return { url, plugins };
}

export async function fetchRegistries(userRegistries: string[]): Promise<{ registries: Registry[]; errors: Map<string, string> }> {
    const siteUrls = await fetchSiteRegistries();
    // Keep invalid URLs, so that the user sees an error for them
    const userUrls = userRegistries.map(url => URL.canParse(url) ? normalizeRegistryUrl(url) : url);
    const urls = [...new Set([...siteUrls, ...userUrls])];
    const results = await Promise.allSettled(urls.map(fetchRegistry));
    const registries: Registry[] = [];
    const errors = new Map<string, string>();
    results.forEach((result, i) => {
        if (result.status === 'fulfilled') {
            registries.push(result.value);
        } else {
            const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
            console.error(`Couldn't load the registry ${urls[i]}:`, result.reason);
            errors.set(urls[i], message);
        }
    });
    return { registries, errors };
}

async function integrityOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const base64 = btoa(String.fromCharCode(...digest));
    return `sha256-${base64.replaceAll('+', '-').replaceAll('/', '_').replace('=', '')}`;
}

export async function download(registry: string, entry: RegistryEntry): Promise<PluginPackage> {
    const url = new URL(`packages/${entry.name}/${entry.integrity}.vxpkg`, registry);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // We check this ourselves because fetch skips the check if it doesn't understand the integrity value
    const integrity = await integrityOf(bytes);
    if (integrity !== entry.integrity) throw new Error(`${url} has integrity ${integrity} instead of ${entry.integrity}`);
    const pkg = await CustomPluginStorage.parsePackage(bytes);
    const { name, version, voltexApiVersion } = pkg.manifest;
    if (name !== entry.name || version !== entry.version) {
        throw new Error(`${url} contains ${name} ${version} instead of ${entry.name} ${entry.version}`);
    }
    if (!supportsApi(voltexApiVersion)) {
        throw new Error(`${entry.displayName ?? name} ${version} needs plugin API ${voltexApiVersion}, but this version of voltex has ${__PLUGIN_API_VERSION__}`);
    }
    return pkg;
}
