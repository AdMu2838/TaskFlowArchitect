import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react(), {
    name: 'taskflow-html',
    apply: 'build',
    // Cada réplica entrega una versión completa, incluso durante un despliegue gradual.
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        return html.replace(/(src|href)="\/(assets\/[^"]+\.(js|css))"/g, (_, attr, file, ext) => {
          const asset = bundle?.[file];
          if (!asset) throw new Error(`No se encontró ${file}`);
          const bytes = asset.type === 'chunk' ? asset.code : asset.source;
          const mime = ext === 'js' ? 'text/javascript' : 'text/css';
          return `${attr}="data:${mime};base64,${Buffer.from(bytes).toString('base64')}"`;
        });
      }
    }
  }],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/analytics': 'http://localhost:8000'
    }
  }
});
