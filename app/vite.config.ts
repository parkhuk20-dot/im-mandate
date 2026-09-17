import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// 분쟁 판정 검증기(../ledger/src/verify.ts)를 그대로 가져다 브라우저에서 돌린다 → 상위 폴더 읽기 허용.
// 체인(JSON-RPC)은 /rpc로 프록시한다. 8545는 다른 프로젝트가 쓰고 있어 기본 8546.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: { allow: ['..'] },
    proxy: { '/rpc': { target: process.env.ANCHOR_RPC_URL ?? 'http://127.0.0.1:8546', changeOrigin: true, rewrite: () => '/' } },
  },
})
