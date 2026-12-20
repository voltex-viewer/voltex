import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite';
import path from 'path';
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import eslint from 'vite-plugin-eslint2';

function getGitCommitHash(): string {
  try {
    return execSync('git rev-parse HEAD').toString().trim();
  } catch {
    return 'unknown';
  }
}

function coiServiceWorkerPlugin() {
  return {
    name: 'coi-serviceworker',
    transformIndexHtml(html: string) {
      return html.replace(
        '<head>',
        '<head>\n    <script>window.coi = { coepCredentialless: () => false, coepDegrade: () => false };</script>\n    <script src="coi-serviceworker.js"></script>'
      );
    }
  };
}

function localRegistriesPlugin() {
  const serveRegistries = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use('/registries.json', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(['https://plugins.voltexviewer.com/']));
    });
  };
  return {
    name: 'local-registries',
    configureServer: serveRegistries,
    configurePreviewServer: serveRegistries,
  };
}

// https://vitejs.dev/config
export default defineConfig({
  plugins: [eslint({ emitErrorAsWarning: false }), coiServiceWorkerPlugin(), localRegistriesPlugin()],
  root: '.', // Use project root instead of src/app
  base: './', // Use relative paths for GitHub Pages compatibility
  publicDir: 'assets',
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html')
      }
    }
  },
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    // Define environment as browser for web builds
    __IS_WEB_BUILD__: true,
    __GIT_COMMIT_HASH__: JSON.stringify(getGitCommitHash()),
    __PLUGIN_API_VERSION__: JSON.stringify(JSON.parse(readFileSync(path.resolve(__dirname, 'packages/plugin-api/package.json'), 'utf8')).version),
  },
  server: {
    port: 3000,
    open: true,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  },
  resolve: {
    alias: {
      '@voltex-viewer/plugin-api': path.resolve(__dirname, 'packages/plugin-api/src/index.ts'),
      '@voltex-viewer/mdf-reader': path.resolve(__dirname, 'packages/mdf-reader/src/index.ts'),
      '@voltex-viewer/signal-utils': path.resolve(__dirname, 'packages/signal-utils/src/index.ts'),
    }
  }
});
