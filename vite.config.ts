import { sveltekit } from '@sveltejs/kit/vite';
import node from '@sveltejs/adapter-node';
import staticAdapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [
    sveltekit({
      preprocess: vitePreprocess(),
      adapter:
        process.env.MOBILE_BUILD === '1'
          ? staticAdapter({
              pages: 'mobile-dist',
              assets: 'mobile-dist',
              fallback: 'index.html',
              strict: false,
            })
          : node(),
      csrf: { trustedOrigins: ['capacitor://localhost', 'https://localhost'] },
    }),
  ],
  ssr: { external: ['@electric-sql/pglite', 'pg'] },
  // onnxruntime-web finds its .wasm next to itself; pre-bundling would move it.
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Allow the Tailscale MagicDNS name (*.ts.net) used by `tailscale serve`.
    allowedHosts: ['.ts.net'],
  },
});
