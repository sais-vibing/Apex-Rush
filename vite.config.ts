import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true }, // `@/` is defined once, in tsconfig.json
  server: {
    port: 5173,
    strictPort: true,
    host: true, // phones on the same Wi-Fi join through this machine's address
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app', '.loca.lt'], // public tunnels
    // The room server only listens on this machine. Everything reaches it through Vite's one port.
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:5174', ws: true },
      // Object form keeps the visitor's Host header, which decides whether /api/lan-info answers.
      '/api': { target: 'http://127.0.0.1:5174' },
    },
  },
  // Found late (it is a dynamic import), it would make the dev server reload the page on first use.
  optimizeDeps: { include: ['jolt-physics/wasm'] },
  build: {
    target: 'es2023',
    sourcemap: true,
    chunkSizeWarningLimit: 1000,
    rolldownOptions: {
      output: {
        // Engine code changes rarely, so keep it cacheable apart from game code.
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]/ },
            { name: 'postprocessing', test: /node_modules[\\/]postprocessing[\\/]/ },
          ],
        },
      },
    },
  },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
