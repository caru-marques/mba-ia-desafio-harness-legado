import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    // Sem porta fixa: o `up.sh` define a porta (e o host) da cópia via `--port`.
    // `strictPort` faz o Vite falhar em vez de silenciosamente trocar de porta.
    strictPort: true,
  },
})
