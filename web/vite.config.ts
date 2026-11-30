import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = `http://localhost:${process.env.PORT ?? 4317}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api': target,
      '/ws': { target, ws: true },
    },
  },
});
