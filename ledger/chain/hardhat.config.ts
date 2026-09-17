// Hardhat 3. 로컬 노드(chainId 31337)만 쓴다. 모의.
import { defineConfig } from "hardhat/config";
export default defineConfig({
  solidity: "0.8.28",
  paths: { sources: "contracts" },
});
