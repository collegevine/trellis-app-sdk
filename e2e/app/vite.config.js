import { reactRouter } from "@react-router/dev/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [reactRouter()],
  // This app's packages are installed in the SDK's node_modules, outside the
  // app's directory.
  server: { fs: { allow: ["../.."] } }
})
