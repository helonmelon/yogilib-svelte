import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [sveltekit()],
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
