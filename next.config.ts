import type { NextConfig } from "next";
import { resolve } from "node:path";

const config: NextConfig = {
  turbopack: { root: resolve(process.cwd()) },
  outputFileTracingRoot: resolve(process.cwd())
};

export default config;
