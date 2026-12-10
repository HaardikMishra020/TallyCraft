import react from '@vitejs/plugin-react';
export default { plugins: [react()], build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 } };
