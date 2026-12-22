import { defineConfig, type Plugin } from 'vite';

/** Make the built stylesheet non-render-blocking so the inline #boot screen paints on the very first 4 KB packet. */
function nonBlockingCss(): Plugin {
  return {
    name: 'non-blocking-css',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(
        /<link rel="stylesheet"([^>]*) href="([^"]+)">/g,
        '<link rel="stylesheet"$1 href="$2" media="print" onload="this.media=\'all\'"><noscript><link rel="stylesheet"$1 href="$2"></noscript>'
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [nonBlockingCss()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ['maplibre-gl'],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    allowedHosts: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4175,
    allowedHosts: true,
  },
});
