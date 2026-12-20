import { getAvailablePlugins } from '..';
import type { PluginContext, SidebarEntryArgs } from '@voltex-viewer/plugin-api';
import type { PluginManager } from '../../pluginManager';
import { supportsApi } from '../../pluginDependencies';
import { ConfigUIGenerator } from './configUIGenerator';
import * as t from 'io-ts';
import { CustomPluginStorage, type PluginPackage } from './customPluginStorage';
import { download, fetchRegistries, type Registry, type RegistryEntry } from './registryClient';
import './pluginManager.css';

const pluginManagerConfigSchema = t.type({
    enabledPlugins: t.record(t.string, t.boolean),
    registries: t.array(t.string),
});

type PluginManagerConfig = t.TypeOf<typeof pluginManagerConfigSchema>;

interface Update {
    registry: Registry;
    entry: RegistryEntry;
}

type Tab = 'installed' | 'browse';

let pluginManager: PluginManager | undefined;
let sidebarContainer: HTMLElement | undefined;
let context: PluginContext | undefined;
let config: PluginManagerConfig;
let customPluginStorage: CustomPluginStorage;
/** The registry URL for each installed plugin, or undefined if it was installed from a file */
const customPlugins = new Map<string, string | undefined>();
const availableUpdates = new Map<string, Update>();
let registries: Registry[] = [];
let registryErrors = new Map<string, string>();
let currentTab: Tab = 'installed';
let currentlyDisplayedPluginName: string | null = null;

export default (pluginContext: PluginContext): void => {
    context = pluginContext;
    
    config = context.loadConfig(pluginManagerConfigSchema, {
        enabledPlugins: {
            '@voltex-viewer/fps-plugin': false,
            '@voltex-viewer/demo-signals-plugin': false,
            '@voltex-viewer/profiler-plugin': false,
            '@voltex-viewer/mdf-block-viewer-plugin': false,
        },
        registries: [],
    });

    customPluginStorage = new CustomPluginStorage();
    
    // Register file handler for .vxpkg files
    context.registerFileOpenHandler({
        extensions: ['.vxpkg'],
        description: 'Voltex Plugin Package',
        mimeType: 'application/zip',
        handler: async (file: File) => {
            await handleVxpkgUpload(file);
            return [];
        }
    });
    
    const sidebarEntry: SidebarEntryArgs = {
        title: 'Plugin Manager',
        iconHtml: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" title="Plugin Manager">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <path d="M9 12l2 2 4-4"/>
            <circle cx="12" cy="12" r="2"/>
        </svg>`,
        renderContent: renderContent
    };
    
    context.addSidebarEntry(sidebarEntry);
}

export async function setPluginManager(manager: PluginManager): Promise<void> {
    pluginManager = manager;
    
    // Load custom plugins from OPFS, then restore states
    await loadCustomPlugins();

    // Register all available plugins with the plugin manager
    const availablePlugins = getAvailablePlugins();
    for (const plugin of availablePlugins) {
        pluginManager.registerPluginType(plugin);
    }
    
    // Apply saved plugin states from config (after custom plugins are loaded)
    await restorePluginStates();
    
    refreshPluginList();
    
    void checkForUpdates();

    // Listen for config changes to update the currently displayed config view
    pluginManager.getConfigManager().onConfigChanged((pluginName) => {
        if (currentlyDisplayedPluginName === pluginName && sidebarContainer && pluginManager) {
            const configContent = sidebarContainer.querySelector('#config-content') as HTMLElement;
            const configUI = configContent?.querySelector('.config-ui-root') as HTMLElement;
            const configSchema = pluginManager.getConfigManager().getConfigSchema(pluginName);
            
            if (configUI && configSchema) {
                ConfigUIGenerator.updateConfigUI(configUI, configSchema);
            }
        }
    });
}

async function loadCustomPlugins(): Promise<void> {
    if (!pluginManager || !customPluginStorage) return;
    
    for (const [name, { pkg, registry }] of await customPluginStorage.getAllPlugins()) {
        try {
            const pluginModule = await CustomPluginStorage.loadPluginModule(pkg);
            pluginManager.registerPluginType(pluginModule);
            customPlugins.set(name, registry);
        } catch (error) {
            console.error(`Failed to load custom plugin ${name}:`, error);
        }
    }
}

async function checkForUpdates(): Promise<void> {
    if (!pluginManager) return;
    ({ registries, errors: registryErrors } = await fetchRegistries(config.registries));
    availableUpdates.clear();

    for (const { metadata } of pluginManager.getAvailablePlugins()) {
        const registry = registries.find(r => r.url === customPlugins.get(metadata.name));
        const entry = registry?.plugins.find(p => p.name === metadata.name);
        // This includes older versions, in case a registry needs to undo a bad release
        if (registry && entry && entry.version !== metadata.version && supportsApi(entry.voltexApiVersion)) {
            availableUpdates.set(metadata.name, { registry, entry });
        }
    }

    refreshPluginList();
}

async function installPackage(pkg: PluginPackage, registry: string | undefined, enable: boolean): Promise<void> {
    if (!pluginManager) return;
    const name = pkg.manifest.name;
    const pluginModule = await CustomPluginStorage.loadPluginModule(pkg);

    await uninstallPlugin(name);
    try {
        pluginManager.registerPluginType(pluginModule);
        if (enable) {
            await pluginManager.enablePlugin(pluginModule);
        }
        await customPluginStorage.savePlugin(pkg, registry);
        customPlugins.set(name, registry);
        savePluginState(name, enable);
    } catch (error) {
        await uninstallPlugin(name);
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message}\n\nThe plugin has been uninstalled.`, { cause: error });
    }
}

async function installFromRegistry(registry: Registry, entry: RegistryEntry): Promise<void> {
    try {
        const pkg = await download(registry.url, entry);
        const isNew = !customPlugins.has(entry.name);
        if (isNew) {
            const { name, displayName, version, author } = pkg.manifest;
            const source = `${author ? ` by ${author}` : ''}, from ${new URL(registry.url).host}`;
            if (!confirm(`Install ${displayName ?? name} ${version}${source}?\n\nPlugins run with full access to voltex and your data. Only install plugins you trust.`)) return;
        }
        await installPackage(pkg, registry.url, isNew || (config.enabledPlugins[entry.name] ?? true));
    } catch (error) {
        console.error(`Couldn't install ${entry.name}:`, error);
        alert(`Couldn't install ${entry.displayName ?? entry.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
    refreshPluginList();
    context?.requestRender();
}

async function updatePlugin(name: string): Promise<void> {
    const update = availableUpdates.get(name);
    if (update) await installFromRegistry(update.registry, update.entry);
}

async function updateAll(): Promise<void> {
    for (const name of [...availableUpdates.keys()]) {
        await updatePlugin(name);
    }
}

async function handleVxpkgUpload(file: File): Promise<void> {
    try {
        const pkg = await CustomPluginStorage.parsePackage(new Uint8Array(await file.arrayBuffer()));
        const { name, version, voltexApiVersion } = pkg.manifest;
        if (!supportsApi(voltexApiVersion)
            && !confirm(`${name} ${version} needs plugin API ${voltexApiVersion}, but this version of voltex has ${__PLUGIN_API_VERSION__}, so it may not work. Install it anyway?`)) {
            return;
        }
        await installPackage(pkg, undefined, true);
    } catch (error) {
        console.error('Failed to upload plugin:', error);
        alert(`Failed to upload plugin: ${error instanceof Error ? error.message : String(error)}`);
    }
    refreshPluginList();
    context?.requestRender();
}

async function uninstallPlugin(pluginName: string): Promise<void> {
    if (!pluginManager || !customPluginStorage) return;
    
    // Disable the plugin first
    const enabledPlugin = pluginManager.getPlugins().find(p => p.metadata.name === pluginName);
    if (enabledPlugin) {
        pluginManager.disablePlugin(enabledPlugin);
    }
    
    // Unregister the plugin type from available plugins
    pluginManager.unregisterPluginType(pluginName);
    
    // Delete from OPFS
    await customPluginStorage.deletePlugin(pluginName);
    customPlugins.delete(pluginName);
    availableUpdates.delete(pluginName);
    
    // Remove from config
    delete config.enabledPlugins[pluginName];
    pluginManager.getConfigManager().updateConfig('@voltex-viewer/manager-plugin', config);
    
    refreshPluginList();
    context?.requestRender();
}

async function restorePluginStates() {
    if (!pluginManager || !config) return;
    
    for (const pluginModule of pluginManager.getAvailablePlugins()) {
        const pluginName = pluginModule.metadata.name;
        if (config.enabledPlugins[pluginName] ?? true) {
            try {
                await pluginManager.enablePlugin(pluginModule);
            } catch (error) {
                console.error(`Couldn't enable ${pluginName}:`, error);
            }
        }
    }
}

function savePluginState(pluginName: string, enabled: boolean): void {
    if (!config || !pluginManager) return;
    
    config.enabledPlugins[pluginName] = enabled;
    pluginManager.getConfigManager().updateConfig('@voltex-viewer/manager-plugin', config);
}

function renderContent(): HTMLElement {
    const container = document.createElement('div');
    container.className = 'plugin-manager';
    container.innerHTML = `
        <div class="list-view" id="list-view">
            <div class="tabs">
                <button class="tab active" data-tab="installed">Installed</button>
                <button class="tab" data-tab="browse">Browse</button>
                <button class="refresh-button" title="Refresh">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/>
                        <path d="M21 3v5h-5"/>
                    </svg>
                </button>
            </div>
            <div class="search-container">
                <div class="search-icon">
                    <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                        <circle cx="6" cy="6" r="3" stroke="#6b7280" stroke-width="1.5" fill="none"/>
                        <line x1="8.5" y1="8.5" x2="12" y2="12" stroke="#6b7280" stroke-width="1.5" stroke-linecap="round"/>
                    </svg>
                </div>
                <input type="text" id="plugin-search" placeholder="Search plugins..." class="search-input">
            </div>
            <div id="plugin-list" class="tab-list" data-tab="installed"></div>
            <div id="browse-list" class="tab-list hidden" data-tab="browse"></div>
        </div>
        <div class="config-view" id="config-view">
            <div class="config-header">
                <div class="config-title" id="config-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="15,18 9,12 15,6"></polyline>
                    </svg>
                    <span id="config-plugin-name"></span>
                </div>
                <div class="toggle-switch" id="config-toggle">
                </div>
            </div>
            <div id="config-content">
            </div>
        </div>
    `;

    sidebarContainer = container;
    refreshPluginList();

    for (const tab of container.querySelectorAll<HTMLElement>('.tab')) {
        tab.addEventListener('click', () => showTab(tab.dataset.tab as Tab));
    }

    const refreshButton = container.querySelector('.refresh-button') as HTMLButtonElement;
    refreshButton.addEventListener('click', async () => {
        refreshButton.disabled = true;
        await checkForUpdates();
        refreshButton.disabled = false;
    });

    const searchInput = container.querySelector('#plugin-search') as HTMLInputElement;
    searchInput.addEventListener('input', (e) => {
        const searchTerm = (e.target as HTMLInputElement).value.toLowerCase();
        filterPlugins(searchTerm);
    });

    const backButton = container.querySelector('#config-title') as HTMLElement;
    backButton.addEventListener('click', () => {
        showListView();
    });

    return container;
}

async function togglePlugin(pluginName: string) {
    if (!pluginManager) return;
    
    const currentEnabledPlugin = pluginManager.getPlugins().find(p => p.metadata.name === pluginName);
    const currentIsEnabled = !!currentEnabledPlugin;
    
    if (currentIsEnabled && currentEnabledPlugin) {
        pluginManager.disablePlugin(currentEnabledPlugin);
        savePluginState(pluginName, false);
    } else {
        const pluginModule = pluginManager.getAvailablePlugins().find(p => p.metadata.name === pluginName);
        if (pluginModule) {
            try {
                await pluginManager.enablePlugin(pluginModule);
                savePluginState(pluginName, true);
            } catch (error) {
                alert(`Couldn't enable ${pluginName}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
    refreshPluginList();
    if (context) {
        context.requestRender();
    }
}

function renderPluginList(): void {
    if (!pluginManager || !sidebarContainer) return;

    const pluginListContainer = sidebarContainer.querySelector('#plugin-list');
    if (!pluginListContainer) return;

    pluginListContainer.innerHTML = '';

    if (availableUpdates.size > 0) {
        const updateAllButton = smallButton('Update all', updateAll);
        pluginListContainer.appendChild(updateAllButton);
    }

    const plugins = pluginManager.getAvailablePlugins().sort((a, b) =>
        Number(availableUpdates.has(b.metadata.name)) - Number(availableUpdates.has(a.metadata.name))
        || (a.metadata.displayName || a.metadata.name).localeCompare(b.metadata.displayName || b.metadata.name));
    for (const pluginModule of plugins) {
        const isPluginManager = pluginModule.metadata.name === '@voltex-viewer/manager-plugin';
        const isVoltexCore = pluginModule.metadata.name === '@voltex-viewer/voltex';
        const canBeToggled = !isPluginManager && !isVoltexCore;
        const enabledPlugin = pluginManager!.getPlugins().find(p => p.metadata.name === pluginModule.metadata.name);
        const isEnabled = !!enabledPlugin;
        const hasConfig = pluginManager!.getConfigManager().hasConfig(pluginModule.metadata.name);
        const isCustomPlugin = customPlugins.has(pluginModule.metadata.name);
        const displayName = pluginModule.metadata.displayName || pluginModule.metadata.name;
        const update = availableUpdates.get(pluginModule.metadata.name);
        
        const actions: HTMLElement[] = [];

        if (update) {
            const updateIcon = document.createElement('div');
            updateIcon.className = 'update-icon';
            updateIcon.setAttribute('title', `Update available: v${update.entry.version}`);
            updateIcon.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" stroke="none"><path d="M8 1c.55 0 1 .45 1 1v5.59l1.29-1.29a1 1 0 111.41 1.41l-3 3a1 1 0 01-1.41 0l-3-3a1 1 0 111.41-1.41L7 7.59V2c0-.55.45-1 1-1z"/><rect x="2" y="11" width="12" height="3" rx="1.5"/></svg>`;
            updateIcon.addEventListener('click', () => updatePlugin(pluginModule.metadata.name));
            actions.push(updateIcon);
        }

        if (hasConfig || isCustomPlugin) {
            const configButton = document.createElement('div');
            configButton.className = 'config-button';
            configButton.setAttribute('title', 'Configure plugin');
            configButton.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z M12 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>`;
            configButton.addEventListener('click', () => {
                showConfigView(pluginModule.metadata.name);
            });
            actions.push(configButton);
        }

        if (canBeToggled) {
            const toggleSwitch = document.createElement('div');
            toggleSwitch.className = `toggle-switch${isEnabled ? ' enabled' : ''}`;
            toggleSwitch.addEventListener('click', () => togglePlugin(pluginModule.metadata.name));
            actions.push(toggleSwitch);
        } else {
            const spacer = document.createElement('div');
            spacer.style.width = '40px';
            actions.push(spacer);
        }

        const row = pluginRow(`${pluginModule.metadata.name} ${displayName}`);
        row.classList.add('installed-row');
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'row-actions';
        actionsDiv.append(...actions);
        row.append(textLine('row-title', displayName), actionsDiv);
        pluginListContainer.appendChild(row);
    }
}

function filterPlugins(searchTerm: string): void {
    if (!sidebarContainer) return;

    const pluginItems = sidebarContainer.querySelectorAll('.plugin-item');
    
    for (const item of pluginItems) {
        const pluginName = item.getAttribute('data-plugin-name') || '';
        const shouldShow = pluginName.includes(searchTerm);
        (item as HTMLElement).style.display = shouldShow ? '' : 'none';
    }
}

function pluginRow(searchText: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'plugin-item';
    row.setAttribute('data-plugin-name', searchText.toLowerCase());
    return row;
}

function textLine(className: string, text: string): HTMLElement {
    const line = document.createElement('div');
    line.className = className;
    line.textContent = text;
    return line;
}

function browseRow(registry: Registry, entry: RegistryEntry, action: HTMLElement): HTMLElement {
    const title = entry.displayName ?? entry.name;
    const description = entry.description ?? '';
    const publisher = /^@([^/]+)\//.exec(entry.name)?.[1] ?? '';
    const row = pluginRow(`${entry.name} ${title} ${description}`);
    row.title = [description, `${entry.name} ${entry.version}`, new URL(registry.url).host].filter(Boolean).join('\n');
    const footer = document.createElement('div');
    footer.className = 'browse-footer';
    footer.append(textLine('browse-publisher', publisher), action);
    row.append(textLine('row-title', title), textLine('browse-description', description), footer);
    return row;
}

function smallButton(label: string, action: () => Promise<void>): HTMLButtonElement {
    const button = document.createElement('button');
    button.className = 'small-button';
    button.textContent = label;
    button.addEventListener('click', async () => {
        button.disabled = true;
        await action();
        button.disabled = false;
    });
    return button;
}

function renderBrowseList(): void {
    const list = sidebarContainer?.querySelector('#browse-list');
    if (!list || !pluginManager) return;
    list.innerHTML = '';

    for (const [url, error] of registryErrors) {
        const errorDiv = document.createElement('div');
        errorDiv.className = 'list-message';
        errorDiv.textContent = `Couldn't load ${url}: ${error}`;
        list.appendChild(errorDiv);
    }

    for (const registry of registries) {
        for (const entry of registry.plugins) {
            const installed = pluginManager.getAvailablePlugins().find(p => p.metadata.name === entry.name);
            const fromHere = customPlugins.get(entry.name) === registry.url;
            let action: HTMLElement;
            if (fromHere && availableUpdates.has(entry.name)) {
                action = smallButton('Update', () => updatePlugin(entry.name));
            } else if (customPlugins.has(entry.name)) {
                action = smallButton('Uninstall', () => uninstallPlugin(entry.name));
            } else if (installed) {
                action = textLine('browse-status', 'Installed');
            } else if (!supportsApi(entry.voltexApiVersion)) {
                action = textLine('browse-status', 'Incompatible');
                action.title = `Needs plugin API ${entry.voltexApiVersion}, but this version of voltex has ${__PLUGIN_API_VERSION__}`;
            } else {
                action = smallButton('Install', () => installFromRegistry(registry, entry));
            }
            list.appendChild(browseRow(registry, entry, action));
        }
    }

    if (list.childElementCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'list-message';
        empty.textContent = 'No registries have plugins. Add registries in the Plugin Manager settings.';
        list.appendChild(empty);
    }
}

function showTab(tab: Tab): void {
    if (!sidebarContainer) return;
    currentTab = tab;
    for (const element of sidebarContainer.querySelectorAll<HTMLElement>('.tab')) {
        element.classList.toggle('active', element.dataset.tab === tab);
    }
    for (const element of sidebarContainer.querySelectorAll<HTMLElement>('.tab-list')) {
        element.classList.toggle('hidden', element.dataset.tab !== tab);
    }
}

function refreshPluginList(): void {
    if (!sidebarContainer) return;
    renderPluginList();
    renderBrowseList();
    showTab(currentTab);
    filterPlugins((sidebarContainer.querySelector('#plugin-search') as HTMLInputElement | null)?.value.toLowerCase() ?? '');
}

function showListView(): void {
    if (!sidebarContainer) return;
    
    currentlyDisplayedPluginName = null;
    
    const listView = sidebarContainer.querySelector('#list-view') as HTMLElement;
    const configView = sidebarContainer.querySelector('#config-view') as HTMLElement;
    
    listView.classList.remove('hidden');
    configView.classList.remove('active');
}

function showConfigView(pluginName: string): void {
    if (!pluginManager || !sidebarContainer) return;

    currentlyDisplayedPluginName = pluginName;

    const configSchema = pluginManager.getConfigManager().getConfigSchema(pluginName);

    const pluginModule = pluginManager.getAvailablePlugins().find(p => p.metadata.name === pluginName);
    const displayName = pluginModule ? (pluginModule.metadata.displayName || pluginModule.metadata.name) : pluginName;
    const enabledPlugin = pluginManager.getPlugins().find(p => p.metadata.name === pluginName);
    const isEnabled = !!enabledPlugin;
    const isCustomPlugin = customPlugins.has(pluginName);
    
    const listView = sidebarContainer.querySelector('#list-view') as HTMLElement;
    const configView = sidebarContainer.querySelector('#config-view') as HTMLElement;
    const configContent = sidebarContainer.querySelector('#config-content') as HTMLElement;
    const pluginNameSpan = sidebarContainer.querySelector('#config-plugin-name') as HTMLElement;
    const configToggle = sidebarContainer.querySelector('#config-toggle') as HTMLElement;
    
    // Update plugin name
    pluginNameSpan.textContent = displayName;
    
    // Update toggle state
    configToggle.className = `toggle-switch ${isEnabled ? 'enabled' : ''}`;
    
    // Add toggle functionality
    configToggle.onclick = async () => {
        await togglePlugin(pluginName);
        // We don't know a plugin's settings until it has been turned on
        if (currentlyDisplayedPluginName === pluginName) showConfigView(pluginName);
    };
    
    // Hide list view and show config view
    listView.classList.add('hidden');
    configView.classList.add('active');
    
    // Clear previous config content
    configContent.innerHTML = '';
    
    // Generate config UI
    if (configSchema) {
        const configUI = ConfigUIGenerator.generateConfigUI(configSchema, {
            onUpdate: (newConfig) => {
                pluginManager!.getConfigManager().updateConfig(pluginName, newConfig);
                if (context) {
                    context.requestRender();
                }
            },
            onReset: () => {
                pluginManager!.getConfigManager().updateConfig(pluginName, configSchema.defaultConfig);
                // Refresh the config view with default values
                showConfigView(pluginName);
                if (context) {
                    context.requestRender();
                }
            }
        });

        configContent.appendChild(configUI);
    }
    
    if (isCustomPlugin) {
        const uninstallButton = document.createElement('button');
        uninstallButton.className = 'action-button';
        uninstallButton.textContent = 'Uninstall';
        uninstallButton.addEventListener('click', async () => {
            await uninstallPlugin(pluginName);
            showListView();
        });
        configContent.appendChild(uninstallButton);
    }
}
