import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

const HTML_PAGES = [
  "index.html",
  "login.html",
  "register.html",
  "mot-de-passe-oublie.html",
  "reinitialiser-mot-de-passe.html",
  "compte.html",
  "configurator.html",
  "produit.html",
  "mes-demandes.html",
  "dashboard.html",
];

function stripImportMap() {
  return {
    name: "forma3d-strip-importmap",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return html.replace(/[ \t]*<script type="importmap">[\s\S]*?<\/script>\r?\n?/g, "");
      },
    },
  };
}

export default defineConfig({
  root,
  base: "/",
  publicDir: "public",
  resolve: {
    alias: [
      {
        find: /^three$/,
        replacement: resolve(root, "vendor/three/build/three.module.js"),
      },
      {
        find: /^three\/addons\//,
        replacement: resolve(root, "vendor/three/examples/jsm/") + "/",
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(
        HTML_PAGES.map((page) => [page.replace(/\.html$/, ""), resolve(root, page)])
      ),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.js"],
  },
  plugins: [stripImportMap()],
});
